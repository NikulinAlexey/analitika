#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ROOT } from './lib/sales-source.mjs';
import {
  facilityIdFromSource,
  normalizeDistrictName,
  readFacilities,
} from './lib/facility-registry.mjs';
import { districtAtLonLat, pointInGeometry } from './lib/district-geo.mjs';
import {
  enabledRegions,
  facilityCounts,
  getRegion,
  readRegionDistricts,
  readRegionManifest,
  regionPaths,
  updateRegionMeta,
  writeJsonAtomic,
} from './lib/region-registry.mjs';

const API_ROOT = 'https://catalog.api.2gis.com';
const CACHE_DIR = path.join(ROOT, '.cache', '2gis');
const PAGE_SIZE = 10;
const MAX_PAGE = 5;
const MAX_RESULTS = PAGE_SIZE * MAX_PAGE;
const MAX_SPLIT_DEPTH = 12;
const DEFAULT_MAX_REQUESTS = 50;
const CATEGORY_QUERIES = { pharmacy: 'аптеки', clinic: 'поликлиники' };
const FIELDS = [
  'items.point',
  'items.full_address_name',
  'items.address_name',
  'items.address',
  'items.building_name',
  'items.adm_div',
  'items.rubrics',
  'items.name_ex',
].join(',');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createClient(apiKey, options = {}) {
  const cacheDir = options.cacheDir ?? CACHE_DIR;
  const fetchImpl = options.fetchImpl ?? fetch;
  const online = options.online ?? false;
  const maxRequests = options.maxRequests ?? DEFAULT_MAX_REQUESTS;
  if (!Number.isInteger(maxRequests) || maxRequests < 1) throw new Error('maxRequests должен быть положительным целым числом');
  const stats = { cacheHits: 0, apiRequests: 0 };
  fs.mkdirSync(cacheDir, { recursive: true });
  const request = async (endpoint, parameters) => {
    const url = new URL(`${API_ROOT}${endpoint}`);
    url.search = new URLSearchParams({ ...parameters, key: apiKey, locale: 'ru_RU' });
    const cacheKey = crypto.createHash('sha256').update(`${endpoint}?${new URLSearchParams(parameters)}`).digest('hex');
    const cachePath = path.join(cacheDir, `${cacheKey}.json`);
    if (fs.existsSync(cachePath)) {
      stats.cacheHits++;
      return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    }
    if (!online) {
      throw new Error(`2GIS ${endpoint}: ответа нет в кэше. Сеть отключена; для загрузки используйте --online --max-requests=${maxRequests}`);
    }
    if (stats.apiRequests >= maxRequests) {
      throw new Error(`2GIS: достигнут бюджет ${maxRequests} API-запросов. Новых запросов не выполнено; повторите импорт после сохранения кэша`);
    }
    stats.apiRequests++;
    const response = await fetchImpl(url, { headers: { Accept: 'application/json' } });
    const requestDetails = JSON.stringify(parameters);
    if (!response.ok) throw new Error(`2GIS ${endpoint}: HTTP ${response.status}; параметры: ${requestDetails}`);
    const payload = await response.json();
    const notFound = payload.meta?.error?.message === 'Results not found';
    if (!notFound && payload.meta?.code && payload.meta.code !== 200) {
      throw new Error(`2GIS ${endpoint}: ${payload.meta.error?.message ?? `API code ${payload.meta.code}`}; параметры: ${requestDetails}`);
    }
    const normalized = notFound
      ? { ...payload, result: { ...(payload.result ?? {}), items: [], total: 0 } }
      : payload;
    fs.writeFileSync(cachePath, JSON.stringify(normalized));
    await sleep(options.delayMs ?? 150);
    return normalized;
  };
  request.getStats = () => ({ ...stats, maxRequests });
  return request;
}

function districtQuery(feature, region) {
  const { name } = feature.properties;
  return name.endsWith(' район')
    ? `${name}, ${region.geocoderRegion}`
    : `${name} район, ${region.geocoderRegion}`;
}

function normalizeGeocoderDistrictName(value) {
  return normalizeDistrictName(value)
    .replace(/\s+округ$/u, '')
    .replace(/\s+муниципальный$/u, '');
}

function usableRegionId(value) {
  if (value === null || value === undefined || String(value) === '0') return null;
  return String(value);
}

