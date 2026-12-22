import type { RegionDefinition, RegionManifest } from '../types';
import type { SaleRecord } from '../types/sales';

export const ALL_REGIONS = 'all';

const normalize = (value: string | null) => (value ?? '').trim().toLowerCase().replaceAll('ё', 'е');

export async function loadRegionManifest(): Promise<RegionManifest> {
  const response = await fetch('data/regions/manifest.json');
  if (!response.ok) throw new Error(`Реестр регионов: HTTP ${response.status}`);
  const manifest = await response.json() as RegionManifest;
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.regions)) {
    throw new Error('Некорректный реестр регионов');
  }
  return manifest;
}

export function enabledRegions(manifest: RegionManifest | null): RegionDefinition[] {
  return manifest?.regions.filter((region) => region.enabled) ?? [];
}

export function filterSalesByRegion(records: SaleRecord[], region: RegionDefinition | null): SaleRecord[] {
  if (!region) return [];
  const subjects = new Set(region.salesSubjects.map(normalize));
  return records.filter((record) => subjects.has(normalize(record.sub)));
}

export function regionFileUrl(region: RegionDefinition, file: keyof RegionDefinition['files']): string {
  return `data/regions/${region.slug}/${region.files[file]}`;
}
