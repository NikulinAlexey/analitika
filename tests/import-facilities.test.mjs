import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createClient,
  fetchDistrictCategory,
  importFacilityRegistry,
  importSelectedRegions,
  mergeImportedFacilities,
} from '../scripts/import-facilities.mjs';
import { facilityIdFromSource } from '../scripts/lib/facility-registry.mjs';
import { regionPaths, writeJsonAtomic } from '../scripts/lib/region-registry.mjs';

const feature = {
  properties: { name: 'Центральный', region: 'spb' },
  geometry: { type: 'Polygon', coordinates: [[[30, 59], [31, 59], [31, 60], [30, 60], [30, 59]]] },
};
const districts = { type: 'FeatureCollection', features: [feature] };
const region = {
  slug: 'spb',
  name: 'Санкт-Петербург',
  shortName: 'СПб',
  enabled: true,
  salesSubjects: ['Санкт-Петербург'],
  geocoderRegion: 'Санкт-Петербург',
  center: [30.315, 59.94],
  zoom: 9.5,
  districts: ['Центральный'],
  files: { districts: 'districts.geojson', objects: 'objects.json', meta: 'meta.json' },
};
const response = (items, total = items.length) => ({ meta: { code: 200 }, result: { items, total } });
const branch = (id, name, address) => ({
  id,
  type: 'branch',
  name,
  name_ex: { short_name: name },
  full_address_name: address,
  point: { lon: 30.5, lat: 59.5 },
});
const fetchResponse = (payload) => ({ ok: true, json: async () => payload });
const temporaryCache = (t) => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'analitika-2gis-'));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  return cacheDir;
};

test('mock-импорт получает обе рубрики и строит стабильные ID от sourceId', async () => {
  const calls = [];
  const request = async (endpoint, parameters) => {
    calls.push({ endpoint, parameters });
    if (endpoint === '/3.0/items/geocode') {
      return response([{
        id: 'district-1', name: 'Центральный район', type: 'district', region_id: '38', point: { lon: 30.5, lat: 59.5 },
      }]);
    }
    if (endpoint === '/2.0/catalog/rubric/search') {
      if (parameters.q === 'аптеки') return response([{ id: 'rubric-ph', name: 'Аптеки' }]);
      return response([
        { id: 'rubric-cl-adult', name: 'Взрослые поликлиники' },
        { id: 'rubric-cl-child', name: 'Детские поликлиники' },
      ]);
    }
    if (endpoint === '/3.0/items' && parameters.rubric_id === 'rubric-ph') {
      return response([branch('ph-1', 'Ригла', 'Санкт-Петербург, Невский проспект, 1')]);
    }
    if (endpoint === '/3.0/items' && parameters.rubric_id === 'rubric-cl-adult,rubric-cl-child') {
      return response([branch('cl-1', 'Поликлиника №1', 'Санкт-Петербург, Садовая улица, 2')]);
    }
    throw new Error(`Неожиданный запрос: ${endpoint}`);
  };
  const imported = await importFacilityRegistry(request, districts, { log: () => {}, region });
  assert.equal(imported.facilities.length, 2);
  assert.deepEqual(new Set(imported.facilities.map((item) => item.type)), new Set(['pharmacy', 'clinic']));
  assert.equal(imported.facilities.find((item) => item.sourceId === 'ph-1').id, facilityIdFromSource('pharmacy', 'ph-1'));
  assert.equal(imported.coverage[0].districtId, 'district-1');
  const placesCalls = calls.filter((call) => call.endpoint === '/3.0/items');
  assert.ok(placesCalls.length > 0);
  assert.ok(placesCalls.every((call) => (
    call.parameters.district_id === 'district-1' && !Object.hasOwn(call.parameters, 'region_id')
  )));
  const clinicCall = calls.find((call) => call.endpoint === '/3.0/items' && call.parameters.rubric_id.includes('rubric-cl'));
  assert.equal(clinicCall.parameters.rubric_id, 'rubric-cl-adult,rubric-cl-child');
});

test('импорт читает все страницы по 10 объектов', async () => {
  const pages = [];
  const items = Array.from({ length: 11 }, (_, index) => branch(`ph-${index}`, `Аптека ${index}`, `Адрес ${index}`));
  const request = async (_endpoint, parameters) => {
    pages.push(Number(parameters.page));
    const start = (Number(parameters.page) - 1) * 10;
    return response(items.slice(start, start + 10), items.length);
  };
  const imported = await fetchDistrictCategory(
    feature,
    { districtId: 'district-1', regionId: '38' },
    { id: 'rubric-ph', name: 'аптеки' },
    'pharmacy',
    request,
    { log: () => {}, districts },
  );
  assert.equal(imported.facilities.length, 11);
  assert.deepEqual(pages, [1, 2]);
});