export function districtCandidates(payload, feature, region = {}) {
  const target = normalizeGeocoderDistrictName(feature.properties.name);
  const result = new Map();
  for (const item of payload.result?.items ?? []) {
    const pointInside = !Number.isFinite(item.point?.lon) || !Number.isFinite(item.point?.lat)
      || pointInGeometry([item.point.lon, item.point.lat], feature.geometry);
    if (!pointInside) continue;
    const regionDivision = (item.adm_div ?? []).find((division) => division.type === 'region');
    const regionId = usableRegionId(region.catalogRegionId)
      ?? usableRegionId(item.region_id)
      ?? usableRegionId(regionDivision?.id);
    const entries = [
      { id: item.id, name: item.name, type: item.type, regionId, direct: true },
      ...(item.adm_div ?? []).map((division) => ({
        id: division.id,
        name: division.name ?? division.caption,
        type: division.type,
        regionId: usableRegionId(region.catalogRegionId) ?? usableRegionId(division.region_id) ?? regionId,
        direct: false,
      })),
    ];
    for (const entry of entries) {
      if (!entry.id || normalizeGeocoderDistrictName(entry.name) !== target) continue;
      const districtType = !entry.type
        || String(entry.type).includes('district')
        || (entry.direct && entry.type === 'adm_div');
      if (!districtType) continue;
      if (!entry.regionId) continue;
      result.set(String(entry.id), {
        districtId: String(entry.id),
        regionId: String(entry.regionId),
        name: entry.name,
      });
    }
  }
  return [...result.values()];
}

export async function resolveDistrictReference(feature, request, region) {
  const payload = await request('/3.0/items/geocode', {
    q: districtQuery(feature, region),
    page_size: '10',
    fields: 'items.point,items.adm_div,items.region_id',
  });
  const candidates = districtCandidates(payload, feature, region);
  if (candidates.length !== 1) {
    const detail = candidates.length
      ? `найдены ${candidates.map((item) => `${item.name} [${item.districtId}]`).join(', ')}`
      : 'подходящий district_id не найден';
    throw new Error(`2GIS: неоднозначный район «${feature.properties.name}»: ${detail}`);
  }
  return candidates[0];
}

export async function resolveRubric(type, regionId, request) {
  const query = CATEGORY_QUERIES[type];
  const availableItems = [];
  for (let page = 1; page <= MAX_PAGE; page++) {
    const payload = await request('/2.0/catalog/rubric/search', {
      q: query,
      region_id: regionId,
      page: String(page),
      page_size: String(PAGE_SIZE),
    });
    const items = payload.result?.items ?? [];
    availableItems.push(...items);
    if (items.length < PAGE_SIZE) break;
    if (page === MAX_PAGE) throw new Error(`2GIS: слишком много рубрик «${query}» для region_id=${regionId}`);
  }
  const matched = availableItems.filter((item) => {
    if (!item.id) return false;
    const name = normalizeDistrictName(item.name);
    return name === query || (type === 'clinic' && name.endsWith(` ${query}`));
  });
  const unique = [...new Map(matched.map((item) => [String(item.id), item])).values()];
  if (!unique.length) {
    const available = availableItems.map((item) => `${item.name} [${item.id}]`).join(', ');
    throw new Error(`2GIS: рубрика «${query}» для region_id=${regionId} не определена. Ответ API: ${available || 'пусто'}`);
  }
  return { id: unique.map((item) => String(item.id)).join(','), name: query };
}

function facilityFromItem(item, type, districts) {
  if (!item.id || item.is_deleted || !Number.isFinite(item.point?.lon) || !Number.isFinite(item.point?.lat)) return null;
  const district = districtAtLonLat(item.point.lon, item.point.lat, districts);
  if (!district) return { outside: true };
  const feature = districts.features.find((candidate) => candidate.properties.name === district);
  const sourceId = String(item.id);
  const legalName = item.name_ex?.legal_name?.trim();
  return {
    id: facilityIdFromSource(type, sourceId),
    type,
    region: feature.properties.region,
    name: item.name_ex?.short_name ?? item.name_ex?.primary ?? item.name,
    ...(legalName ? { legalName } : {}),
    address: item.full_address_name ?? item.address_name ?? item.building_name ?? '',
    district,
    lon: item.point.lon,
    lat: item.point.lat,
    source: '2gis',
    sourceId,
    coordinateStatus: 'address',
    matchKeys: [],
  };
}

