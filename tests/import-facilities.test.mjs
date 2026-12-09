import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createClient,
  districtCandidates,
  fetchDistrictCategory,
  importSelectedRegions,
  mergeImportedFacilities,
} from '../scripts/import-facilities.mjs';

const feature = {
  type: 'Feature',
  properties: { region: 'Тестовый регион', name: 'Тестовый район' },
  geometry: {
    type: 'Polygon',
    coordinates: [[[30, 59], [31, 59], [31, 60], [30, 60], [30, 59]]],
  },
};
const districts = { type: 'FeatureCollection', features: [feature] };
const region = {
  slug: 'test',
  catalogRegionId: '38',
  geocoderRegion: 'Тестовый регион',
  objects: 'objects.json',
  meta: 'meta.json',
  districts: 'districts.json',
  sales: 'sales.enc.json',
};
const facility = (id, sourceId, district = 'Тестовый район') => ({
  id, sourceId, district, type: 'pharmacy', name: id, address: id, lon: 30.5, lat: 59.5,
});

test('отсутствие сети в offline-режиме запрещено до fetch', async () => {
  let fetched = false;
  const request = createClient('', {
    cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), '2gis-offline-')),
    fetchImpl: async () => { fetched = true; },
  });
  await assert.rejects(
    request('/3.0/items', { district_id: '1' }),
    /Сеть отключена/,
  );
  assert.equal(fetched, false);
  assert.deepEqual(request.getStats(), { cacheHits: 0, apiRequests: 0, maxRequests: 50 });
});

test('API-ответ кэшируется без повторного сетевого запроса', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), '2gis-cache-'));
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return { ok: true, json: async () => ({ meta: { code: 200 }, result: { items: [] } }) };
  };
  const request = createClient('secret', { cacheDir, fetchImpl, online: true, delayMs: 0 });
  const first = await request('/3.0/items', { district_id: '1' });
  const second = await request('/3.0/items', { district_id: '1' });
  assert.equal(calls, 1);
  assert.deepEqual(first, second);
  assert.deepEqual(request.getStats(), { cacheHits: 1, apiRequests: 1, maxRequests: 50 });
});

test('HTTP-ошибка содержит параметры запроса, но не URL с ключом', async () => {
  const request = createClient('secret', {
    cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), '2gis-http-error-')),
    fetchImpl: async () => ({ ok: false, status: 500 }),
    online: true,
  });
  await assert.rejects(
    request('/3.0/items', { district_id: 'district-1', rubric_id: '207' }),
    (error) => error.message.includes('HTTP 500')
      && error.message.includes('district_id')
      && !error.message.includes('secret'),
  );
});

test('кэш не зависит от API-ключа', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), '2gis-key-cache-'));
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return { ok: true, json: async () => ({ meta: { code: 200 }, result: { items: [] } }) };
  };
  await createClient('old-key', { cacheDir, fetchImpl, online: true, delayMs: 0 })('/3.0/items', { district_id: '1' });
  await createClient('new-key', { cacheDir, fetchImpl, online: true, delayMs: 0 })('/3.0/items', { district_id: '1' });
  assert.equal(calls, 1);
});

test('достигнутый API-бюджет блокирует сеть до fetch', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), '2gis-budget-'));
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return { ok: true, json: async () => ({ meta: { code: 200 }, result: { items: [] } }) };
  };
  const request = createClient('secret', { cacheDir, fetchImpl, online: true, maxRequests: 1, delayMs: 0 });
  await request('/3.0/items', { district_id: '1' });
  await assert.rejects(request('/3.0/items', { district_id: '2' }), /бюджет 1/);
  assert.equal(calls, 1);
});

test('offline-клиент не записывает objects.json при отсутствии сетевых ответов', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'facility-offline-'));
  const originalObjects = [facility('old', 'old-source')];
  fs.writeFileSync(path.join(root, 'districts.json'), JSON.stringify(districts));
  fs.writeFileSync(path.join(root, 'objects.json'), JSON.stringify(originalObjects, null, 2));
  const request = createClient('', { cacheDir: path.join(root, 'cache') });
  const imported = await importSelectedRegions(request, [region], { root, log: () => {}, logError: () => {} });
  assert.equal(imported.failed.length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'objects.json'), 'utf8')), originalObjects);
  assert.equal(fs.existsSync(path.join(root, 'meta.json')), false);
});

test('район ищется среди adm_div при геометрии, представленной точкой', () => {
  const candidates = districtCandidates({
    result: {
      items: [{
        id: 'city-1',
        type: 'adm_div.city',
        name: 'Город',
        point: { lon: 30.5, lat: 59.5 },
        region_id: '0',
        adm_div: [
          { id: 'region-1', type: 'region', name: 'Регион' },
          { id: 'district-1', type: 'district', name: 'Тестовый район' },
        ],
      }],
    },
  }, feature);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].districtId, 'district-1');
  assert.equal(candidates[0].regionId, 'region-1');
});

