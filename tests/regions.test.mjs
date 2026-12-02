import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT,
  assertConvertPath,
  assertImportEnabled,
  categoriesFromArgs,
  dataPath,
  districtQuery,
  filterDistrictsForRegion,
  recordInRegion,
  resolveRegion,
  regionsConfig,
} from '../scripts/lib/regions.mjs';
import { importFacilityRegistry } from '../scripts/import-facilities.mjs';
import { matchFacilitiesToSales } from '../scripts/lib/facility-matching.mjs';

const response = (items, total = items.length) => ({ meta: { code: 200 }, result: { items, total } });
const districts = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/districts.geojson'), 'utf8'));

test('конфигурация содержит общий режим и data-only субъекты текущего Excel', () => {
  assert.equal(regionsConfig.defaultRegion, 'all');
  assert.equal(new Set(regionsConfig.regions.map((region) => region.code)).size, regionsConfig.regions.length);
  const dataOnly = ['arkhangelsk', 'kaliningrad', 'pskov', 'karelia', 'komi', 'murmansk', 'novgorod', 'nenets'];
  for (const code of dataOnly) {
    assert.equal(resolveRegion(code).map.enabled, false, code);
    assert.ok(resolveRegion(code).subjects.length, code);
  }
  assert.equal(resolveRegion('all').subjects.length, 0);
  assert.equal(resolveRegion('spb-lo').map.enabled, true);
});

test('Node разрешает браузерные data paths внутри public, а Excel — от корня проекта', () => {
  const region = resolveRegion('all');
  assert.equal(dataPath(region, 'sales'), path.join(ROOT, 'public/data/sales.enc.json'));
  assert.equal(dataPath(region, 'objects'), path.join(ROOT, 'public/data/objects.json'));
  assert.equal(dataPath(region, 'districts'), path.join(ROOT, 'public/data/districts.geojson'));
  assert.equal(dataPath(region, 'raw'), path.join(ROOT, 'src/rawData'));
});

test('фильтр субъектов нечувствителен к ё, регистру и обозначению города', () => {
  const pskov = resolveRegion('pskov');
  assert.equal(recordInRegion({ sub: ' Псковская  область ' }, pskov), true);
  assert.equal(recordInRegion({ sub: 'Санкт-Петербург' }, pskov), false);
  assert.equal(recordInRegion({ sub: 'Любой субъект' }, resolveRegion('all')), true);
});

test('СПб и ЛО фильтруются из общего GeoJSON без изменения исходника', () => {
  const spb = filterDistrictsForRegion(districts, resolveRegion('spb'));
  const lo = filterDistrictsForRegion(districts, resolveRegion('lo'));
  const all = filterDistrictsForRegion(districts, resolveRegion('all'));
  assert.equal(spb.features.length, 18);
  assert.equal(lo.features.length, 16);
  assert.equal(all.features.length, 34);
  assert.equal(districts.features.length, 34);
  assert.ok(spb.features.every((feature) => feature.properties.region === 'spb'));
  assert.ok(lo.features.every((feature) => feature.properties.region === 'lo'));
});

test('выборочная конвертация не может перезаписать общий файл продаж', () => {
  assert.doesNotThrow(() => assertConvertPath(resolveRegion('all')));
  assert.throws(() => assertConvertPath(resolveRegion('spb')), /общий файл продаж/);
  const own = {
    ...resolveRegion('spb'),
    code: 'new-region',
    data: { ...resolveRegion('spb').data, sales: 'data/regions/new/sales.enc.json' },
  };
  assert.doesNotThrow(() => assertConvertPath(own));
});

test('импорт разрешён только владельцу справочника, категории проверяются', () => {
  assert.doesNotThrow(() => assertImportEnabled(resolveRegion('spb-lo')));
  assert.throws(() => assertImportEnabled(resolveRegion('spb')), /отключён/);
  assert.deepEqual(categoriesFromArgs(['--types=pharmacy']), ['pharmacy']);
  assert.deepEqual(categoriesFromArgs(['--types=clinic,pharmacy,clinic']), ['clinic', 'pharmacy']);
  assert.throws(() => categoriesFromArgs(['--types=hospital']), /Неизвестные категории/);
});

test('запрос района строится из конфигурации нового региона', () => {
  const region = {
    ...resolveRegion('spb'),
    code: 'new-region',
    areaNames: { new: 'Новый субъект' },
    import: { enabled: true },
  };
  const query = districtQuery({ properties: { name: 'Центральный', region: 'new' } }, region);
  assert.equal(query, 'Центральный, Новый субъект');
});

test('импорт нового региона использует referenceQuery и только выбранную категорию', async () => {
  const shape = {
    type: 'Feature',
    properties: { name: 'Тестовый', region: 'new', center: [30, 60] },
    geometry: { type: 'Polygon', coordinates: [[[29, 59], [31, 59], [31, 61], [29, 61], [29, 59]]] },
  };
  const calls = [];
  const request = async (endpoint, parameters) => {
    calls.push({ endpoint, parameters });
    if (endpoint === '/3.0/items/geocode') {
      assert.equal(parameters.q, 'Тестовый район, Новый субъект');
      return response([{ id: 'district-1', name: 'Тестовый', type: 'district', region_id: 'region-1' }]);
    }
    if (endpoint === '/2.0/catalog/rubric/search') {
      assert.equal(parameters.q, 'аптеки');
      return response([{ id: 'rubric-ph', name: 'аптеки' }]);
    }
    if (endpoint === '/3.0/items') {
      return response([{
        id: 'branch-new', type: 'branch', name: 'Аптека',
        point: { lon: 30, lat: 60 }, full_address_name: 'Новый субъект, Тестовая улица, 1',
      }]);
    }
    throw new Error(endpoint);
  };
  const imported = await importFacilityRegistry(request, { type: 'FeatureCollection', features: [shape] }, {
    types: ['pharmacy'],
    categoryQueries: { pharmacy: 'аптеки' },
    referenceQuery: 'Тестовый район, Новый субъект',
    log: () => {},
  });
  assert.equal(imported.facilities.length, 1);
  assert.equal(imported.facilities[0].region, 'new');
  assert.equal(calls.filter((call) => call.endpoint === '/2.0/catalog/rubric/search').length, 1);
});

test('matcher получает регион из конфигурации, а не из списка СПб/ЛО', () => {
  const record = {
    d: '2026-01-01', m: '2026-01', a: 'Агент', sub: 'Новый субъект', ct: null, dst: null,
    ch: 'Аптека', p: 'БАД', n: 'Сеть', pt: 'ООО Участник', q: 1, s: 100,
    address: 'Новый субъект, Тестовая улица, 1', inn: '7700000000',
  };
  const facility = {
    id: 'ph-new', sourceId: 'branch-new', source: '2gis', type: 'pharmacy', region: 'new',
    name: 'Аптека', address: 'Новый субъект, Тестовая улица, 1', district: 'Тестовый', lon: 30, lat: 60,
  };
  const matched = matchFacilitiesToSales([record], [facility], {
    subjectsByRegion: { new: ['Новый субъект'] },
  });
  assert.equal(matched.report.summary.auto, 1);
  assert.deepEqual(matched.facilities[0].matchKeys.length, 1);
});