function geometryBounds(geometry) {
  const points = [];
  const visit = (coordinates) => {
    if (!Array.isArray(coordinates)) return;
    if (typeof coordinates[0] === 'number' && typeof coordinates[1] === 'number') {
      points.push(coordinates);
      return;
    }
    coordinates.forEach(visit);
  };
  visit(geometry.coordinates);
  if (!points.length) throw new Error('Не удалось определить границы района');
  return {
    minLon: Math.min(...points.map((point) => point[0])),
    minLat: Math.min(...points.map((point) => point[1])),
    maxLon: Math.max(...points.map((point) => point[0])),
    maxLat: Math.max(...points.map((point) => point[1])),
  };
}

function splitBounds(bounds) {
  const midLon = (bounds.minLon + bounds.maxLon) / 2;
  const midLat = (bounds.minLat + bounds.maxLat) / 2;
  return [
    { minLon: bounds.minLon, minLat: bounds.minLat, maxLon: midLon, maxLat: midLat },
    { minLon: midLon, minLat: bounds.minLat, maxLon: bounds.maxLon, maxLat: midLat },
    { minLon: bounds.minLon, minLat: midLat, maxLon: midLon, maxLat: bounds.maxLat },
    { minLon: midLon, minLat: midLat, maxLon: bounds.maxLon, maxLat: bounds.maxLat },
  ];
}

function boundsPolygon(bounds) {
  const point = (lon, lat) => `${lon.toFixed(7)} ${lat.toFixed(7)}`;
  return `POLYGON((${point(bounds.minLon, bounds.minLat)}, ${point(bounds.maxLon, bounds.minLat)}, ${point(bounds.maxLon, bounds.maxLat)}, ${point(bounds.minLon, bounds.maxLat)}, ${point(bounds.minLon, bounds.minLat)}))`;
}

export async function fetchDistrictCategory(feature, reference, rubric, type, request, options = {}) {
  const log = options.log ?? (() => {});
  const districts = options.districts;
  if (!districts) throw new Error('Для проверки координат передайте districts');
  const bounds = options.bounds ?? geometryBounds(feature.geometry);
  const depth = options.depth ?? 0;
  const facilities = new Map();
  const rawItemIds = new Set();
  let page = 1;
  let fetched = 0;
  let total = Infinity;
  let outside = 0;

  const splitArea = async () => {
    if (depth >= MAX_SPLIT_DEPTH) {
      throw new Error(`2GIS: более ${MAX_RESULTS} объектов в минимальной области, ${feature.properties.name}, ${rubric.name}`);
    }
    log(`  ${feature.properties.name} / ${rubric.name}: объектов ${total}, деление области ${depth}`);
    const combined = { facilities: new Map(), outside: 0, total: 0 };
    for (const childBounds of splitBounds(bounds)) {
      const imported = await fetchDistrictCategory(feature, reference, rubric, type, request, {
        ...options,
        bounds: childBounds,
        depth: depth + 1,
      });
      combined.outside += imported.outside;
      combined.total += imported.total;
      for (const facility of imported.facilities) combined.facilities.set(facility.sourceId, facility);
    }
    return { facilities: [...combined.facilities.values()], outside: combined.outside, total: combined.total };
  };

  while (fetched < total) {
    const parameters = {
      rubric_id: rubric.id,
      type: 'branch',
      page: String(page),
      page_size: String(PAGE_SIZE),
      fields: FIELDS,
    };
    if (options.bounds) {
      parameters.region_id = reference.regionId;
      parameters.polygon = boundsPolygon(bounds);
    } else {
      parameters.district_id = reference.districtId;
    }
    const payload = await request('/3.0/items', parameters);
    const items = payload.result?.items ?? [];
    total = Number(payload.result?.total ?? items.length);
    if (total > MAX_RESULTS) return splitArea();
    if (!items.length && fetched < total) {
      throw new Error(`2GIS: пустая страница ${page} при total=${total}, ${feature.properties.name}, ${rubric.name}`);
    }
    let newRawItems = 0;
    for (const item of items) {
      if (item.id && !rawItemIds.has(String(item.id))) {
        rawItemIds.add(String(item.id));
        newRawItems++;
      }
      const facility = facilityFromItem(item, type, districts);
      if (!facility) continue;
      if (facility.outside || facility.district !== feature.properties.name) {
        outside++;
        continue;
      }
      facilities.set(facility.sourceId, facility);
    }
    fetched += items.length;
    log(`  ${feature.properties.name} / ${rubric.name}: область ${depth}, страница ${page}, получено ${items.length}, объектов ${facilities.size}/${total}`);
    if (fetched < total && (items.length < PAGE_SIZE || newRawItems === 0)) {
      throw new Error(`2GIS: неполная или повторяющаяся пагинация, ${feature.properties.name}, ${rubric.name}, страница ${page}`);
    }
    if (items.length < PAGE_SIZE || fetched >= total) break;
    page++;
    if (page > MAX_PAGE) throw new Error(`2GIS: превышен лимит страниц для ${feature.properties.name}, ${rubric.name}: страница ${page}, total=${total}, получено ${fetched}`);
  }
  return { facilities: [...facilities.values()], outside, total };
}

