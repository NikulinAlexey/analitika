import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFacilityIndex,
  facilityIdFromSource,
  facilityMatchKey,
  linkSale,
} from '../scripts/lib/facility-registry.mjs';
import { matchFacilitiesToSales } from '../scripts/lib/facility-matching.mjs';
import { toPublicSaleRecord } from '../scripts/convert.mjs';

const districts = {
  features: [{
    properties: { name: 'Центральный', region: 'spb' },
    geometry: { type: 'Polygon', coordinates: [[[30, 59], [31, 59], [31, 60], [30, 60], [30, 59]]] },
  }],
};

function facility(sourceId, name, address = 'Санкт-Петербург, Невский проспект, 1') {
  return {
    id: facilityIdFromSource('pharmacy', sourceId),
    type: 'pharmacy',
    region: 'spb',
    name,
    address,
    district: 'Центральный',
    lon: 30.5,
    lat: 59.5,
    source: '2gis',
    sourceId,
    coordinateStatus: 'address',
    matchKeys: [],
  };
}

function sale(overrides = {}) {
  return {
    d: '2026-10-01',
    m: '2026-10',
    a: 'Агент',
    sub: 'Санкт-Петербург',
    ct: 'Санкт-Петербург',
    dst: 'Центральный',
    ch: 'Аптеки',
    p: 'Препарат',
    n: 'Другая сеть',
    pt: 'ООО Участник',
    inn: '7700000000',
    address: 'г. Санкт-Петербург, Невский пр-кт, д. 1',
    q: 2,
    s: 200,
    ...overrides,
  };
}

test('однозначный адрес автоматически связывает Excel с 2GIS', () => {
  const object = facility('branch-1', 'Ригла');
  const record = sale();
  const matched = matchFacilitiesToSales([record], [object], { districts });
  assert.equal(matched.report.summary.auto, 1);
  assert.equal(matched.report.summary.linkedRecords, 1);
  assert.deepEqual(matched.facilities[0].matchKeys, [facilityMatchKey(record)]);
  assert.equal(linkSale(record, buildFacilityIndex(matched.facilities))?.sourceId, 'branch-1');
});

test('несколько объектов на одном адресе без названия остаются спорными', () => {
  const objects = [facility('branch-1', 'Ригла'), facility('branch-2', 'Апрель')];
  const matched = matchFacilitiesToSales([sale()], objects, { districts });
  assert.equal(matched.report.summary.ambiguous, 1);
  assert.equal(matched.report.participants[0].candidates.length, 2);
  assert.ok(matched.facilities.every((item) => item.matchKeys.length === 0));
  assert.equal(linkSale(sale(), buildFacilityIndex(matched.facilities)), null);
});

test('однозначное название разрешает несколько аптек на одном адресе', () => {
  const objects = [facility('branch-1', 'Ригла'), facility('branch-2', 'Апрель')];
  const matched = matchFacilitiesToSales([sale({ n: 'Ригла' })], objects, { districts });
  assert.equal(matched.report.summary.auto, 1);
  assert.equal(matched.report.participants[0].matchedBy, 'address_name');
  assert.equal(matched.report.participants[0].facility.sourceId, 'branch-1');
});

test('отсутствие совпадения не создаёт связь', () => {
  const object = facility('branch-1', 'Ригла', 'Санкт-Петербург, Литейный проспект, 20');
  const matched = matchFacilitiesToSales([sale()], [object], { districts });
  assert.equal(matched.report.summary.unmatched, 1);
  assert.equal(matched.report.summary.linkedRecords, 0);
  assert.equal(matched.facilities[0].matchKeys.length, 0);
});

test('ручная связь выбирает подтверждённый объект среди спорных', () => {
  const record = sale();
  const matchKey = facilityMatchKey(record);
  const objects = [facility('branch-1', 'Ригла'), facility('branch-2', 'Апрель')];
  const matched = matchFacilitiesToSales([record], objects, {
    districts,
    manualLinks: [{ matchKey, sourceId: 'branch-2' }],
  });
  assert.equal(matched.report.summary.manual, 1);
  assert.equal(matched.report.summary.ambiguous, 0);
  assert.equal(linkSale(record, buildFacilityIndex(matched.facilities))?.sourceId, 'branch-2');
});

test('один филиал 2GIS принимает несколько Excel-алиасов', () => {
  const first = sale({ address: 'Санкт-Петербург, Невский проспект, 1' });
  const second = sale({ inn: '7700000001', pt: 'ООО Второй участник', address: 'Санкт-Петербург, Садовая улица, 2' });
  const links = [first, second].map((record) => ({ matchKey: facilityMatchKey(record), sourceId: 'branch-1' }));
  const matched = matchFacilitiesToSales([first, second], [facility('branch-1', 'Ригла')], {
    districts,
    manualLinks: links,
  });
  assert.equal(matched.report.summary.manual, 2);
  assert.equal(matched.facilities[0].matchKeys.length, 2);
  const index = buildFacilityIndex(matched.facilities);
  assert.equal(linkSale(first, index)?.id, linkSale(second, index)?.id);
});

test('несвязанные продажи сохраняются в общем наборе и районных итогах', () => {
  const linked = sale();
  const unmatched = sale({ inn: '7700000002', address: 'Санкт-Петербург, Несуществующая улица, 99', q: 3, s: 300 });
  const matched = matchFacilitiesToSales([linked, unmatched], [facility('branch-1', 'Ригла')], { districts });
  const records = [linked, unmatched].map((record) => toPublicSaleRecord(record, buildFacilityIndex(matched.facilities)));
  assert.equal(records.length, 2);
  assert.ok(records[0].o);
  assert.equal(records[1].o, null);
  assert.equal(records[1].dst, unmatched.dst);
  assert.equal(records.reduce((sum, record) => sum + record.q, 0), 5);
  assert.equal(records.reduce((sum, record) => sum + record.s, 0), 500);
});

test('запись без ИНН и названия получает отчёт missing key, но не исчезает', () => {
  const record = sale({ inn: '', pt: '', n: '' });
  const matched = matchFacilitiesToSales([record], [facility('branch-1', 'Ригла')], { districts });
  assert.equal(matched.report.missingKey.rows, 1);
  assert.equal(matched.report.summary.unmatchedRecords, 1);
  assert.equal(toPublicSaleRecord(record, buildFacilityIndex(matched.facilities)).o, null);
});

test('сопоставление использует регион из реестра, а не название района', () => {
  const moscow = {
    slug: 'moscow',
    name: 'Москва',
    shortName: 'Москва',
    enabled: true,
    salesSubjects: ['Москва'],
    geocoderRegion: 'Москва',
    center: [37.6, 55.7],
    zoom: 9,
    districts: ['Центральный'],
    files: { districts: 'districts.geojson', objects: 'objects.json', meta: 'meta.json' },
  };
  const moscowDistricts = {
    features: [{ ...districts.features[0], properties: { name: 'Центральный', region: 'moscow' } }],
  };
  const object = { ...facility('moscow-branch', 'Ригла'), region: 'moscow' };
  const record = sale({ sub: 'Москва', ct: 'Москва', address: 'Москва, Невский проспект, 1' });
  const matched = matchFacilitiesToSales([record], [object], {
    districts: moscowDistricts,
    regions: [moscow],
  });
  assert.equal(matched.report.summary.auto, 1);
  assert.equal(matched.report.participants[0].facility.sourceId, 'moscow-branch');
});
