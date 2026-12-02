#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { OBJECTS_PATH, ROOT, readSalesFiles, selectTakenRecords } from './lib/sales-source.mjs';
import {
  facilityIdFromSource,
  normalizeDistrictName,
  readManualLinks,
} from './lib/facility-registry.mjs';
import { districtAtLonLat, pointInGeometry } from './lib/district-geo.mjs';
import { matchFacilitiesToSales, writeFacilityMatchReport } from './lib/facility-matching.mjs';
import {
  assertImportEnabled,
  categoriesFromArgs,
  dataPath,
  districtQuery,
  filterDistrictsForRegion,
  recordInRegion,
  regionFromArgs,
  regionsConfig,
  reportPaths,
  subjectsByArea,
} from './lib/regions.mjs';

const API_ROOT = 'https://catalog.api.2gis.com';
const CACHE_DIR = path.join(ROOT, '.cache', '2gis');
const PAGE_SIZE = 10;
const MAX_PAGE = 5;
const MAX_SPLIT_DEPTH = 12;
const CATEGORY_QUERIES = Object.fromEntries(
  Object.entries(regionsConfig.categories).map(([type, category]) => [type, category.query]),
);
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
  fs.mkdirSync(cacheDir, { recursive: true });
  return async function request(endpoint, parameters) {
    const url = new URL(`${API_ROOT}${endpoint}`);
    url.search = new URLSearchParams({ ...parameters, key: apiKey, locale: 'ru_RU' });
    const cacheKey = crypto.createHash('sha256').update(`${endpoint}?${new URLSearchParams(parameters)}`).digest('hex');
    const cachePath = path.join(cacheDir, `${cacheKey}.json`);
    if (fs.existsSync(cachePath)) return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    const response = await fetchImpl(url, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`2GIS ${endpoint}: HTTP ${response.status}`);
    const payload = await response.json();
    const notFound = payload.meta?.error?.message === 'Results not found';
    if (!notFound && payload.meta?.code && payload.meta.code !== 200) {
      throw new Error(`2GIS ${endpoint}: ${payload.meta.error?.message ?? `API code ${payload.meta.code}`}`);
    }
    const normalized = notFound
      ? { ...payload, result: { ...(payload.result ?? {}), items: [], total: 0 } }
      : payload;
    fs.writeFileSync(cachePath, JSON.stringify(normalized));
    await sleep(options.delayMs ?? 150);
    return normalized;
  };
}