export async function importFacilityRegistry(request, districts, options = {}) {
  if (!options.region) throw new Error('Для импорта передайте регион из реестра');
  const log = options.log ?? console.log;
  const facilities = new Map();
  const rubricCache = new Map();
  const coverage = [];
  let outside = 0;

  for (const feature of districts.features) {
    const reference = await resolveDistrictReference(feature, request, options.region);
    coverage.push({
      district: feature.properties.name,
      region: feature.properties.region,
      districtId: reference.districtId,
      regionId: reference.regionId,
    });
    for (const type of options.type ? [options.type] : ['pharmacy', 'clinic']) {
      const rubricKey = `${reference.regionId}|${type}`;
      if (!rubricCache.has(rubricKey)) {
        rubricCache.set(rubricKey, await resolveRubric(type, reference.regionId, request));
      }
      const rubric = rubricCache.get(rubricKey);
      const imported = await fetchDistrictCategory(feature, reference, rubric, type, request, { log, districts });
      outside += imported.outside;
      for (const facility of imported.facilities) {
        const previous = facilities.get(facility.sourceId);
        if (previous && previous.type !== facility.type) {
          throw new Error(`2GIS sourceId ${facility.sourceId} одновременно относится к аптекам и поликлиникам`);
        }
        facilities.set(facility.sourceId, facility);
      }
    }
  }
  const result = sortFacilities([...facilities.values()]);
  if (!result.length && !options.allowEmpty) throw new Error('2GIS вернул пустой справочник; objects.json не перезаписан');
  validateImportedFacilities(result, districts);
  return { facilities: result, coverage, outside };
}

function sortFacilities(facilities) {
  return facilities.sort((a, b) => (
    a.district.localeCompare(b.district, 'ru')
    || a.type.localeCompare(b.type, 'ru')
    || a.name.localeCompare(b.name, 'ru')
    || a.sourceId.localeCompare(b.sourceId)
  ));
}

export function mergeImportedFacilities(existing, imported, selectedDistricts, type) {
  const selectedNames = new Set(selectedDistricts.features.map((feature) => feature.properties.name));
  const preserved = existing.filter((facility) => (
    !selectedNames.has(facility.district) || (type && facility.type !== type)
  ));
  return sortFacilities([...preserved, ...imported]);
}

export function validateImportedFacilities(facilities, districts) {
  const ids = new Set();
  const sourceIds = new Set();
  const knownDistricts = new Set(districts.features.map((feature) => feature.properties.name));
  for (const facility of facilities) {
    if (!facility.id || ids.has(facility.id)) throw new Error(`Дубль ID объекта: ${facility.id}`);
    if (!facility.sourceId || sourceIds.has(facility.sourceId)) throw new Error(`Дубль sourceId: ${facility.sourceId}`);
    if (!facility.name || !knownDistricts.has(facility.district)) throw new Error(`Некорректный объект: ${facility.sourceId}`);
    if (!Number.isFinite(facility.lon) || !Number.isFinite(facility.lat)) throw new Error(`Нет координат: ${facility.sourceId}`);
    if (districtAtLonLat(facility.lon, facility.lat, districts) !== facility.district) {
      throw new Error(`Точка вне своего района: ${facility.sourceId}`);
    }
    ids.add(facility.id);
    sourceIds.add(facility.sourceId);
  }
}

function requestStats(request) {
  return request.getStats?.() ?? { cacheHits: 0, apiRequests: 0, maxRequests: 0 };
}

