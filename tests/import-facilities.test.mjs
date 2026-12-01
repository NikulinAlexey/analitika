import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createClient,
  fetchDistrictCategory,
  importFacilityRegistry,
  resolveRubric,
} from '../scripts/import-facilities.mjs';
import { facilityIdFromSource } from '../scripts/lib/facility-registry.mjs';

const feature = {
  properties: { name: 'Центральный', region: 'spb' },
  geometry: { type: 'Polygon', coordinates: [[[30, 59], [31, 59], [31, 60], [30, 60], [30, 59]]] },
};
const districts = { type: 'FeatureCollection', features: [feature] };
const response = (items, total = items.length) => ({ meta: { code: 200 }, result: { items, total } });
const branch = (id, name, address) => ({
  id,
  type: 'branch',
  name,
  name_ex: { short_name: name },
  full_address_name: address,
  point: { lon: 30.5, lat: 59.5 },
});

function requestWithinPolygons(items) {
  return async (_endpoint, parameters) => {
    const coordinates = [...parameters.polygon.matchAll(/(\d+\.\d+) (\d+\.\d+)/g)]
      .map((match) => ({ lon: Number(match[1]), lat: Number(match[2]) }));
    const minLon = Math.min(...coordinates.map((point) => point.lon));
    const maxLon = Math.max(...coordinates.map((point) => point.lon));
    const minLat = Math.min(...coordinates.map((point) => point.lat));
    const maxLat = Math.max(...coordinates.map((point) => point.lat));
    const inside = items.filter((item) => (
      item.point.lon >= minLon && item.point.lon <= maxLon
      && item.point.lat >= minLat && item.point.lat <= maxLat
    ));
    const page = Number(parameters.page ?? 1);
    return response(inside.slice((page - 1) * 10, page * 10), inside.length);
  };
}

test('пустой ответ Results not found преобразуется в пустую страницу', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dgis-client-'));
  const request = createClient('test-key', {
    cacheDir,
    delayMs: 0,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ meta: { code: 404, error: { message: 'Results not found' } } }),
    }),
  });
  const payload = await request('/3.0/items', { page: '1' });
  assert.deepEqual(payload.result.items, []);
  assert.equal(payload.result.total, 0);
  fs.rmSync(cacheDir, { recursive: true, force: true });
});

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
      return response([{ id: parameters.q === 'аптеки' ? 'rubric-ph' : 'rubric-cl', name: parameters.q }]);
    }
    if (endpoint === '/3.0/items' && parameters.rubric_id === 'rubric-ph') {
      return response([branch('ph-1', 'Ригла', 'Санкт-Петербург, Невский проспект, 1')]);
    }
    if (endpoint === '/3.0/items' && parameters.rubric_id === 'rubric-cl') {
      return response([branch('cl-1', 'Поликлиника №1', 'Санкт-Петербург, Садовая улица, 2')]);
    }
    throw new Error(`Неожиданный запрос: ${endpoint}`);
  };
  const imported = await importFacilityRegistry(request, districts, { log: () => {} });
  assert.equal(imported.facilities.length, 2);
  assert.deepEqual(new Set(imported.facilities.map((item) => item.type)), new Set(['pharmacy', 'clinic']));
  assert.equal(imported.facilities.find((item) => item.sourceId === 'ph-1').id, facilityIdFromSource('pharmacy', 'ph-1'));
  assert.equal(imported.coverage[0].districtId, 'district-1');
  assert.ok(calls.filter((call) => call.endpoint === '/3.0/items').every((call) => (
    call.parameters.polygon.startsWith('POLYGON((')
  )));
});

test('для поликлиник объединяются только профильные рубрики', async () => {
  const request = async () => response([
    { id: '225', name: 'Детские поликлиники' },
    { id: '224', name: 'Взрослые поликлиники' },
    { id: '226', name: 'Стоматологические поликлиники' },
    { id: '112853', name: 'Детские стоматологические поликлиники' },
    { id: '205', name: 'Ветеринарные клиники' },
    { id: '4521', name: 'Многопрофильные медицинские центры' },
  ]);
  const rubric = await resolveRubric('clinic', '38', request);
  assert.equal(rubric.id, '225,224,226,112853');
});

test('область с 11 объектами читается двумя страницами без потерь', async () => {
  const items = Array.from({ length: 11 }, (_, index) => ({
    ...branch(`ph-${index}`, `Аптека ${index}`, `Адрес ${index}`),
    point: { lon: 30.1 + (index % 4) * 0.15, lat: 59.1 + Math.floor(index / 4) * 0.2 },
  }));
  const imported = await fetchDistrictCategory(
    feature,
    { districtId: 'district-1', regionId: '38' },
    { id: 'rubric-ph', name: 'аптеки' },
    'pharmacy',
    requestWithinPolygons(items),
    { log: () => {}, districts },
  );
  assert.equal(imported.facilities.length, 11);
});

test('повторяющаяся страница вызывает деление области вместо потери данных', async () => {
  const items = Array.from({ length: 11 }, (_, index) => ({
    ...branch(`repeat-${index}`, `Аптека ${index}`, `Адрес ${index}`),
    point: { lon: 30.1 + (index % 4) * 0.15, lat: 59.1 + Math.floor(index / 4) * 0.2 },
  }));
  const paginated = requestWithinPolygons(items);
  const request = async (endpoint, parameters) => (
    parameters.page === '2'
      ? response(items.slice(0, 10), items.length)
      : paginated(endpoint, parameters)
  );
  const imported = await fetchDistrictCategory(
    feature,
    { districtId: 'district-1', regionId: '38' },
    { id: 'rubric-ph', name: 'аптеки' },
    'pharmacy',
    request,
    { log: () => {}, districts },
  );
  assert.equal(imported.facilities.length, 11);
});

test('неполная страница на минимальной глубине не выдаётся за полный импорт', async () => {
  const request = async () => response([], 1);
  await assert.rejects(
    fetchDistrictCategory(
      feature,
      { districtId: 'district-1', regionId: '38' },
      { id: 'rubric-ph', name: 'аптеки' },
      'pharmacy',
      request,
      { log: () => {}, districts, depth: 12 },
    ),
    /неполная страница/,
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

test('область с более чем 50 объектами делится без потери филиалов', async () => {
  const items = Array.from({ length: 51 }, (_, index) => ({
    ...branch(`ph-${index}`, `Аптека ${index}`, `Адрес ${index}`),
    point: { lon: 30.1 + (index % 6) * 0.12, lat: 59.1 + Math.floor(index / 6) * 0.08 },
  }));
  const imported = await fetchDistrictCategory(
    feature,
    { districtId: 'district-1', regionId: '38' },
    { id: 'rubric-ph', name: 'аптеки' },
    'pharmacy',
    requestWithinPolygons(items),
    { log: () => {}, districts },
  );
  assert.equal(imported.facilities.length, 51);
});
