#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib/sales-source.mjs';

const API_ROOT = 'https://catalog.api.2gis.com';
const REFERENCES_PATH = path.join(ROOT, 'public', 'data', 'regions', 'facility-references.json');
const REPORT_JSON = path.join(ROOT, 'reports', 'facility-matching.json');
const REPORT_MD = path.join(ROOT, 'reports', 'facility-matching.md');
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

export async function main() {
  const apiKey = process.env.DGIS_API_KEY;
  if (!apiKey) throw new Error('Для диагностики Places API задайте DGIS_API_KEY');

  const references = JSON.parse(fs.readFileSync(REFERENCES_PATH, 'utf8'));
  const region = references.regions?.find((item) => item.slug === 'spb');
  const district = region?.districts?.[0];
  const rubric = district?.rubrics?.pharmacy;
  if (!district?.districtId || !rubric?.id) throw new Error('В справочнике нет района СПб для диагностики Places API');

  const diagnosticParameters = {
    rubric_id: rubric.id,
    district_id: district.districtId,
    type: 'branch',
    page: '1',
    page_size: '1',
    fields: FIELDS,
  };
  const parameters = new URLSearchParams({
    ...diagnosticParameters,
    key: apiKey,
    locale: 'ru_RU',
  });
  const response = await fetch(`${API_ROOT}/3.0/items?${parameters}`, {
    headers: { Accept: 'application/json' },
  });
  const payload = await response.json();
  const code = payload.meta?.code ?? response.status;
  if (!response.ok || code !== 200) {
    const message = payload.meta?.error?.message ?? `HTTP ${response.status}`;
    throw new Error(`2GIS diagnostic /3.0/items: code=${code}, ${message}; rubric_id=${rubric.id}, district_id=${district.districtId}, без region_id`);
  }

  const total = Number(payload.result?.total ?? payload.result?.items?.length ?? 0);
  const generatedAt = new Date().toISOString();
  const diagnostic = {
    status: 'passed',
    endpoint: '/3.0/items',
    parameters: diagnosticParameters,
    total,
  };
  fs.mkdirSync(path.dirname(REPORT_JSON), { recursive: true });
  fs.writeFileSync(REPORT_JSON, `${JSON.stringify({
    version: 1,
    status: 'deferred',
    generatedAt,
    reason: 'Выполнена только диагностика Places API без region_id; объекты и связи продаж не изменялись.',
    diagnostic,
  }, null, 2)}\n`);
  fs.writeFileSync(REPORT_MD, `# Сопоставление Excel и 2GIS\n\nВыполнен один диагностический запрос Places API без region_id. Объекты и связи продаж не изменялись.\n\n- Статус: успешно.\n- Район: ${district.name}.\n- Рубрика: ${rubric.name} (${rubric.id}).\n- Всего объектов по ответу 2GIS: ${total}.\n`);
  console.log(`Диагностика Places API без region_id успешна: ${district.name}, ${rubric.name}, total=${total}. objects.json не изменён.`);
}