export async function importSelectedRegions(request, regions, options = {}) {
  const root = options.root ?? ROOT;
  const requestedDistricts = new Set((options.districts ?? []).map(normalizeDistrictName));
  const foundDistricts = new Set();
  const selections = regions.map((region) => {
    const districts = readRegionDistricts(region, root);
    const selectedDistricts = {
      ...districts,
      features: districts.features.filter((feature) => {
        const matches = !requestedDistricts.size || requestedDistricts.has(normalizeDistrictName(feature.properties.name));
        if (matches) foundDistricts.add(normalizeDistrictName(feature.properties.name));
        return matches;
      }),
    };
    return { region, districts, selectedDistricts };
  });
  for (const district of requestedDistricts) {
    if (!foundDistricts.has(district)) throw new Error(`Район из --district не найден в выбранных регионах: ${district}`);
  }

  const partial = Boolean(requestedDistricts.size || options.type);
  if (partial) {
    for (const { region, selectedDistricts } of selections) {
      if (!selectedDistricts.features.length) continue;
      const existing = readFacilities(regionPaths(region, root).objects);
      if (!existing.length || existing.some((facility) => !facility.id || !facility.sourceId)) {
        throw new Error(`${region.slug}: для точечного импорта нужен полный objects.json нового формата`);
      }
    }
  }

  const succeeded = [];
  const failed = [];
  for (const { region, districts, selectedDistricts } of selections) {
    if (!selectedDistricts.features.length) continue;
    const before = requestStats(request);
    try {
      const imported = await importFacilityRegistry(request, selectedDistricts, {
        region,
        type: options.type,
        allowEmpty: partial,
        log: options.log ?? console.log,
      });
      let registry = imported.facilities;
      if (partial) {
        const existing = readFacilities(regionPaths(region, root).objects);
        registry = mergeImportedFacilities(existing, imported.facilities, selectedDistricts, options.type);
      }
      validateImportedFacilities(registry, districts);
      const paths = regionPaths(region, root);
      writeJsonAtomic(paths.objects, registry);
      const after = requestStats(request);
      updateRegionMeta(region, {
        status: 'ready',
        updatedAt: new Date().toISOString(),
        districts: districts.features.length,
        facilities: facilityCounts(registry),
        lastImport: {
          online: options.online ?? false,
          cacheHits: after.cacheHits - before.cacheHits,
          apiRequests: after.apiRequests - before.apiRequests,
          maxRequests: after.maxRequests,
        },
      }, root);
      succeeded.push({ region, facilities: registry.length });
      console.log(`${region.slug}: записано ${registry.length} объектов; вне районов ${imported.outside}`);
    } catch (error) {
      failed.push({ region, error });
      (options.logError ?? console.error)(`${region.slug}: импорт не завершён; прежний objects.json сохранён. ${error.message}`);
    }
  }
  return { succeeded, failed };
}

export async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      online: { type: 'boolean' },
      offline: { type: 'boolean' },
      'max-requests': { type: 'string' },
      region: { type: 'string', multiple: true },
      district: { type: 'string', multiple: true },
      type: { type: 'string' },
    },
  });
  if (values.online && values.offline) throw new Error('Выберите только один режим: --online или --offline');
  const online = values.online ?? false;
  const maxRequests = Number(values['max-requests'] ?? DEFAULT_MAX_REQUESTS);
  if (!Number.isInteger(maxRequests) || maxRequests < 1) throw new Error('--max-requests должен быть положительным целым числом');
  if (values.type && !Object.hasOwn(CATEGORY_QUERIES, values.type)) throw new Error('--type должен быть pharmacy или clinic');
  const apiKey = process.env.DGIS_API_KEY;
  if (online && !apiKey) throw new Error('Для online-импорта задайте DGIS_API_KEY. Существующие справочники не изменены.');
  const manifest = readRegionManifest();
  const regions = values.region?.length
    ? values.region.map((slug) => getRegion(slug, manifest)).filter((region) => region.enabled)
    : enabledRegions(manifest);
  if (!regions.length) throw new Error('Нет включённых регионов для импорта');
  const request = createClient(apiKey ?? '', { online, maxRequests });

  console.log(`Импорт регионов ${regions.map((region) => region.slug).join(', ')}; режим: ${online ? 'online' : 'offline'}.`);
  try {
    const { failed } = await importSelectedRegions(request, regions, {
      online,
      type: values.type,
      districts: values.district,
    });
    if (failed.length) throw new Error(`Импорт не завершён в регионах: ${failed.map((item) => item.region.slug).join(', ')}`);
    console.log('Справочники обновлены. Теперь выполните npm run convert и npm run audit.');
  } finally {
    const stats = requestStats(request);
    console.log(`2GIS: кэш ${stats.cacheHits}; API-запросов ${stats.apiRequests}/${stats.maxRequests}.`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
