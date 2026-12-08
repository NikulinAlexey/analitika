import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  districtFromAddress,
  regionForSubject,
  regionPaths,
  validateRegionManifest,
} from '../scripts/lib/region-registry.mjs';

const region = (slug, name, subject, districts = ['Центральный']) => ({
  slug,
  name,
  shortName: name,
  enabled: true,
  salesSubjects: [subject],
  geocoderRegion: name,
  center: [30, 60],
  zoom: 8,
  districts,
  files: { districts: 'districts.geojson', objects: 'objects.json', meta: 'meta.json' },
});

test('реестр принимает новый регион без изменения алгоритма', () => {
  const manifest = {
    schemaVersion: 1,
    regions: [
      region('spb', 'Санкт-Петербург', 'Санкт-Петербург'),
      region('lo', 'Ленинградская область', 'Ленинградская область'),
      region('moscow', 'Москва', 'Москва', ['Центральный', 'Северный']),
    ],
  };
  assert.equal(validateRegionManifest(manifest).regions.length, 3);
  assert.equal(regionForSubject('Москва', manifest).slug, 'moscow');
  assert.equal(regionForSubject('неизвестный субъект', manifest), null);
});

test('одинаковые названия районов в разных регионах не конфликтуют', () => {
  const spb = region('spb', 'Санкт-Петербург', 'Санкт-Петербург');
  const moscow = region('moscow', 'Москва', 'Москва');
  const manifest = { schemaVersion: 1, regions: [spb, moscow] };
  assert.equal(validateRegionManifest(manifest), manifest);
  assert.notEqual(regionPaths(spb).objects, regionPaths(moscow).objects);
  assert.equal(regionPaths(spb).objects, path.join(regionPaths(spb).directory, 'objects.json'));
});

test('реестр отклоняет один субъект у двух регионов', () => {
  const manifest = {
    schemaVersion: 1,
    regions: [
      region('spb', 'Санкт-Петербург', 'Санкт-Петербург'),
      region('duplicate', 'Другой регион', 'Санкт-Петербург'),
    ],
  };
  assert.throws(() => validateRegionManifest(manifest), /нескольким регионам/);
});

test('район из адреса определяется по конфигурации любого региона', () => {
  const lo = region('lo', 'Ленинградская область', 'Ленинградская область', ['Выборгский район']);
  const moscow = region('moscow', 'Москва', 'Москва', ['Центральный']);
  assert.equal(districtFromAddress('Россия, Ленинградская область, Выборгский район, улица Ленина, 1', lo), 'Выборгский район');
  assert.equal(districtFromAddress('Москва, Центральный район, улица Ленина, 1', moscow), 'Центральный');
  assert.equal(districtFromAddress('Адрес без района', moscow), null);
});
