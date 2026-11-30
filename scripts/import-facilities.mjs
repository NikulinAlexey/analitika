#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DISTRICTS_PATH, OBJECTS_PATH, ROOT, readSalesFiles, selectTakenRecords } from './lib/sales-source.mjs';
import {
  canonicalDistrict,
  districtFrom2Gis,
  facilityId,
  facilityMatchKey,
  readFacilities,
} from './lib/facility-registry.mjs';
import { districtAtLonLat } from './lib/district-geo.mjs';

const API_ROOT = 'https://catalog.api.2gis.com';
const CACHE_DIR = path.join(ROOT, '.cache', '2gis');
const MANUAL_PATH = path.join(ROOT, 'src', 'data', 'facilities.manual.json');
const FIELDS = [
  'items.point',
  'items.full_address_name',
  'items.address_name',
  'items.address',
  'items.adm_div',
  'items.rubrics',
  'items.name_ex',
  'items.search_attributes',
].join(',');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createClient(apiKey) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  return async function request(endpoint, parameters) {
    const url = new URL(`${API_ROOT}${endpoint}`);
    url.search = new URLSearchParams({ ...parameters, key: apiKey, locale: 'ru_RU' });
    const cacheKey = crypto.createHash('sha256').update(`${endpoint}?${new URLSearchParams(parameters)}`).digest('hex');
    const cachePath = path.join(CACHE_DIR, `${cacheKey}.json`);
    if (fs.existsSync(cachePath)) return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    const response = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`2GIS ${endpoint}: HTTP ${response.status}`);
    const payload = await response.json();
    if (payload.meta?.code && payload.meta.code !== 200) {
      throw new Error(`2GIS ${endpoint}: ${payload.meta.error?.message ?? `API code ${payload.meta.code}`}`);
    }
    fs.writeFileSync(cachePath, JSON.stringify(payload));
    await sleep(150);
    return payload;
  };
}

function exactAddressItem(payload) {
  const items = (payload.result?.items ?? []).filter((item) => (
    Number.isFinite(item.point?.lon) && Number.isFinite(item.point?.lat)
    && item.point.lon >= 29 && item.point.lon <= 31.2
    && item.point.lat >= 59.4 && item.point.lat <= 60.5
  ));
  const exact = items.filter((item) => item.type === 'building'
    || item.address?.components?.some((component) => component.type === 'street_number'));
  return exact[0] ?? null;
}

function groupPharmacies(records) {
  const groups = new Map();
  for (const record of records) {
    const key = facilityMatchKey(record);
    if (!key) continue;
    const group = groups.get(key) ?? {
      key,
      address: record.address,
      legalName: record.pt,
      district: record.dst,
      networks: new Map(),
    };
    if (!group.district && record.dst) group.district = record.dst;
    if (record.n && record.n !== 'Others') {
      group.networks.set(record.n, (group.networks.get(record.n) ?? 0) + 1);
    }
    groups.set(key, group);
  }
  return [...groups.values()];
}

function mostCommonNetwork(networks) {
  return [...networks.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ru'))[0]?.[0] ?? null;
}

function resolveDistrict(sourceDistrict, item, districts, override) {
  const fromSource = canonicalDistrict(override?.district ?? sourceDistrict, districts, 'spb');
  const from2Gis = districtFrom2Gis(item, districts, 'spb');
  if (fromSource && from2Gis && fromSource !== from2Gis && !override?.district) {
    throw new Error(`Конфликт района: Excel=${fromSource}, 2GIS=${from2Gis}, ${item.full_address_name ?? item.address_name}`);
  }
  const district = fromSource ?? from2Gis;
  if (!district) throw new Error(`Не удалось определить район: ${item.full_address_name ?? item.address_name}`);
  return district;
}

function validatePosition(lon, lat, district, districts, override) {
  if (override.skipDistrictCheck === true) return;
  const geometricDistrict = districtAtLonLat(lon, lat, districts, 'spb');
  if (geometricDistrict !== district) {
    throw new Error(`Точка ${lon},${lat} находится в ${geometricDistrict ?? 'области вне районов'}, справочник указывает ${district}`);
  }
}

async function importPharmacies(records, request, districts, manualByKey) {
  const groups = groupPharmacies(records);
  const byAddress = new Map();
  for (const group of groups) {
    const list = byAddress.get(group.address) ?? [];
    list.push(group);
    byAddress.set(group.address, list);
  }
  const facilities = [];
  const unresolved = new Set();
  let completed = 0;
  for (const [address, addressGroups] of byAddress) {
    const payload = await request('/3.0/items/geocode', {
      q: address,
      fields: FIELDS,
      page_size: '10',
    });
    const item = exactAddressItem(payload);
    for (const group of addressGroups) {
      const override = manualByKey.get(group.key) ?? {};
      const lon = override.lon ?? item?.point.lon;
      const lat = override.lat ?? item?.point.lat;
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
        unresolved.add(`${group.legalName} — ${address} [matchKey: ${group.key}]`);
        continue;
      }
      const district = item
        ? resolveDistrict(group.district, item, districts, override)
        : canonicalDistrict(override.district ?? group.district, districts, 'spb');
      if (!district) {
        unresolved.add(`${group.legalName} — ${address} [matchKey: ${group.key}]: не указан канонический район`);
        continue;
      }
      validatePosition(lon, lat, district, districts, override);
      facilities.push({
        id: facilityId(group),
        matchKey: group.key,
        type: 'pharmacy',
        region: 'spb',
        name: override.name ?? mostCommonNetwork(group.networks) ?? group.legalName,
        legalName: group.legalName,
        address: group.address,
        district,
        lon,
        lat,
        source: override.lon != null ? 'manual' : '2gis',
        sourceId: item?.id,
        coordinateStatus: override.lon != null ? 'manual' : 'address',
      });
    }
    completed++;
    if (completed % 25 === 0) console.log(`  Геокодировано адресов: ${completed}/${byAddress.size}`);
  }
  return { facilities, unresolved: [...unresolved], addresses: byAddress.size };
}

