#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createClient,
  resolveDistrictReference,
  resolveRubric,
} from './import-facilities.mjs';
import {
  MATCH_REPORT_JSON,
  MATCH_REPORT_MD,
} from './lib/facility-matching.mjs';
import {
  enabledRegions,
  readRegionDistricts,
  readRegionManifest,
  ROOT,
  writeJsonAtomic,
} from './lib/region-registry.mjs';

const REPORT_PATH = path.join(ROOT, 'public', 'data', 'regions', 'facility-references.json');
const ALLOWED_ENDPOINTS = new Set([
  '/3.0/items/geocode',
  '/2.0/catalog/rubric/search',
]);
const TYPES = ['pharmacy', 'clinic'];

function statsOf(request) {
  return request.getStats?.() ?? { cacheHits: 0, apiRequests: 0, maxRequests: 0 };
}

function referencesOnly(request) {
  const guarded = async (endpoint, parameters) => {
    if (!ALLOWED_ENDPOINTS.has(endpoint)) {
      throw new Error(`Запрещённый для справочного импорта endpoint: ${endpoint}`);
    }
    return request(endpoint, parameters);
  };
  guarded.getStats = () => statsOf(request);
  return guarded;
}

async function cachedDistrictResponseItems(feature, region, request) {
  const { name } = feature.properties;
  const q = name.endsWith(' район')
    ? `${name}, ${region.geocoderRegion}`
    : `${name} район, ${region.geocoderRegion}`;
  try {
    // Тот же запрос, который только что завершился ошибкой разбора: ответ уже находится в кэше.
    const payload = await request('/3.0/items/geocode', {
      q,
      page_size: '10',
      fields: 'items.point,items.adm_div,items.region_id',
    });
    return (payload.result?.items ?? []).map((item) => ({
      id: item.id ?? null,
      name: item.name ?? null,
      type: item.type ?? null,
      regionId: item.region_id ?? null,
      point: item.point ?? null,
      admDiv: (item.adm_div ?? []).map((division) => ({
        id: division.id ?? null,
        name: division.name ?? division.caption ?? null,
        type: division.type ?? null,
        regionId: division.region_id ?? null,
      })),
    }));
  } catch {
    return null;
  }
}

export function writeDeferredFacilityMatchReport(report, options = {}) {
  const jsonPath = options.jsonPath ?? MATCH_REPORT_JSON;
  const markdownPath = options.markdownPath ?? MATCH_REPORT_MD;
  const districts = report.regions.reduce((sum, region) => sum + region.districts.length, 0);
  const deferred = {
    version: 1,
    status: 'deferred',
    generatedAt: report.generatedAt,
    reason: 'Сопоставление Excel и 2GIS будет выполнено после импорта объектов через Places API.',
    references: {
      status: report.status,
      districts,
      errors: report.errors.length,
    },
  };
  writeJsonAtomic(jsonPath, deferred);
  const markdown = [
    '# Сопоставление Excel и 2GIS',
    '',
    'Сопоставление отложено до импорта объектов через Places API.',
    'В этом запуске получались только идентификаторы районов и рубрик; новые связи продаж не создавались.',
    '',
    `- Статус справочников: ${report.status}.`,
    `- Районов с идентификаторами: ${districts}.`,
    `- Ошибок справочного импорта: ${report.errors.length}.`,
    '',
  ].join('\n');
  fs.mkdirSync(path.dirname(markdownPath), { recursive: true });
  fs.writeFileSync(markdownPath, markdown);
  return { jsonPath, markdownPath };
}

export async function prefetchFacilityReferences(request, regions, options = {}) {
  const reportPath = options.reportPath ?? REPORT_PATH;
  const log = options.log ?? console.log;
  const requestReferences = referencesOnly(request);
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    status: 'running',
    regions: [],
    errors: [],
    stats: statsOf(requestReferences),
  };
  const persist = () => {
    report.stats = statsOf(requestReferences);
    writeJsonAtomic(reportPath, report);
  };
  persist();

  try {
    for (const region of regions) {
      const regionResult = {
        slug: region.slug,
        name: region.name,
        districts: [],
        errors: [],
      };
      report.regions.push(regionResult);
      const rubricCache = new Map();
      const districts = readRegionDistricts(region, options.root ?? ROOT);

      for (const feature of districts.features) {
        const districtName = feature.properties.name;
        try {
          const reference = await resolveDistrictReference(feature, requestReferences, region);
          const rubrics = {};
          for (const type of TYPES) {
            const rubricKey = `${reference.regionId}|${type}`;
            if (!rubricCache.has(rubricKey)) {
              rubricCache.set(rubricKey, await resolveRubric(type, reference.regionId, requestReferences));
            }
            rubrics[type] = rubricCache.get(rubricKey);
          }
          regionResult.districts.push({
            name: districtName,
            districtId: reference.districtId,
            regionId: reference.regionId,
            rubrics,
          });
          log(`${region.slug}/${districtName}: districtId=${reference.districtId}, рубрики получены`);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const responseItems = message.includes('неоднозначный район')
            ? await cachedDistrictResponseItems(feature, region, requestReferences)
            : null;
          regionResult.errors.push({ district: districtName, message, responseItems });
          report.errors.push({ region: region.slug, district: districtName, message });
          log(`${region.slug}/${districtName}: ОШИБКА: ${message}`);
          if (message.includes('достигнут бюджет')) throw error;
        }
        persist();
      }
    }
    report.status = report.errors.length ? 'failed' : 'ready';
  } catch (error) {
    report.status = 'failed';
    const message = error instanceof Error ? error.message : String(error);
    if (!report.errors.some((item) => item.message === message)) {
      report.errors.push({ region: null, district: null, message });
    }
  }
  persist();
  return report;
}

export async function main() {
  const apiKey = process.env.DGIS_API_KEY;
  if (!apiKey) throw new Error('Для справочного импорта задайте DGIS_API_KEY');
  const maxRequests = Number(process.env.MAX_REQUESTS ?? 50);
  if (!Number.isInteger(maxRequests) || maxRequests < 1) {
    throw new Error('MAX_REQUESTS должен быть положительным целым числом');
  }
  const regions = enabledRegions(readRegionManifest());
  const request = createClient(apiKey, { online: true, maxRequests });
  console.log(`Справочный импорт: ${regions.map((region) => region.slug).join(', ')}; Places API запрещён.`);
  const report = await prefetchFacilityReferences(request, regions);
  writeDeferredFacilityMatchReport(report);
  const districts = report.regions.reduce((sum, region) => sum + region.districts.length, 0);
  console.log(`Районов с идентификаторами: ${districts}; ошибок: ${report.errors.length}.`);
  console.log(`2GIS: кэш ${report.stats.cacheHits}; API-запросов ${report.stats.apiRequests}/${report.stats.maxRequests}.`);
  if (report.status !== 'ready') {
    console.error('Справочный импорт завершён с ошибками; отчёт и кэш будут сохранены для продолжения');
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