test('ровно 50 объектов завершаются на пятой странице без запроса шестой', async () => {
  const pages = [];
  const items = Array.from({ length: 50 }, (_, index) => branch(`ph-${index}`, `Аптека ${index}`, `Адрес ${index}`));
  const request = async (_endpoint, parameters) => {
    const page = Number(parameters.page);
    pages.push(page);
    return response(items.slice((page - 1) * 10, page * 10), items.length);
  };
  const imported = await fetchDistrictCategory(
    feature,
    { districtId: 'district-1', regionId: '38' },
    { id: 'rubric-ph', name: 'аптеки' },
    'pharmacy',
    request,
    { log: () => {}, districts },
  );
  assert.equal(imported.facilities.length, 50);
  assert.deepEqual(pages, [1, 2, 3, 4, 5]);
});

test('повторяющаяся страница не выдаётся за полный импорт', async () => {
  const request = async () => response([branch('same', 'Ригла', 'Адрес')], 11);
  await assert.rejects(
    fetchDistrictCategory(
      feature,
      { districtId: 'district-1', regionId: '38' },
      { id: 'rubric-ph', name: 'аптеки' },
      'pharmacy',
      request,
      { log: () => {}, districts },
    ),
    /неполная или повторяющаяся пагинация/,
  );
});

test('точка вне согласованных районов не попадает в справочник', async () => {
  const request = async () => response([{
    ...branch('outside', 'Аптека', 'Вне района'),
    point: { lon: 32, lat: 61 },
  }]);
  const imported = await fetchDistrictCategory(
    feature,
    { districtId: 'district-1', regionId: '38' },
    { id: 'rubric-ph', name: 'аптеки' },
    'pharmacy',
    request,
    { log: () => {}, districts },
  );
  assert.equal(imported.facilities.length, 0);
  assert.equal(imported.outside, 1);
});

test('offline-режим при промахе кэша не вызывает fetch', async (t) => {
  const cacheDir = temporaryCache(t);
  let calls = 0;
  const request = createClient('', {
    cacheDir,
    delayMs: 0,
    fetchImpl: async () => {
      calls++;
      return fetchResponse(response([]));
    },
  });
  await assert.rejects(request('/3.0/items', { page: '1' }), /--online/);
  assert.equal(calls, 0);
  assert.deepEqual(request.getStats(), { cacheHits: 0, apiRequests: 0, maxRequests: 50 });
});

test('кэш не расходует API, а бюджет блокирует запрос N+1', async (t) => {
  const cacheDir = temporaryCache(t);
  let calls = 0;
  const request = createClient('key', {
    cacheDir,
    online: true,
    maxRequests: 1,
    delayMs: 0,
    fetchImpl: async () => {
      calls++;
      return fetchResponse(response([]));
    },
  });
  await request('/3.0/items', { page: '1' });
  await assert.rejects(request('/3.0/items', { page: '2' }), /бюджет 1 API-запросов/);
  await request('/3.0/items', { page: '1' });
  assert.equal(calls, 1);
  assert.deepEqual(request.getStats(), { cacheHits: 1, apiRequests: 1, maxRequests: 1 });
});

test('повторный клиент продолжает импорт с сохранённого кэша', async (t) => {
  const cacheDir = temporaryCache(t);
  const fetchImpl = async () => fetchResponse(response([]));
  const first = createClient('key', { cacheDir, online: true, maxRequests: 1, delayMs: 0, fetchImpl });
  await first('/3.0/items', { page: '1' });
  await assert.rejects(first('/3.0/items', { page: '2' }), /бюджет/);

  let calls = 0;
  const second = createClient('key', {
    cacheDir,
    online: true,
    maxRequests: 1,
    delayMs: 0,
    fetchImpl: async () => {
      calls++;
      return fetchResponse(response([]));
    },
  });
  await second('/3.0/items', { page: '1' });
  await second('/3.0/items', { page: '2' });
  assert.equal(calls, 1);
  assert.deepEqual(second.getStats(), { cacheHits: 1, apiRequests: 1, maxRequests: 1 });
});

test('частичное обновление сохраняет объекты других районов и рубрик', () => {
  const otherFeature = { ...feature, properties: { name: 'Выборгский', region: 'spb' } };
  const existing = [
    { id: 'ph-old', sourceId: 'old', type: 'pharmacy', district: 'Центральный', name: 'Старая' },
    { id: 'cl-old', sourceId: 'cl-old', type: 'clinic', district: 'Центральный', name: 'Поликлиника' },
    { id: 'ph-other', sourceId: 'other', type: 'pharmacy', district: 'Выборгский', name: 'Другой район' },
  ];
  const imported = [{ id: 'ph-new', sourceId: 'new', type: 'pharmacy', district: 'Центральный', name: 'Новая' }];
  const merged = mergeImportedFacilities(existing, imported, { features: [feature, otherFeature] }, 'pharmacy');
  assert.deepEqual(new Set(merged.map((facility) => facility.id)), new Set(['ph-new', 'cl-old']));
  const centralOnly = mergeImportedFacilities(existing, imported, { features: [feature] }, 'pharmacy');
  assert.deepEqual(new Set(centralOnly.map((facility) => facility.id)), new Set(['ph-new', 'cl-old', 'ph-other']));
});