test('район с собственной геометрией тоже разрешается однозначно', () => {
  const candidates = districtCandidates({
    result: {
      items: [{
        id: 'district-2',
        type: 'district',
        name: 'Тестовый район',
        region_id: '38',
        geometry: { type: 'Polygon' },
      }],
    },
  }, feature);
  assert.deepEqual(candidates.map((item) => [item.districtId, item.regionId]), [['district-2', '38']]);
});

test('точка поликлиники относится к своему району', async () => {
  const request = async (endpoint) => {
    if (endpoint !== '/3.0/items') throw new Error('unexpected');
    return {
      result: {
        total: 1,
        items: [{
          id: 'clinic-1',
          name: 'Поликлиника',
          name_ex: { primary: 'Поликлиника', legal_name: 'ГБУЗ Поликлиника' },
          point: { lon: 30.5, lat: 59.5 },
          full_address_name: 'Тестовый адрес',
        }],
      },
    };
  };
  const imported = await fetchDistrictCategory(
    feature,
    { districtId: 'district-1', regionId: '38' },
    { id: 'rubric-cl', name: 'поликлиники' },
    'clinic',
    request,
    { log: () => {}, districts },
  );
  assert.equal(imported.facilities.length, 1);
  assert.equal(imported.facilities[0].legalName, 'ГБУЗ Поликлиника');
  assert.equal(imported.facilities[0].coordinateStatus, 'address');
});

test('district-запрос не смешивается с region_id', async () => {
  const calls = [];
  const request = async (endpoint, parameters) => {
    calls.push({ endpoint, parameters });
    return { result: { total: 0, items: [] } };
  };
  await fetchDistrictCategory(
    feature,
    { districtId: 'district-1', regionId: '38' },
    { id: 'rubric-ph', name: 'аптеки' },
    'pharmacy',
    request,
    { log: () {}, districts },
  );
  const placesCalls = calls.filter((call) => call.endpoint === '/3.0/items');
  assert.ok(placesCalls.length > 0);
  assert.ok(placesCalls.every((call) => (
    call.parameters.district_id === 'district-1' && !Object.hasOwn(call.parameters, 'region_id')
  )));
});

test('более 50 объектов делит район на четыре части', async () => {
  const polygons = [];
  const request = async (_endpoint, parameters) => {
    if (parameters.polygon && polygons.length === 0) {
      polygons.push(parameters.polygon);
      return {
        result: {
          total: 51,
          items: Array.from({ length: 10 }, (_, index) => ({
            id: `overflow-${index}`,
            name: 'Аптека',
            point: { lon: 30.5, lat: 59.5 },
            full_address_name: 'Адрес',
          })),
        },
      };
    }
    if (parameters.polygon) polygons.push(parameters.polygon);
    return { result: { total: 0, items: [] } };
  };
  const imported = await fetchDistrictCategory(
    feature,
    { districtId: 'district-1', regionId: '38' },
    { id: 'rubric-ph', name: 'аптеки' },
    'pharmacy',
    request,
    { log: () => {}, districts },
  );
  assert.equal(polygons.length, 5);
  assert.equal(imported.facilities.length, 0);
  const polygonParameters = polygons.slice(1).map((polygon) => {
    const match = /POLYGON\(\((.*)\)\)/.exec(polygon);
    return match ? match[1] : polygon;
  });
  assert.deepEqual(polygonParameters, [
    '30.0000000 59.0000000, 30.5000000 59.0000000, 30.5000000 59.5000000, 30.0000000 59.5000000, 30.0000000 59.0000000',
    '30.5000000 59.0000000, 31.0000000 59.0000000, 31.0000000 59.5000000, 30.5000000 59.5000000, 30.5000000 59.0000000',
    '30.0000000 59.5000000, 30.5000000 59.5000000, 30.5000000 60.0000000, 30.0000000 60.0000000, 30.0000000 59.5000000',
    '30.5000000 59.5000000, 31.0000000 59.5000000, 31.0000000 60.0000000, 30.5000000 60.0000000, 30.5000000 59.5000000',
  ]);
  const childRequests = [];
  const verifyRequest = async (_endpoint, parameters) => {
    childRequests.push(parameters);
    if (childRequests.length === 1) return { result: { total: 51, items: Array.from({ length: 10 }, (_, index) => branch(`overflow-${index}`, `Аптека ${index}`, 'Адрес')) } };
    return { result: { total: 0, items: [] } };
  };
  await fetchDistrictCategory(
    feature,
    { districtId: 'district-1', regionId: '38' },
    { id: 'rubric-ph', name: 'аптеки' },
    'pharmacy',
    verifyRequest,
    { log: () => {}, districts },
  );
  assert.ok(childRequests.slice(1).every((parameters) => (
    parameters.region_id === '38' && !Object.hasOwn(parameters, 'district_id')
  )));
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
    { log: () => {}, districts, bounds: { minLon: 30, minLat: 59, maxLon: 31, maxLat: 60 } },
  );
  assert.equal(parentCalls, 2);
  assert.equal(childPolygons.length, 4);
  assert.equal(imported.facilities.length, 0);
});

