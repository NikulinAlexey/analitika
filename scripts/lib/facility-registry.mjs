import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { norm, ROOT } from './sales-source.mjs';

export const MANUAL_LINKS_PATH = path.join(ROOT, 'src', 'data', 'facility-links.manual.json');

export function normalizeAddress(value) {
  return norm(value)
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/(?<![a-zа-я0-9])(?:проспект|пр-кт)(?![a-zа-я0-9])/gu, 'пр')
    .replace(/(?<![a-zа-я0-9])улица(?![a-zа-я0-9])/gu, 'ул')
    .replace(/(?<![a-zа-я0-9])бульвар(?![a-zа-я0-9])/gu, 'б')
    .replace(/(?<![a-zа-я0-9])переулок(?![a-zа-я0-9])/gu, 'пер')
    .replace(/(?<![a-zа-я0-9])набережная(?![a-zа-я0-9])/gu, 'наб')
    .replace(/(?<![a-zа-я0-9])корпус(?![a-zа-я0-9])/gu, 'к')
    .replace(/(?<![a-zа-я0-9])строение(?![a-zа-я0-9])/gu, 'стр')
    .replace(/(?<![a-zа-я0-9])литера(?![a-zа-я0-9])/gu, 'лит')
    .replace(/(?<![a-zа-я0-9])дом(?![a-zа-я0-9])/gu, 'д')
    .replace(/[^a-zа-я0-9]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function normalizeLegalName(value) {
  return norm(value)
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/(?<![a-zа-я0-9])(?:ооо|ао|пао|зао|ип)(?![a-zа-я0-9])/gu, '')
    .replace(/[^a-zа-я0-9]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function normalizeDistrictName(value) {
  return norm(value)
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/^р\s*н\s+/u, '')
    .replace(/\s+(?:район|р-н)$/u, '')
    .trim();
}

export function addressForMatch(value, district, regionNames = []) {
  let address = normalizeAddress(value)
    .replace(/(?<![a-zа-я0-9])д (?=\d)/gu, '')
    .replace(/^(?:россия |рф )/u, '')
    .replace(/^г /u, '')
    .replace(/^(?:санкт петербург|ленинградская область)(?: г)? /u, '')
    .replace(/^(?:санкт петербург|ленинградская область)(?: г)? /u, '');
  for (const regionName of regionNames) {
    const normalizedRegion = normalizeAddress(regionName);
    if (normalizedRegion && address.startsWith(`${normalizedRegion} `)) {
      address = address.slice(normalizedRegion.length + 1);
    }
  }
  const normalizedDistrict = normalizeDistrictName(district);
  if (normalizedDistrict) {
    address = address
      .replace(new RegExp(`^${normalizedDistrict}(?: район)? `, 'u'), '')
      .replace(new RegExp(`^г ${normalizedDistrict} `, 'u'), '');
  }
  return address.trim();
}

export function facilityMatchKey(record) {
  const address = normalizeAddress(record.address);
  if (!address) return null;
  const inn = norm(record.inn).replace(/\D/gu, '');
  const legalName = normalizeLegalName(record.pt ?? record.legalName ?? record.name);
  if (!inn && !legalName) return null;
  const identity = inn ? `inn:${inn}` : `name:${legalName}`;
  return crypto.createHash('sha256').update(`${address}|${identity}`).digest('hex').slice(0, 24);
}

export function facilityIdFromSource(type, sourceId) {
  const prefix = type === 'clinic' ? 'cl' : 'ph';
  const hash = crypto.createHash('sha256').update(String(sourceId)).digest('hex').slice(0, 24);
  return `${prefix}-${hash}`;
}

export function readFacilities(filePath) {
  if (!filePath) throw new Error('Укажите путь к региональному objects.json');
  if (!fs.existsSync(filePath)) return [];
  const value = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(value)) throw new Error(`${filePath} должен содержать массив объектов`);
  return value;
}

export function readManualLinks(filePath = MANUAL_LINKS_PATH) {
  if (!fs.existsSync(filePath)) return [];
  const value = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(value)) throw new Error(`${filePath} должен содержать массив ручных связей`);
  const byKey = new Map();
  return value.map((item, index) => {
    const matchKey = norm(item.matchKey);
    const sourceId = norm(item.sourceId);
    if (!matchKey || !sourceId) {
      throw new Error(`Ручная связь №${index + 1}: обязательны matchKey и sourceId`);
    }
    if (byKey.has(matchKey) && byKey.get(matchKey) !== sourceId) {
      throw new Error(`matchKey ${matchKey} вручную связан с двумя разными sourceId`);
    }
    byKey.set(matchKey, sourceId);
    return { matchKey, sourceId, comment: norm(item.comment) || undefined };
  });
}

export function facilityMatchKeys(facility) {
  return [...new Set([...(facility.matchKeys ?? []), ...(facility.matchKey ? [facility.matchKey] : [])])];
}

export function buildFacilityIndex(facilities) {
  const byId = new Map();
  const bySourceId = new Map();
  const byMatchKey = new Map();
  for (const facility of facilities) {
    if (facility.id) byId.set(facility.id, facility);
    if (facility.sourceId) bySourceId.set(String(facility.sourceId), facility);
    for (const matchKey of facilityMatchKeys(facility)) {
      const list = byMatchKey.get(matchKey) ?? [];
      list.push(facility);
      byMatchKey.set(matchKey, list);
    }
  }
  return { byId, bySourceId, byMatchKey };
}

export function linkSale(record, index) {
  const key = facilityMatchKey(record);
  if (!key) return null;
  const matches = index.byMatchKey.get(key) ?? [];
  return matches.length === 1 ? matches[0] : null;
}

export function canonicalDistrict(value, districts, region) {
  const simplified = normalizeDistrictName(value);
  const match = districts.find((district) => {
    const properties = district.properties ?? district;
    if (region && properties.region !== region) return false;
    return normalizeDistrictName(properties.name) === simplified;
  });
  return match ? (match.properties?.name ?? match.name) : null;
}

export function districtFrom2Gis(item, districts, region) {
  const divisions = item.adm_div ?? [];
  for (const division of divisions) {
    if (!['district', 'district_area', 'district_area_center'].includes(division.type)) continue;
    const district = canonicalDistrict(division.name ?? division.caption, districts, region);
    if (district) return district;
  }
  for (const division of divisions) {
    const district = canonicalDistrict(division.name ?? division.caption, districts, region);
    if (district) return district;
  }
  return null;
}