test('переполненная область разбивается на четыре невырожденных квадранта', async () => {
  let calls = 0;
  const polygonParameters = [];
  const request = async (_endpoint, parameters) => {
    calls++;
    if (parameters.polygon) {
      polygonParameters.push(parameters);
      return response([]);
    }
    return response(Array.from({ length: 10 }, (_, index) => branch(`ph-${index}`, `Аптека ${index}`, 'Адрес')), 51);
  };
  const imported = await fetchDistrictCategory(
    feature,
    { districtId: 'district-1', regionId: '38' },
    { id: 'rubric-ph', name: 'аптеки' },
    'pharmacy',
    request,
    { log: () => {}, districts },
  );
  assert.equal(calls, 5);
  assert.equal(polygonParameters.length, 4);
  assert.deepEqual(polygonParameters.map((parameters) => parameters.polygon), [
    'POLYGON((30.0000000 59.0000000, 30.5000000 59.0000000, 30.5000000 59.5000000, 30.0000000 59.5000000, 30.0000000 59.0000000))',
    'POLYGON((30.5000000 59.0000000, 31.0000000 59.0000000, 31.0000000 59.5000000, 30.5000000 59.5000000, 30.5000000 59.0000000))',
    'POLYGON((30.0000000 59.5000000, 30.5000000 59.5000000, 30.5000000 60.0000000, 30.0000000 60.0000000, 30.0000000 59.5000000))',
    'POLYGON((30.5000000 59.5000000, 31.0000000 59.5000000, 31.0000000 60.0000000, 30.5000000 60.0000000, 30.5000000 59.5000000))',
  ]);
  assert.ok(polygonParameters.every((parameters) => (
    parameters.region_id === '38' && !Object.hasOwn(parameters, 'district_id')
  )));
  assert.equal(imported.facilities.length, 0);
});

test('рост total свыше 50 на следующей странице запускает разбиение области', async () => {
  let parentPolygon;
  let parentCalls = 0;
  const childPolygons = [];
  const request = async (_endpoint, parameters) => {
    parentPolygon ??= parameters.polygon;
    if (parameters.polygon === parentPolygon) {
      parentCalls++;
      const page = Number(parameters.page);
      const items = Array.from({ length: 10 }, (_, index) => (
        branch(`overflow-${page}-${index}`, `Аптека ${page}-${index}`, 'Адрес')
      ));
      return response(items, page === 1 ? 50 : 51);
    }
    childPolygons.push(parameters.polygon);
    return response([]);
  };
  const imported = await fetchDistrictCategory(
    feature,
    { districtId: 'district-1', regionId: '38' },
    { id: 'rubric-ph', name: 'аптеки' },
    'pharmacy',
    request,
    {
      log: () => {},
      districts,
      bounds: { minLon: 30, minLat: 59, maxLon: 31, maxLat: 60 },
    },
  );
  assert.equal(parentCalls, 2);
  assert.equal(childPolygons.length, 4);
  assert.equal(imported.facilities.length, 0);
});

test('multi-region импорт сохраняет успешный регион при ошибке следующего', async (t) => {
  const root = temporaryCache(t);
  const moscow = {
    ...region,
    slug: 'moscow',
    name: 'Москва',
    shortName: 'Москва',
    salesSubjects: ['Москва'],
    geocoderRegion: 'Москва',
  };
  writeJsonAtomic(regionPaths(region, root).districts, districts);
  writeJsonAtomic(regionPaths(moscow, root).districts, {
    ...districts,
    features: [{ ...feature, properties: { ...feature.properties, region: 'moscow' } }],
  });
  const request = async (endpoint, parameters) => {
    if (endpoint === '/3.0/items/geocode') {
      if (parameters.q.includes('Москва')) throw new Error('Временная ошибка региона');
      return response([{ id: 'district-1', name: 'Центральный район', type: 'district', region_id: '38', point: { lon: 30.5, lat: 59.5 } }]);
    }
    if (endpoint === '/2.0/catalog/rubric/search') {
      return response([{ id: parameters.q === 'аптеки' ? 'rubric-ph' : 'rubric-cl', name: parameters.q }]);
    }
    if (endpoint === '/3.0/items') {
      return response([branch(parameters.rubric_id === 'rubric-ph' ? 'ph-1' : 'cl-1', 'Объект', 'Адрес')]);
    }
    throw new Error(`Неожиданный запрос: ${endpoint}`);
  };
  const result = await importSelectedRegions(request, [region, moscow], {
    root,
    log: () => {},
    logError: () => {},
  });
  assert.equal(result.succeeded.length, 1);
  assert.equal(result.succeeded[0].region.slug, 'spb');
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].region.slug, 'moscow');
  assert.equal(JSON.parse(fs.readFileSync(regionPaths(region, root).objects, 'utf8')).length, 2);
  assert.ok(fs.existsSync(regionPaths(region, root).meta));
  assert.equal(fs.existsSync(regionPaths(moscow, root).objects), false);
});
