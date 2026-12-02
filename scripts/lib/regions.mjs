import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const REGIONS_CONFIG_PATH = path.join(ROOT, 'src', 'data', 'regions.json');

export const regionsConfig = JSON.parse(fs.readFileSync(REGIONS_CONFIG_PATH, 'utf8'));
const codes = new Set();
for (const region of regionsConfig.regions) {
  if (!region.code || codes.has(region.code)) throw new Error(`Некорректный или повторный код региона: ${region.code}`);
  codes.add(region.code);
}
if (!codes.has(regionsConfig.defaultRegion)) throw new Error('defaultRegion отсутствует в списке регионов');

export function resolveRegion(code = regionsConfig.defaultRegion) {
  const region = regionsConfig.regions.find((item) => item.code === code);
  if (!region) {
    throw new Error(`Неизвестный регион «${code}». Доступно: ${[...codes].join(', ')}`);
  }
  return {
    ...region,
    subtitle: region.subtitle ?? regionsConfig.defaults.subtitle,
    data: { ...regionsConfig.defaults.data, ...region.data },
  };
}

export function regionFromArgs(defaultCode = regionsConfig.defaultRegion, argv = process.argv.slice(2)) {
  const inline = argv.find((argument) => argument.startsWith('--region='));
  const index = argv.indexOf('--region');
  const code = inline?.slice('--region='.length) ?? (index >= 0 ? argv[index + 1] : defaultCode);
  if (!code || code.startsWith('--')) throw new Error('Укажите код региона: --region=spb-lo');
  return resolveRegion(code);
}

export function categoriesFromArgs(argv = process.argv.slice(2)) {
  const inline = argv.find((argument) => argument.startsWith('--types='));
  const types = inline ? inline.slice('--types='.length).split(',').filter(Boolean) : Object.keys(regionsConfig.categories);
  const unknown = types.filter((type) => !regionsConfig.categories[type]);
  if (!types.length || unknown.length) {
    throw new Error(`Неизвестные категории: ${unknown.join(', ') || 'пустой список'}`);
  }
  return [...new Set(types)];
}

export function dataPath(region, key) {
  const value = region.data[key];
  if (!value) throw new Error(`Для региона ${region.code} не задан data.${key}`);
  return key === 'raw' ? path.resolve(ROOT, value) : path.resolve(ROOT, 'public', value);
}

export function reportPaths(region) {
  return {
    jsonPath: path.resolve(ROOT, region.import?.reports?.json ?? 'reports/facility-matching.json'),
    markdownPath: path.resolve(ROOT, region.import?.reports?.markdown ?? 'reports/facility-matching.md'),
  };
}

export function assertImportEnabled(region) {
  if (!region.import?.enabled) {
    throw new Error(
      `Импорт для «${region.name}» отключён: регион использует общий справочник. `
      + 'Для отдельного импорта задайте собственные data paths и import.enabled=true.',
    );
  }
}

export function assertConvertPath(region) {
  if (region.code === regionsConfig.defaultRegion) return;
  const output = dataPath(region, 'sales');
  const shared = regionsConfig.regions.filter((item) => item.code !== region.code).some((item) => (
    path.resolve(ROOT, 'public', item.data?.sales ?? regionsConfig.defaults.data.sales) === output
  ));
  if (shared) {
    throw new Error(
      `Регион ${region.code} использует общий файл продаж. `
      + 'Задайте собственный data.sales перед выборочной конвертацией, иначе будут удалены продажи других регионов.',
    );
  }
}

export function normalizeSubject(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/^г\s*[.]?\s*/u, '')
    .replace(/\s+/g, ' ');
}

export function recordInRegion(record, region) {
  if (!region.subjects.length) return true;
  const subject = normalizeSubject(record.sub);
  return region.subjects.some((item) => normalizeSubject(item) === subject);
}

export function filterDistrictsForRegion(districts, region) {
  if (!region.areaCodes.length) return districts;
  const allowed = new Set(region.areaCodes);
  return { ...districts, features: districts.features.filter((feature) => allowed.has(feature.properties.region)) };
}

export function districtQuery(feature, region) {
  const { name, region: areaCode } = feature.properties;
  const area = region.areaNames?.[areaCode];
  if (!area) throw new Error(`Для территории ${areaCode} не задано areaNames в регионе ${region.code}`);
  const template = region.import?.districtQueries?.[areaCode] ?? '{district}, {area}';
  return template.replaceAll('{district}', name).replaceAll('{area}', area);
}

export function subjectsByArea(region) {
  return region.areaSubjects ?? {};
}