async function importClinics(request, districts) {
  const facilities = new Map();
  let page = 1;
  let total = Infinity;
  while (facilities.size < total && page <= 100) {
    const payload = await request('/3.0/items', {
      q: 'поликлиника',
      city_id: '38',
      type: 'branch',
      page: String(page),
      page_size: '50',
      fields: FIELDS,
    });
    const items = payload.result?.items ?? [];
    total = payload.result?.total ?? items.length;
    for (const item of items) {
      if (!item.id || facilities.has(item.id) || item.is_deleted) continue;
      if (!Number.isFinite(item.point?.lon) || !Number.isFinite(item.point?.lat)) continue;
      const district = districtFrom2Gis(item, districts, 'spb');
      const address = item.full_address_name ?? item.address_name;
      if (!district || !address) continue;
      validatePosition(item.point.lon, item.point.lat, district, districts, {});
      const sourceId = String(item.id);
      facilities.set(item.id, {
        id: `cl-${crypto.createHash('sha256').update(sourceId).digest('hex').slice(0, 24)}`,
        type: 'clinic',
        region: 'spb',
        name: item.name_ex?.short_name ?? item.name_ex?.primary ?? item.name,
        address,
        district,
        lon: item.point.lon,
        lat: item.point.lat,
        source: '2gis',
        sourceId,
        coordinateStatus: 'address',
      });
    }
    console.log(`  Поликлиники: страница ${page}, получено ${items.length}, в справочнике ${facilities.size}/${total}`);
    if (items.length < 50) break;
    page++;
  }
  return [...facilities.values()];
}

function legacyLoFacilities() {
  return readFacilities().filter((facility) => facility.district.endsWith('район')).map((facility) => {
    const { x: _x, y: _y, sales: _sales, ...source } = facility;
    return {
      ...source,
      id: `lo-${crypto.createHash('sha256').update(`${facility.name}|${facility.district}|${facility.lon}|${facility.lat}`).digest('hex').slice(0, 24)}`,
      region: 'lo',
      address: facility.address ?? '',
      source: 'manual',
      coordinateStatus: 'legacy',
    };
  });
}

async function main() {
  const apiKey = process.env.DGIS_API_KEY;
  if (!apiKey) {
    throw new Error('Для импорта задайте DGIS_API_KEY в окружении Node. Текущий objects.json не изменён.');
  }
  const districts = JSON.parse(fs.readFileSync(DISTRICTS_PATH, 'utf8'));
  const manual = JSON.parse(fs.readFileSync(MANUAL_PATH, 'utf8'));
  const manualByKey = new Map(manual.filter((item) => item.matchKey).map((item) => [item.matchKey, item]));
  const parsed = readSalesFiles();
  const { taken } = selectTakenRecords(parsed);
  const spbRecords = taken.filter((record) => record.sub === 'Санкт-Петербург' && record.address);
  const request = createClient(apiKey);

  console.log(`Уникальных СПб-записей продаж для связи: ${spbRecords.length}`);
  const pharmacies = await importPharmacies(spbRecords, request, districts, manualByKey);
  if (pharmacies.unresolved.length) {
    console.error(`Не удалось точно геокодировать ${pharmacies.unresolved.length} адресов. Примеры:`);
    for (const address of pharmacies.unresolved.slice(0, 15)) console.error(`  ! ${address}`);
    throw new Error('objects.json не перезаписан: устраните адреса через официальный ответ 2GIS или manual overrides.');
  }
  const clinics = await importClinics(request, districts);
  const facilities = [...pharmacies.facilities, ...clinics, ...legacyLoFacilities()];
  const ids = new Set(facilities.map((facility) => facility.id));
  if (ids.size !== facilities.length) throw new Error('Дубли ID после импорта; objects.json не перезаписан');
  fs.writeFileSync(OBJECTS_PATH, `${JSON.stringify(facilities, null, 2)}\n`);
  console.log(`Записано: ${path.relative(ROOT, OBJECTS_PATH)}`);
  console.log(`Аптек СПб: ${pharmacies.facilities.length}; поликлиник СПб: ${clinics.length}; объектов ЛО: ${facilities.length - pharmacies.facilities.length - clinics.length}`);
  console.log('Теперь выполните npm run convert и npm run audit.');
}

await main();