function districtCandidates(payload, feature) {
  const target = normalizeDistrictName(feature.properties.name);
  const result = new Map();
  for (const item of payload.result?.items ?? []) {
    const pointInside = !Number.isFinite(item.point?.lon) || !Number.isFinite(item.point?.lat)
      || pointInGeometry([item.point.lon, item.point.lat], feature.geometry);
    if (!pointInside) continue;
    const regionId = item.region_id ?? (item.adm_div ?? []).find((division) => division.type === 'region')?.id;
    const entries = [
      { id: item.id, name: item.name, type: item.type, regionId },
      ...(item.adm_div ?? []).map((division) => ({
        id: division.id,
        name: division.name ?? division.caption,
        type: division.type,
        regionId: division.region_id ?? regionId,
      })),
    ];
    for (const entry of entries) {
      if (!entry.id || normalizeDistrictName(entry.name) !== target) continue;
      if (entry.type && !String(entry.type).includes('district')) continue;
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

export async function resolveDistrictReference(feature, request, options = {}) {
  const payload = await request('/3.0/items/geocode', {
    q: options.query ?? `${feature.properties.name}, ${feature.properties.region}`,
    page_size: '10',
    fields: 'items.point,items.adm_div,items.region_id',
  });
  const candidates = districtCandidates(payload, feature);
  if (candidates.length !== 1) {
    const detail = candidates.length
      ? `найдены ${candidates.map((item) => `${item.name} [${item.districtId}]`).join(', ')}`
      : 'подходящий district_id не найден';
    throw new Error(`2GIS: неоднозначный район «${feature.properties.name}»: ${detail}`);
  }
  return candidates[0];
}

export async function resolveRubric(type, regionId, request, options = {}) {
  const query = options.query ?? CATEGORY_QUERIES[type];
  if (!query) throw new Error(`Неизвестная категория объектов: ${type}`);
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

  const splitArea = async (reason) => {
    if (depth >= MAX_SPLIT_DEPTH) {
      throw new Error(`2GIS: ${reason}; область не может быть разделена, ${feature.properties.name}, ${rubric.name}`);
    }
    log(`  ${feature.properties.name} / ${rubric.name}: ${reason}, деление области ${depth}`);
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

  const fetchPage = (page) => request('/3.0/items', {
    rubric_id: rubric.id,
    polygon: boundsPolygon(bounds),
    type: 'branch',
    page: String(page),
    page_size: String(PAGE_SIZE),
    fields: FIELDS,
  });
  const firstPayload = await fetchPage(1);
  const firstItems = firstPayload.result?.items ?? [];
  const total = Number(firstPayload.result?.total ?? firstItems.length);
  if (total > MAX_PAGE * PAGE_SIZE) return splitArea(`в области ${total} объектов`);

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const items = [];
  const sourceIds = new Set();
  for (let page = 1; page <= pageCount; page++) {
    const payload = page === 1 ? firstPayload : await fetchPage(page);
    const pageItems = payload.result?.items ?? [];
    const expectedSize = Math.min(PAGE_SIZE, total - (page - 1) * PAGE_SIZE);
    if (pageItems.length !== expectedSize) {
      return splitArea(`неполная страница ${page}: ${pageItems.length} из ${expectedSize}`);
    }
    for (const item of pageItems) {
      if (item.id && sourceIds.has(String(item.id))) {
        return splitArea(`повтор sourceId ${item.id} на странице ${page}`);
      }
      if (item.id) sourceIds.add(String(item.id));
      items.push(item);
    }
  }
  if (items.length !== total) return splitArea(`неполная выборка: ${items.length} из ${total}`);

  const facilities = new Map();
  let outside = 0;
  for (const item of items) {
    const facility = facilityFromItem(item, type, districts);
    if (!facility) continue;
    if (facility.outside) {
      outside++;
      continue;
    }
    facilities.set(facility.sourceId, facility);
  }
  log(`  ${feature.properties.name} / ${rubric.name}: область ${depth}, получено ${items.length}, объектов ${facilities.size}`);
  return { facilities: [...facilities.values()], outside, total };
}

export async function importFacilityRegistry(request, districts, options = {}) {
  const log = options.log ?? console.log;
  if (!districts.features.length) throw new Error('Пустой список районов');
  const types = options.types ?? ['pharmacy', 'clinic'];
  if (!types.length) throw new Error('Не выбраны категории импорта');
  const facilities = new Map();
  const coverage = [];
  const rubricReference = await resolveDistrictReference(districts.features[0], request, {
    query: options.referenceQuery,
  });
  const rubrics = {};
  for (const type of types) {
    rubrics[type] = await resolveRubric(type, rubricReference.regionId, request, {
      query: options.categoryQueries?.[type],
    });
  }
  let outside = 0;

  for (const [index, feature] of districts.features.entries()) {
    coverage.push({
      district: feature.properties.name,
      region: feature.properties.region,
      districtId: index === 0 ? rubricReference.districtId : null,
      regionId: rubricReference.regionId,
    });
    for (const type of types) {
      const imported = await fetchDistrictCategory(feature, rubricReference, rubrics[type], type, request, { log, districts });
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
  const result = [...facilities.values()].sort((a, b) => (
    a.district.localeCompare(b.district, 'ru')
    || a.type.localeCompare(b.type)
    || a.name.localeCompare(b.name, 'ru')
    || a.sourceId.localeCompare(b.sourceId)
  ));
  if (!result.length) throw new Error('2GIS вернул пустой справочник; objects.json не перезаписан');
  validateImportedFacilities(result, districts);
  return { facilities: result, coverage, outside };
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

function writeObjects(facilities, objectsPath = OBJECTS_PATH) {
  fs.mkdirSync(path.dirname(objectsPath), { recursive: true });
  const temporary = `${objectsPath}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(facilities, null, 2)}\n`);
  fs.renameSync(temporary, objectsPath);
}

export async function main() {
  const region = regionFromArgs('spb-lo');
  assertImportEnabled(region);
  const types = categoriesFromArgs();
  const apiKey = process.env.DGIS_API_KEY;
  if (!apiKey) {
    throw new Error('Для импорта задайте DGIS_API_KEY в окружении Node. Текущий objects.json не изменён.');
  }
  const objectsPath = dataPath(region, 'objects');
  const districtsPath = dataPath(region, 'districts');
  const allDistricts = JSON.parse(fs.readFileSync(districtsPath, 'utf8'));
  const districts = filterDistrictsForRegion(allDistricts, region);
  if (!districts.features.length) throw new Error(`В GeoJSON нет районов региона ${region.code}`);
  const { taken: allTaken } = selectTakenRecords(readSalesFiles(dataPath(region, 'raw')));
  const taken = allTaken.filter((record) => recordInRegion(record, region));
  const manualLinksPath = path.resolve(ROOT, region.import.manualLinks ?? 'src/data/facility-links.manual.json');
  const manualLinks = readManualLinks(manualLinksPath);
  const request = createClient(apiKey, { cacheDir: path.join(CACHE_DIR, region.code) });
  const reports = reportPaths(region);

  console.log(`Импорт 2GIS: ${region.name}; категории: ${types.map((type) => regionsConfig.categories[type].label).join(', ')}.`);
  const imported = await importFacilityRegistry(request, districts, {
    types,
    categoryQueries: CATEGORY_QUERIES,
    referenceQuery: region.import.referenceQuery ?? districtQuery(districts.features[0], region),
  });
  const matched = matchFacilitiesToSales(taken, imported.facilities, {
    manualLinks,
    districts,
    subjectsByRegion: subjectsByArea(region),
  });
  validateImportedFacilities(matched.facilities, districts);
  writeObjects(matched.facilities, objectsPath);
  const paths = writeFacilityMatchReport(matched.report, reports);

  console.log(`\nЗаписано: ${path.relative(ROOT, objectsPath)}`);
  console.log(`Аптек: ${matched.report.summary.pharmacies}; поликлиник: ${matched.report.summary.clinics}; вне районов: ${imported.outside}`);
  console.log(`Excel: автоматически ${matched.report.summary.auto}, вручную ${matched.report.summary.manual}, спорных ${matched.report.summary.ambiguous}, без совпадения ${matched.report.summary.unmatched}`);
  console.log(`Отчёты: ${path.relative(ROOT, paths.markdownPath)}, ${path.relative(ROOT, paths.jsonPath)}`);
  console.log(`Проверьте отчёт, затем выполните npm run convert -- --region=${region.code}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
