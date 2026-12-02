#!/usr/bin/env node
/**
 * Excel -> public/data/sales.enc.json.
 * 2GIS задаёт справочник объектов; Excel добавляет только связи продаж.
 * Несвязанные строки сохраняются с o=null и участвуют в общей аналитике.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import {
  ROOT,
  fileStats,
  readPin,
  readSalesFiles,
  selectTakenRecords,
} from './lib/sales-source.mjs';
import {
  buildFacilityIndex,
  linkSale,
  readFacilities,
  readManualLinks,
} from './lib/facility-registry.mjs';
import { matchFacilitiesToSales, writeFacilityMatchReport } from './lib/facility-matching.mjs';
import {
  assertConvertPath,
  dataPath,
  filterDistrictsForRegion,
  recordInRegion,
  regionFromArgs,
  reportPaths,
  subjectsByArea,
} from './lib/regions.mjs';

const PBKDF2_ITERATIONS = 100000;

export function toPublicSaleRecord(record, facilityIndex) {
  const facility = linkSale(record, facilityIndex);
  return {
    d: record.d,
    m: record.m,
    a: record.a,
    sub: record.sub,
    ct: record.ct,
    dst: facility?.district ?? record.dst,
    ch: record.ch,
    p: record.p,
    n: record.n,
    pt: record.pt,
    q: record.q,
    s: record.s,
    o: facility?.id ?? null,
  };
}

export function main() {
  const region = regionFromArgs();
  assertConvertPath(region);
  const encPath = dataPath(region, 'sales');
  const objectsPath = dataPath(region, 'objects');
  const districtsPath = dataPath(region, 'districts');
  const rawDir = dataPath(region, 'raw');
  const outPlainPath = encPath.replace(/\.enc\.json$/u, '.json');
  console.log(`Регион: ${region.name}`);
  const parsed = readSalesFiles(rawDir);
  console.log(`Файлов в ${path.relative(ROOT, rawDir)}: ${parsed.length}`);
  for (const file of parsed) {
    console.log(
      `  ${file.fileName} [${file.layout}] лист "${file.sheetName}": строк ${file.records.length}, агентов: ${[...file.agents].join(', ')}`,
    );
  }

  const { personalAgents, taken: allTaken } = selectTakenRecords(parsed);
  const taken = allTaken.filter((record) => recordInRegion(record, region));
  if (!taken.length) throw new Error(`В Excel нет строк региона ${region.code}; ${encPath} не изменён`);
  const allFacilities = readFacilities(objectsPath);
  const allowedAreas = new Set(region.areaCodes);
  const facilities = allowedAreas.size
    ? allFacilities.filter((facility) => allowedAreas.has(facility.region))
    : allFacilities;
  const importedRegistry = facilities.some((facility) => facility.id && facility.sourceId);
  let facilityIndex = buildFacilityIndex(facilities);
  let matchReport = null;

  if (importedRegistry) {
    const allDistricts = JSON.parse(fs.readFileSync(districtsPath, 'utf8'));
    const districts = filterDistrictsForRegion(allDistricts, region);
    const manualLinksPath = path.resolve(ROOT, region.import?.manualLinks ?? 'src/data/facility-links.manual.json');
    const matched = matchFacilitiesToSales(taken, facilities, {
      manualLinks: readManualLinks(manualLinksPath),
      districts,
      subjectsByRegion: subjectsByArea(region),
    });
    facilityIndex = buildFacilityIndex(matched.facilities);
    matchReport = matched.report;
    const paths = writeFacilityMatchReport(matchReport, reportPaths(region));
    console.log(`\nОтчёт сопоставления: ${path.relative(ROOT, paths.markdownPath)}`);
  }

  const aggregateFiles = parsed.filter((file) => file.agents.size > 1);
  if (aggregateFiles.length && personalAgents.size) {
    console.log('\nСверка персональных файлов с общим(и):');
    for (const agent of personalAgents) {
      const personal = parsed.filter((file) => file.agents.has(agent));
      const personalStats = fileStats(personal.flatMap((file) => file.records.filter((record) => record.a === agent)));
      const aggregateStats = fileStats(
        aggregateFiles.flatMap((file) => file.records.filter((record) => record.a === agent)),
      );
      const same = aggregateStats.rows === 0 || (
        personalStats.rows === aggregateStats.rows
        && personalStats.q === aggregateStats.q
        && personalStats.s === aggregateStats.s
      );
      console.log(
        `  ${agent}: персонально ${personalStats.rows} строк / ${personalStats.q} шт / ${personalStats.s} ₽`
        + (aggregateStats.rows
          ? ` | в общем ${aggregateStats.rows} строк / ${aggregateStats.q} шт / ${aggregateStats.s} ₽`
            + (same ? ' - совпадает' : '  ! РАСХОЖДЕНИЕ')
          : ''),
      );
    }
  }

  const records = taken.map((record) => toPublicSaleRecord(record, facilityIndex));

  console.log('\nЗаписей в итоговом наборе:');
  const totals = new Map();
  for (const record of taken) {
    const total = totals.get(record.a) ?? { rows: 0, q: 0, s: 0 };
    total.rows++;
    total.q += record.q;
    total.s += record.s;
    totals.set(record.a, total);
  }
  for (const [agent, total] of [...totals.entries()].sort((a, b) => b[1].s - a[1].s)) {
    console.log(`  ${agent}: ${total.rows} строк / ${total.q} шт / ${total.s} ₽`);
  }

  if (matchReport) {
    console.log(
      `\nСопоставление Excel ↔ 2GIS: автоматически ${matchReport.summary.auto}, вручную ${matchReport.summary.manual}, `
      + `спорных ${matchReport.summary.ambiguous}, без совпадения ${matchReport.summary.unmatched}.`,
    );
    console.log(`Несвязанные строки сохранены в общем наборе: ${matchReport.summary.unmatchedRecords}.`);
    console.log('Для подтверждённых связей используйте src/data/facility-links.manual.json и повторите convert.');
  } else {
    console.warn('\nobjects.json имеет старый формат: связи продаж появятся после npm run facilities:import.');
  }

  const total = fileStats(taken);
  const dates = taken.map((record) => record.d).filter(Boolean);
  const meta = {
    from: dates.reduce((min, date) => (date < min ? date : min)),
    to: dates.reduce((max, date) => (date > max ? date : max)),
    rows: total.rows,
  };
  records.sort(
    (a, b) => a.d.localeCompare(b.d)
      || a.a.localeCompare(b.a, 'ru')
      || a.pt.localeCompare(b.pt, 'ru')
      || a.p.localeCompare(b.p, 'ru'),
  );

  fs.mkdirSync(path.dirname(encPath), { recursive: true });
  const pin = readPin();
  const payload = JSON.stringify({ meta, records }, null, 1) + '\n';
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(pin, salt, PBKDF2_ITERATIONS, 32, 'sha256');
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  fs.writeFileSync(
    encPath,
    JSON.stringify({ salt: salt.toString('base64'), iv: iv.toString('base64'), data: data.toString('base64') }) + '\n',
    'utf8',
  );
  if (fs.existsSync(outPlainPath)) fs.rmSync(outPlainPath);

  console.log(`\nИтого: ${meta.rows} строк, ${total.q} шт, ${total.s} ₽, период ${meta.from}..${meta.to}`);
  console.log(`Записано: ${path.relative(ROOT, encPath)} (AES-256-GCM, ключ из кода доступа)`);
  console.log(`Справочник: ${path.relative(ROOT, objectsPath)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
