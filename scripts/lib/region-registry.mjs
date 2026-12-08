import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const REGION_MANIFEST_PATH = path.join(ROOT, 'public', 'data', 'regions', 'manifest.json');

const normalize = (value) => String(value ?? '').trim().toLowerCase().replaceAll('ё', 'е');
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function validateRegionManifest(manifest) {
  if (!manifest || manifest.schemaVersion !== 1 || !Array.isArray(manifest.regions) || !manifest.regions.length) {
    throw new Error('Реестр регионов должен содержать schemaVersion 1 и непустой список regions');
  }
  const slugs = new Set();
  const subjects = new Set();
  for (const region of manifest.regions) {
    if (!/^[a-z][a-z0-9-]*$/.test(region.slug ?? '') || slugs.has(region.slug)) {
      throw new Error(`Некорректный или повторяющийся slug региона: ${region.slug}`);
    }
    slugs.add(region.slug);
    if (!region.name || !region.shortName || !region.geocoderRegion || typeof region.enabled !== 'boolean') {
      throw new Error(`Регион ${region.slug}: обязательны name, shortName, geocoderRegion и enabled`);
    }
    if (!Array.isArray(region.center) || region.center.length !== 2 || !region.center.every(Number.isFinite)
      || !Number.isFinite(region.zoom)) {
      throw new Error(`Регион ${region.slug}: некорректные центр или zoom карты`);
    }
    if (!Array.isArray(region.salesSubjects) || !region.salesSubjects.length) {
      throw new Error(`Регион ${region.slug}: не заданы salesSubjects`);
    }
    for (const subject of region.salesSubjects) {
      const key = normalize(subject);
      if (!key || subjects.has(key)) throw new Error(`Субъект Excel назначен нескольким регионам: ${subject}`);
      subjects.add(key);
    }
    if (!Array.isArray(region.districts) || !region.districts.length) {
      throw new Error(`Регион ${region.slug}: не задан список районов`);
    }
    const districtKeys = region.districts.map(normalize);
    if (new Set(districtKeys).size !== districtKeys.length || districtKeys.some((name) => !name)) {
      throw new Error(`Регион ${region.slug}: районы пусты или повторяются`);
    }
    for (const file of ['districts', 'objects', 'meta']) {
      if (!region.files?.[file] || region.files[file].includes('..') || path.isAbsolute(region.files[file])) {
        throw new Error(`Регион ${region.slug}: некорректный путь files.${file}`);
      }
    }
  }
  return manifest;
}

export function readRegionManifest(filePath = REGION_MANIFEST_PATH) {
  return validateRegionManifest(JSON.parse(fs.readFileSync(filePath, 'utf8')));
}

export function enabledRegions(manifest = readRegionManifest()) {
  return manifest.regions.filter((region) => region.enabled);
}

export function getRegion(slug, manifest = readRegionManifest()) {
  const region = manifest.regions.find((candidate) => candidate.slug === slug);
  if (!region) throw new Error(`Регион не найден в реестре: ${slug}`);
  return region;
}

export function regionForSubject(subject, manifest = readRegionManifest()) {
  const key = normalize(subject);
  if (!key) return null;
  for (const region of enabledRegions(manifest)) {
    if (region.salesSubjects.some((candidate) => normalize(candidate) === key)) return region;
  }
  return null;
}

export function districtFromAddress(address, region) {
  const districts = [...region.districts].sort((a, b) => b.length - a.length);
  for (const district of districts) {
    const base = district.replace(/\s+район$/iu, '');
    const pattern = new RegExp(`(^|[^А-ЯЁа-яё-])${escapeRegExp(base)}\\s+(?:р-н|район)(?![А-ЯЁа-яё-])`, 'iu');
    if (pattern.test(address)) return district;
  }
  return null;
}

export function regionPaths(region, root = ROOT) {
  const directory = path.join(root, 'public', 'data', 'regions', region.slug);
  return {
    directory,
    districts: path.join(directory, region.files.districts),
    objects: path.join(directory, region.files.objects),
    meta: path.join(directory, region.files.meta),
  };
}

export function readRegionDistricts(region, root = ROOT) {
  return JSON.parse(fs.readFileSync(regionPaths(region, root).districts, 'utf8'));
}

export function readRegionFacilities(region, root = ROOT) {
  const filePath = regionPaths(region, root).objects;
  if (!fs.existsSync(filePath)) return [];
  const value = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(value)) throw new Error(`${filePath} должен содержать массив объектов`);
  return value;
}

export function readAllRegionData(regions = enabledRegions(), root = ROOT) {
  return regions.map((region) => ({
    region,
    districts: readRegionDistricts(region, root),
    facilities: readRegionFacilities(region, root),
  }));
}

export function combinedDistricts(datasets) {
  return {
    type: 'FeatureCollection',
    features: datasets.flatMap((dataset) => dataset.districts.features),
  };
}

export function facilityCounts(facilities) {
  return {
    total: facilities.length,
    pharmacy: facilities.filter((facility) => facility.type === 'pharmacy').length,
    clinic: facilities.filter((facility) => facility.type === 'clinic').length,
  };
}

export function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temporary, filePath);
}

export function updateRegionMeta(region, patch, root = ROOT) {
  const filePath = regionPaths(region, root).meta;
  const current = fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : {};
  const next = { ...current, ...patch, slug: region.slug };
  writeJsonAtomic(filePath, next);
  return next;
}
