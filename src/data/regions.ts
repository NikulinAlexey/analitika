import type { DistrictsData, Facility } from '../types';
import type { SaleRecord } from '../types/sales';
import regionsFile from './regions.json';

export interface RegionDataPaths {
  raw: string;
  districts: string;
  objects: string;
  sales: string;
}

export interface RegionMapConfig {
  enabled: boolean;
  center: [number, number];
  zoom: number;
  minZoom: number;
}

export interface RegionDefinition {
  code: string;
  name: string;
  shortName: string;
  subtitle?: string;
  subjects: string[];
  mapSubjects: string[];
  areaCodes: string[];
  areaNames: Record<string, string>;
  areaSubjects?: Record<string, string[]>;
  data?: Partial<RegionDataPaths>;
  map: RegionMapConfig;
}

export interface ResolvedRegion extends Omit<RegionDefinition, 'subtitle' | 'data'> {
  subtitle: string;
  data: RegionDataPaths;
}

interface RegionsFile {
  defaultRegion: string;
  defaults: {
    subtitle: string;
    data: RegionDataPaths;
  };
  regions: RegionDefinition[];
}

const config = regionsFile as unknown as RegionsFile;
export const regions = config.regions;
export const defaultRegionCode = config.defaultRegion;
export const REGION_STORAGE_KEY = 'analitika.region';

export function resolveRegion(code: string = defaultRegionCode): ResolvedRegion {
  const region = config.regions.find((item) => item.code === code) ?? config.regions.find((item) => item.code === defaultRegionCode);
  if (!region) throw new Error('В конфигурации нет региона по умолчанию');
  return {
    ...region,
    subtitle: region.subtitle ?? config.defaults.subtitle,
    data: { ...config.defaults.data, ...region.data },
  };
}

export function getInitialRegionCode(): string {
  try {
    const saved = localStorage.getItem(REGION_STORAGE_KEY);
    if (saved && config.regions.some((region) => region.code === saved)) return saved;
  } catch {
    // При отключённом хранилище приложение работает с регионом по умолчанию.
  }
  return defaultRegionCode;
}

export function rememberRegion(code: string): void {
  try {
    localStorage.setItem(REGION_STORAGE_KEY, code);
  } catch {
    // Выбор региона продолжает работать в текущей сессии.
  }
}

export function normalizeSubject(value: string | null | undefined): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/^г\s*[.]?\s*/u, '')
    .replace(/\s+/g, ' ');
}

function inSubjects(record: SaleRecord, subjects: string[]): boolean {
  if (!subjects.length) return true;
  const subject = normalizeSubject(record.sub);
  return subjects.some((item) => normalizeSubject(item) === subject);
}

export function filterSalesForRegion(records: SaleRecord[], region: ResolvedRegion): SaleRecord[] {
  return records.filter((record) => inSubjects(record, region.subjects));
}

export function filterSalesForMap(records: SaleRecord[], region: ResolvedRegion): SaleRecord[] {
  return records.filter((record) => inSubjects(record, region.mapSubjects));
}

export function filterFacilitiesForRegion(facilities: Facility[], region: ResolvedRegion): Facility[] {
  if (!region.map.enabled) return [];
  if (!region.areaCodes.length) return facilities;
  const allowed = new Set(region.areaCodes);
  return facilities.filter((facility) => allowed.has(facility.region));
}

export function filterDistrictsForRegion(districts: DistrictsData, region: ResolvedRegion): DistrictsData {
  if (!region.areaCodes.length) return districts;
  const allowed = new Set(region.areaCodes);
  return {
    ...districts,
    features: districts.features.filter((feature) => allowed.has(feature.properties.region)),
  };
}

export function areaName(region: ResolvedRegion, areaCode: string): string {
  return region.areaNames[areaCode] ?? areaCode;
}
