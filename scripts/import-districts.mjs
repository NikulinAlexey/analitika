#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib/sales-source.mjs';
import { featureCenter } from './lib/district-geo.mjs';

const SPB = ['Адмиралтейский', 'Василеостровский', 'Выборгский', 'Приморский', 'Калининский', 'Кировский', 'Красногвардейский', 'Красносельский', 'Курортный', 'Московский', 'Невский', 'Петроградский', 'Петродворцовый', 'Пушкинский', 'Фрунзенский', 'Центральный', 'Колпинский', 'Кронштадтский'];
const LO = ['Выборгский район', 'Всеволожский район', 'Кировский район', 'Тосненский район', 'Ломоносовский район', 'Гатчинский район', 'Волосовский район', 'Сланцевский район', 'Кингисеппский район', 'Лужский район', 'Приозерский район', 'Волховский район', 'Киришский район', 'Бокситогорский район', 'Тихвинский район', 'Подпорожский район'];
const CACHE_DIR = path.join(ROOT, '.cache', 'osm');
const OUTPUT_PATH = path.join(ROOT, 'public', 'data', 'districts.geojson');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readCache(fileName) {
  const filePath = path.join(CACHE_DIR, fileName);
  return fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : {};
}

async function loadMissing(names, region, cache, fileName) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  let fetched = 0;
  for (const name of names) {
    if (cache[name]?.geojson) continue;
    const url = new URL('https://nominatim.openstreetmap.org/search');
    url.search = new URLSearchParams({
      q: `${name}, ${region === 'spb' ? 'Санкт-Петербург' : 'Ленинградская область'}, Россия`,
      format: 'jsonv2',
      polygon_geojson: '1',
      limit: '1',
    });
    const response = await fetch(url, { headers: { 'User-Agent': 'analitika-district-import/1.0' } });
    if (!response.ok) throw new Error(`Nominatim ${response.status}: повторите позже, существующий кэш сохранён`);
    const [item] = await response.json();
    if (!item?.geojson || !['Polygon', 'MultiPolygon'].includes(item.geojson.type)) {
      throw new Error(`Не найдена полигональная геометрия: ${name}`);
    }
    cache[name] = { osmId: item.osm_id, displayName: item.display_name, geojson: item.geojson };
    fs.writeFileSync(path.join(CACHE_DIR, fileName), JSON.stringify(cache));
    fetched++;
    console.log(`${name}: OSM relation ${item.osm_id}`);
    await sleep(2100);
  }
  if (!fetched) console.log(`${region}: все геометрии взяты из кэша`);
}

function makeFeature(name, region, cache) {
  const geometry = cache[name]?.geojson;
  if (!geometry) throw new Error(`Нет геометрии района ${name}`);
  const feature = {
    type: 'Feature',
    id: `${region}:${name}`,
    properties: { name, region },
    geometry,
  };
  feature.properties.center = featureCenter(feature);
  return feature;
}

async function main() {
  const spbCache = readCache('spb-districts.json');
  const loCache = readCache('lo-districts.json');
  await loadMissing(SPB, 'spb', spbCache, 'spb-districts.json');
  await loadMissing(LO, 'lo', loCache, 'lo-districts.json');
  const features = [
    ...SPB.map((name) => makeFeature(name, 'spb', spbCache)),
    ...LO.map((name) => makeFeature(name, 'lo', loCache)),
  ];
  const names = new Set(features.map((feature) => feature.properties.name));
  const uniqueNames = new Set(features.map((feature) => `${feature.properties.region}:${feature.properties.name}`));
  if (features.length !== 34 || uniqueNames.size !== 34 || names.size !== 34) {
    throw new Error('Районы содержат дубли или неполный список');
  }
  const collection = {
    type: 'FeatureCollection',
    attribution: '© OpenStreetMap contributors',
    features,
  };
  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(collection)}\n`);
  console.log(`Записано: ${path.relative(ROOT, OUTPUT_PATH)} — ${features.length} районов`);
}

await main();
