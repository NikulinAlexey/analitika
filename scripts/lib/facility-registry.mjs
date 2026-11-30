import crypto from 'node:crypto';
import fs from 'node:fs';
import { norm, OBJECTS_PATH } from './sales-source.mjs';

export function normalizeAddress(value) {
  return norm(value)
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/\bпроспект\b|\bпр-кт\b/gu, 'пр')
    .replace(/\bулица\b/gu, 'ул')
    .replace(/\bбульвар\b/gu, 'б')
    .replace(/\bпереулок\b/gu, 'пер')
    .replace(/\bнабережная\b/gu, 'наб')
    .replace(/\bкорпус\b/gu, 'к')
    .replace(/\bстроение\b/gu, 'стр')
    .replace(/\bлитера\b/gu, 'лит')
    .replace(/[^a-zа-я0-9]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function normalizeLegalName(value) {
  return norm(value)
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/\b(?:ооо|ао|пао|зао|ип)\b/gu, '')
    .replace(/[^a-zа-я0-9]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function facilityMatchKey(record) {
  const address = normalizeAddress(record.address);
  if (!address) return null;
  const identity = norm(record.inn)
    ? `inn:${norm(record.inn)}`
    : `name:${normalizeLegalName(record.pt ?? record.legalName ?? record.name)}`;
  return crypto.createHash('sha256').update(`${address}|${identity}`).digest('hex').slice(0, 24);
}

export function facilityId(record) {
  if (record.matchKey) return `ph-${record.matchKey}`;
  const key = facilityMatchKey(record);
  return key ? `ph-${key}` : null;
}

export function readFacilities(path = OBJECTS_PATH) {
  if (!fs.existsSync(path)) return [];
  const value = JSON.parse(fs.readFileSync(path, 'utf8'));
  if (!Array.isArray(value)) throw new Error(`${path} должен содержать массив объектов`);
  return value;
}

export function buildFacilityIndex(facilities) {
  const byId = new Map();
  const byMatchKey = new Map();
  for (const facility of facilities) {
    if (facility.id) byId.set(facility.id, facility);
    if (!facility.matchKey) continue;
    const list = byMatchKey.get(facility.matchKey) ?? [];
    list.push(facility);
    byMatchKey.set(facility.matchKey, list);
  }
  return { byId, byMatchKey };
}

export function linkSale(record, index) {
  const key = facilityMatchKey(record);
  if (!key) return null;
  const matches = index.byMatchKey.get(key) ?? [];
  return matches.length === 1 ? matches[0] : null;
}

export function canonicalDistrict(value, districts, region) {
  const source = norm(value).toLowerCase().replaceAll('ё', 'е');
  const simplified = source
    .replace(/^р\s*н\s+/u, '')
    .replace(/\s+(?:район|р-н)$/u, '')
    .trim();
  const match = districts.find((district) => {
    const properties = district.properties ?? district;
    if (region && properties.region !== region) return false;
    const name = norm(properties.name).toLowerCase().replaceAll('ё', 'е').replace(/\s+район$/u, '');
    return name === simplified;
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
