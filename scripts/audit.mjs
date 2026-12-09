#!/usr/bin/env node
/** Построчная сверка Excel ↔ sales.enc.json и проверка импортированного справочника. */

import fs from 'node:fs';
import crypto from 'node:crypto';
import {
  ENC_PATH,
  RAW_DIR,
  fileStats,
  readPin,
  readSalesFiles,
  selectTakenRecords,
} from './lib/sales-source.mjs';
import {
  buildFacilityIndex,
  linkSale,
  readManualLinks,
} from './lib/facility-registry.mjs';
import { matchFacilitiesToSales } from './lib/facility-matching.mjs';
import { pointInGeometry } from './lib/district-geo.mjs';
import { combinedDistricts, enabledRegions, readAllRegionData } from './lib/region-registry.mjs';

let failed = false;
function check(label, ok, detail = '') {
  console.log(`${ok ? '  [OK]  ' : '  [FAIL]'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = true;
}

function aggregate(records) {
  const result = new Map();
  for (const record of records) {
    const value = result.get(record.a) ?? { rows: 0, q: 0, s: 0 };
    value.rows++;
    value.q += record.q;
    value.s += record.s;
    result.set(record.a, value);
  }
  return result;
}

function main() {
  const pin = readPin();
  const encrypted = JSON.parse(fs.readFileSync(ENC_PATH, 'utf8'));
  const salt = Buffer.from(encrypted.salt, 'base64');
  const iv = Buffer.from(encrypted.iv, 'base64');
  const blob = Buffer.from(encrypted.data, 'base64');
  const key = crypto.pbkdf2Sync(pin, salt, 100000, 32, 'sha256');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(blob.subarray(blob.length - 16));
  const file = JSON.parse(
    Buffer.concat([decipher.update(blob.subarray(0, blob.length - 16)), decipher.final()]).toString('utf8'),
  );
  const records = file.records;
  console.log('1) Расшифровка sales.enc.json: OK,', records.length, 'записей');

  const parsed = readSalesFiles();
  console.log(`\n2) Сырые файлы в ${RAW_DIR}: ${parsed.length}`);
  let noDate = 0;
  for (const source of parsed) {
    console.log(
      `  ${source.fileName}: строк ${source.records.length}, без даты ${source.noDate}, пустых ${source.empty}, агенты: ${[...source.agents].join(', ')}`,
    );
    noDate += source.noDate;
  }
  check('В сырых файлах нет строк без даты', noDate === 0, `пропущено без даты: ${noDate}`);

  const { taken } = selectTakenRecords(parsed);
  console.log('\n3) Построчная сверка после дедупликации Д6:');
  const keyOf = (record) => [record.d, record.a, record.pt, record.p, record.q, record.s].join('|');
  const countBy = (items) => {
    const result = new Map();
    for (const item of items) {
      const itemKey = keyOf(item);
      result.set(itemKey, (result.get(itemKey) ?? 0) + 1);
    }
    return result;
  };
  const rawMap = countBy(taken);
  const recordMap = countBy(records);
  let missing = 0;
  let extra = 0;
  const examples = [];
  for (const [itemKey, count] of rawMap) {
    const difference = count - (recordMap.get(itemKey) ?? 0);
    if (difference > 0) {
      missing += difference;
      if (examples.length < 5) examples.push(`нет на сайте: ${itemKey}`);
    }
  }
  for (const [itemKey, count] of recordMap) {
    const difference = count - (rawMap.get(itemKey) ?? 0);
    if (difference > 0) {
      extra += difference;
      if (examples.length < 10) examples.push(`лишняя на сайте: ${itemKey}`);
    }
  }
  check('Количество строк', taken.length === records.length, `${taken.length} ↔ ${records.length}`);
  check('Дата+агент+участник+БАД+qty+сумма', missing === 0 && extra === 0, `не найдено ${missing}, лишних ${extra}`);
  for (const example of examples) console.log(`        ${example}`);

  console.log('\n4) Суммы по агентам:');
  const rawAgents = aggregate(taken);
  const siteAgents = aggregate(records);
  for (const agent of [...new Set([...rawAgents.keys(), ...siteAgents.keys()])].sort()) {
    const raw = rawAgents.get(agent) ?? { rows: 0, q: 0, s: 0 };
    const site = siteAgents.get(agent) ?? { rows: 0, q: 0, s: 0 };
    check(
      agent,
      raw.rows === site.rows && raw.q === site.q && raw.s === site.s,
      `${raw.rows}↔${site.rows} строк, ${raw.q}↔${site.q} шт, ${raw.s}↔${site.s} ₽`,
    );
  }

  console.log('\n5) meta и итоги:');
  const dates = records.map((record) => record.d).sort();
  const expectedMeta = { from: dates[0], to: dates.at(-1), rows: records.length };
  check('meta.rows', file.meta.rows === expectedMeta.rows, `${file.meta.rows} ↔ ${expectedMeta.rows}`);
  check('meta.from', file.meta.from === expectedMeta.from, `${file.meta.from} ↔ ${expectedMeta.from}`);
  check('meta.to', file.meta.to === expectedMeta.to, `${file.meta.to} ↔ ${expectedMeta.to}`);
  const rawTotal = fileStats(taken);
  const siteTotal = fileStats(records);
  console.log(`\nИтого: ${rawTotal.rows}↔${siteTotal.rows} строк, ${rawTotal.q}↔${siteTotal.q} шт, ${rawTotal.s}↔${siteTotal.s} ₽`);

  const regions = enabledRegions();
  const datasets = readAllRegionData(regions);
  const districts = combinedDistricts(datasets);
  const importedDatasets = datasets.filter((dataset) => (
    dataset.facilities.some((facility) => facility.id && facility.sourceId)
  ));
  const facilities = importedDatasets.flatMap((dataset) => dataset.facilities);
  const importedRegistry = importedDatasets.length > 0;
  console.log('\n6) Справочник объектов 2GIS:');
  for (const dataset of datasets.filter((item) => !importedDatasets.includes(item))) {
    console.log(`  [WAIT] ${dataset.region.slug}: справочник старого формата, проверка отложена до импорта региона.`);
  }
  if (!importedRegistry) {
    console.log('  [WAIT] Справочник старого формата. Для полной проверки выполните npm run facilities:import.');
  } else {
    const districtNames = new Map(importedDatasets.map((dataset) => [
      dataset.region.slug,
      new Set(dataset.districts.features.map((feature) => feature.properties.name)),
    ]));
    const ids = facilities.map((facility) => facility.id);
    const sourceIds = facilities.map((facility) => facility.sourceId);
    check('Уникальные ID', new Set(ids).size === ids.length, `${new Set(ids).size} из ${ids.length}`);
    check('Уникальные sourceId', new Set(sourceIds).size === sourceIds.length, `${new Set(sourceIds).size} из ${sourceIds.length}`);
    check('Нет статических агрегатов sales', facilities.every((facility) => !('sales' in facility)));
    check('Все объекты получены из 2GIS', facilities.every((facility) => facility.source === '2gis'));
    check(
      'У всех объектов есть адресное поле, район и координаты',
      facilities.every((facility) => typeof facility.address === 'string'
        && districtNames.get(facility.region)?.has(facility.district)
        && Number.isFinite(facility.lon) && Number.isFinite(facility.lat)),
      `объектов: ${facilities.length}`,
    );
    check(
      'Все включённые районы представлены в справочнике',
      importedDatasets.every((dataset) => (
        dataset.districts.features.every((feature) => (
          facilities.some((facility) => facility.region === dataset.region.slug
            && facility.district === feature.properties.name)
        ))
      )),
    );
    const districtShapes = new Map(importedDatasets.flatMap((dataset) => (
      dataset.districts.features.map((feature) => [
        `${dataset.region.slug}:${feature.properties.name}`,
        feature.geometry,
      ])
    )));
    const misplaced = facilities.filter((facility) => {
      const shape = districtShapes.get(`${facility.region}:${facility.district}`);
      return !shape || !pointInGeometry([facility.lon, facility.lat], shape);
    });
    check('Каждая точка находится внутри полигона своего района', misplaced.length === 0, `ошибок: ${misplaced.length}`);

    const matched = matchFacilitiesToSales(taken, facilities, { manualLinks: readManualLinks(), districts, regions });
    const facilityIndex = buildFacilityIndex(matched.facilities);
    const duplicateKeys = [...facilityIndex.byMatchKey.values()].filter((matches) => matches.length > 1);
    check('Каждый Excel-ключ ведёт не более чем к одному объекту', duplicateKeys.length === 0, `конфликтов: ${duplicateKeys.length}`);
    const expectedLinked = taken.filter((record) => linkSale(record, facilityIndex)).length;
    const actualLinked = records.filter((record) => record.o).length;
    check('Связанные строки соответствуют текущему сопоставлению', expectedLinked === actualLinked, `${expectedLinked} ↔ ${actualLinked}`);
    const invalidLinks = records.filter((record) => record.o && !facilityIndex.byId.has(record.o));
    check('Каждый objectId на сайте существует в справочнике', invalidLinks.length === 0, `строк: ${invalidLinks.length}`);
    const wrongDistrict = records.filter((record) => (
      record.o && record.dst !== facilityIndex.byId.get(record.o)?.district
    ));
    check('Район связанной продажи соответствует справочнику', wrongDistrict.length === 0, `строк: ${wrongDistrict.length}`);
    console.log(
      `  [INFO] Несвязанные строки сохранены: ${records.filter((record) => !record.o).length}; `
      + `спорные участники: ${matched.report.summary.ambiguous}; без совпадения: ${matched.report.summary.unmatched}.`,
    );
  }

  if (failed) {
    console.log('\nАУДИТ: ЕСТЬ РАСХОЖДЕНИЯ');
    process.exit(1);
  }
  console.log('\nАУДИТ ПРОЙДЕН: продажи соответствуют сырым таблицам');
}

main();