test('региональный импорт проверяет координаты и сохраняет meta', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'facility-import-'));
  fs.writeFileSync(path.join(root, 'districts.json'), JSON.stringify(districts));
  fs.writeFileSync(path.join(root, 'objects.json'), '[]');
  const request = async (endpoint, parameters) => {
    if (endpoint === '/3.0/items/geocode') {
      return { result: { items: [{ id: 'district-1', type: 'district', name: 'Тестовый район', region_id: '38' }] } };
    }
    if (endpoint === '/2.0/catalog/rubric/search') {
      return { result: { items: [{ id: `rubric-${parameters.q}`, name: parameters.q }] } };
    }
    if (endpoint === '/3.0/items') {
      const clinic = parameters.rubric_id === 'rubric-поликлиники';
      return {
        result: {
          total: 1,
          items: [{
            id: clinic ? 'clinic-1' : 'pharmacy-1',
            name: clinic ? 'Поликлиника' : 'Аптека',
            point: { lon: 30.5, lat: 59.5 },
            full_address_name: 'Тестовый адрес',
          }],
        },
      };
    }
    throw new Error('unexpected');
  };
  request.getStats = () => ({ cacheHits: 0, apiRequests: 4, maxRequests: 50 });
  const imported = await importSelectedRegions(request, [region], { root, log: () => {} });
  assert.equal(imported.failed.length, 0);
  const saved = JSON.parse(fs.readFileSync(path.join(root, 'objects.json'), 'utf8'));
  assert.equal(saved.length, 2);
  assert.equal(saved.every((item) => item.source === '2gis' && item.district === 'Тестовый район'), true);
  const meta = JSON.parse(fs.readFileSync(path.join(root, 'meta.json'), 'utf8'));
  assert.equal(meta.status, 'ready');
  assert.equal(meta.facilities.total, 2);
  assert.equal(meta.lastImport.apiRequests, 4);
});

test('частичный импорт сохраняет объекты других районов и типов', () => {
  const existing = [
    facility('ph-old', 'ph-old'),
    { ...facility('ph-other', 'ph-other', 'Другой район'), lon: 30.6 },
    { ...facility('cl-old', 'cl-old'), type: 'clinic' },
  ];
  const imported = [facility('ph-new', 'ph-new')];
  const merged = mergeImportedFacilities(existing, imported, districts, 'pharmacy');
  assert.deepEqual(new Set(merged.map((item) => item.sourceId)), new Set(['ph-other', 'cl-old', 'ph-new']));
});

test('ошибка региона не перезаписывает objects.json и не отменяет успешный регион', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'facility-failure-'));
  fs.writeFileSync(path.join(root, 'districts.json'), JSON.stringify(districts));
  fs.writeFileSync(path.join(root, 'objects.json'), JSON.stringify([facility('old', 'old-source')]));
  const successRegion = {
    ...region,
    slug: 'success',
    objects: 'success-objects.json',
    meta: 'success-meta.json',
    districts: 'success-districts.json',
  };
  fs.writeFileSync(path.join(root, 'success-districts.json'), JSON.stringify(districts));
  fs.writeFileSync(path.join(root, 'success-objects.json'), '[]');
  const request = async (endpoint, parameters) => {
    if (endpoint === '/3.0/items/geocode') {
      if (parameters.q.includes('ошибка')) throw new Error('network failed');
      return { result: { items: [{ id: 'district-1', type: 'district', name: 'Тестовый район', region_id: '38' }] } };
    }
    if (endpoint === '/2.0/catalog/rubric/search') {
      return { result: { items: [{ id: `rubric-${parameters.q}`, name: parameters.q }] } };
    }
    return { result: { total: 1, items: [{ id: `new-${parameters.rubric_id}`, name: 'Объект', point: { lon: 30.5, lat: 59.5 } }] } };
  };
  request.getStats = () => ({ cacheHits: 0, apiRequests: 3, maxRequests: 50 });
  const failedRegion = { ...region, slug: 'failed', geocoderRegion: 'ошибка' };
  const imported = await importSelectedRegions(request, [successRegion, failedRegion], { root, log: () => {}, logError: () => {} });
  assert.equal(imported.succeeded.length, 1);
  assert.equal(imported.failed.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'objects.json'), 'utf8'))[0].sourceId, 'old-source');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'success-objects.json'), 'utf8')).length, 2);
  assert.equal(fs.existsSync(path.join(root, 'meta.json')), false);
});

function response(items, total = items.length) {
  return { meta: { code: 200 }, result: { items, total } };
}

function branch(id, name, address) {
  return { id, name, full_address_name: address, point: { lon: 30.5, lat: 59.5 } };
}
