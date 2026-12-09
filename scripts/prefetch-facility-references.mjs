#!/usr/bin/env node
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createClient,
  resolveDistrictReference,
  resolveRubric,
} from './import-facilities.mjs';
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
          regionResult.errors.push({ district: districtName, message });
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
