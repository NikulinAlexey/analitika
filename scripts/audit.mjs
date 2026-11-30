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
import { buildFacilityIndex, linkSale, readFacilities } from './lib/facility-registry.mjs';
import { pointInGeometry } from './lib/district-geo.mjs';
import { DISTRICTS_PATH } from './lib/sales-source.mjs';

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

  const facilities = readFacilities();
  const importedRegistry = facilities.some((facility) => facility.matchKey);
  console.log('\n6) Справочник объектов:');
  if (!importedRegistry) {
    console.log('  [WAIT] Справочник старого формата. Для полной проверки выполните npm run facilities:import.');
  } else {
    const districts = JSON.parse(fs.readFileSync(DISTRICTS_PATH, 'utf8'));
    const spbDistricts = districts.features.filter((feature) => feature.properties.region === 'spb');
    const districtNames = new Set(spbDistricts.map((feature) => feature.properties.name));
    const ids = facilities.map((facility) => facility.id);
    check('Уникальные ID', new Set(ids).size === ids.length, `${new Set(ids).size} из ${ids.length}`);
    check('Нет статических агрегатов sales', facilities.every((facility) => !('sales' in facility)));
    const spbFacilities = facilities.filter((facility) => facility.region === 'spb');
    check(
      'У всех СПб-объектов есть адрес, район и координаты',
      spbFacilities.every((facility) => facility.address
        && districtNames.has(facility.district)
        && Number.isFinite(facility.lon) && Number.isFinite(facility.lat)),
      `объектов: ${spbFacilities.length}`,
    );
    check(
      'Координаты в допустимом регионе',
      spbFacilities.every((facility) => facility.lon >= 28 && facility.lon <= 32
        && facility.lat >= 59 && facility.lat <= 61),
    );
    check(
      'Все 18 районов представлены в справочнике',
      [...districtNames].every((district) => spbFacilities.some((facility) => facility.district === district)),
    );
    const districtShapes = new Map(spbDistricts.map((feature) => [feature.properties.name, feature.geometry]));
    const misplaced = spbFacilities.filter((facility) => {
      const shape = districtShapes.get(facility.district);
      return !shape || !pointInGeometry([facility.lon, facility.lat], shape);
    });
    check('Каждая точка находится внутри полигона своего района', misplaced.length === 0, `ошибок: ${misplaced.length}`);

    const facilityIndex = buildFacilityIndex(facilities);
    const expectedUnresolved = taken.filter((record) => record.sub === 'Санкт-Петербург' && !linkSale(record, facilityIndex));
    check(
      'Все уникальные СПб-адреса исходников связаны однозначно',
      expectedUnresolved.length === 0,
      `несвязанных строк: ${expectedUnresolved.length}`,
    );
    const unresolvedSite = records.filter((record) => record.sub === 'Санкт-Петербург'
      && (!record.o || !facilityIndex.byId.has(record.o)));
    check('Все СПб-записи сайта имеют существующий objectId', unresolvedSite.length === 0, `строк: ${unresolvedSite.length}`);
    const wrongDistrict = records.filter((record) => {
      if (!record.o) return false;
      return record.dst !== facilityIndex.byId.get(record.o)?.district;
    });
    check('Район продажи соответствует справочнику объекта', wrongDistrict.length === 0, `строк: ${wrongDistrict.length}`);
  }

  if (failed) {
    console.log('\nАУДИТ: ЕСТЬ РАСХОЖДЕНИЯ');
    process.exit(1);
  }
  console.log('\nАУДИТ ПРОЙДЕН: продажи соответствуют сырым таблицам');
}

main();
