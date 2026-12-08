#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  ROOT,
  enabledRegions,
  getRegion,
  readRegionManifest,
  regionPaths,
  updateRegionMeta,
  writeJsonAtomic,
} from './lib/region-registry.mjs';
import { featureCenter } from './lib/district-geo.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readCache(region) {
  const filePath = path.join(ROOT, '.cache', 'osm', `${region.slug}-districts.json`);
  return fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : {};
}

function writeCache(region, cache) {
  const filePath = path.join(ROOT, '.cache', 'osm', `${region.slug}-districts.json`);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(cache));
}

async function loadMissing(region, cache, online) {
  let fetched = 0;
  for (const name of region.districts) {
    if (cache[name]?.geojson) continue;
    if (!online) throw new Error(`${region.slug}: геометрия ${name} отсутствует в OSM-кэше; для загрузки используйте --online`);
    const url = new URL('https://nominatim.openstreetmap.org/search');
    url.search = new URLSearchParams({
      q: `${name}, ${region.geocoderRegion}, Россия`,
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
    writeCache(region, cache);
    fetched++;
    console.log(`${region.slug} / ${name}: OSM relation ${item.osm_id}`);
    await sleep(2100);
  }
  if (!fetched) console.log(`${region.slug}: все геометрии взяты из кэша`);
}

function makeFeature(name, region, cache) {
  const geometry = cache[name]?.geojson;
  if (!geometry) throw new Error(`Нет геометрии района ${name}`);
  const feature = {
    type: 'Feature',
    id: `${region.slug}:${name}`,
    properties: { name, region: region.slug },
    geometry,
  };
  feature.properties.center = featureCenter(feature);
  return feature;
}

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      online: { type: 'boolean' },
      offline: { type: 'boolean' },
      region: { type: 'string', multiple: true },
    },
  });
  if (values.online && values.offline) throw new Error('Выберите только один режим: --online или --offline');
  const manifest = readRegionManifest();
  const requested = values.region?.length ? values.region.map((slug) => getRegion(slug, manifest)) : enabledRegions(manifest);
  const regions = requested.filter((region) => region.enabled);

  for (const region of regions) {
    const cache = readCache(region);
    await loadMissing(region, cache, values.online ?? false);
    const features = region.districts.map((name) => makeFeature(name, region, cache));
    const unique = new Set(features.map((feature) => `${region.slug}:${feature.properties.name}`));
    if (features.length !== region.districts.length || unique.size !== features.length) {
      throw new Error(`${region.slug}: районы содержат дубли или неполный список`);
    }
    const collection = { type: 'FeatureCollection', attribution: '© OpenStreetMap contributors', features };
    const paths = regionPaths(region);
    writeJsonAtomic(paths.districts, collection);
    updateRegionMeta(region, { districts: features.length, districtsUpdatedAt: new Date().toISOString() });
    console.log(`Записано: ${path.relative(ROOT, paths.districts)} — ${features.length} районов`);
  }
}

await main();
