#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib/sales-source.mjs';

const API_ROOT = 'https://catalog.api.2gis.com';
const REFERENCES_PATH = path.join(ROOT, 'public', 'data', 'regions', 'facility-references.json');
const REPORT_JSON = path.join(ROOT, 'reports', 'facility-matching.json');
const REPORT_MD = path.join(ROOT, 'reports', 'facility-matching.md');

export async function main() {
  const apiKey = process.env.DGIS_API_KEY;
  if (!apiKey) throw new Error('Для диагностики Places API задайте DGIS_API_KEY');

  const references = JSON.parse(fs.readFileSync(REFERENCES_PATH, 'utf8'));
  const region = references.regions?.find((item) => item.slug === 'spb');
  const district = region?.districts?.[0];
  const query = district?.rubrics?.pharmacy?.name;
  if (!district?.districtId || !query) throw new Error('В справочнике нет района СПб для диагностики Places API');

  const parameters = new URLSearchParams({
    q: query,
    district_id: district.districtId,
    page: '1',
    page_size: '1',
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
    throw new Error(`2GIS diagnostic /3.0/items: code=${code}, ${message}; q=${query}, district_id=${district.districtId}`);
  }

  const total = Number(payload.result?.total ?? payload.result?.items?.length ?? 0);
  const generatedAt = new Date().toISOString();
  const diagnostic = {
    status: 'passed',
    endpoint: '/3.0/items',
    parameters: { q: query, district_id: district.districtId, page: '1', page_size: '1' },
    total,
  };
  fs.mkdirSync(path.dirname(REPORT_JSON), { recursive: true });
  fs.writeFileSync(REPORT_JSON, `${JSON.stringify({
    version: 1,
    status: 'deferred',
    generatedAt,
    reason: 'Выполнена только диагностика Places API; объекты и связи продаж не изменялись.',
    diagnostic,
  }, null, 2)}\n`);
  fs.writeFileSync(REPORT_MD, `# Сопоставление Excel и 2GIS\n\nВыполнен один диагностический запрос Places API. Объекты и связи продаж не изменялись.\n\n- Статус: успешно.\n- Район: ${district.name}.\n- Запрос: ${query}.\n- Всего объектов по ответу 2GIS: ${total}.\n`);
  console.log(`Диагностика Places API успешна: ${district.name}, ${query}, total=${total}. objects.json не изменён.`);
}
