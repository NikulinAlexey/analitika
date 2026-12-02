import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import XLSX from 'xlsx';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const RAW_DIR = path.join(ROOT, 'src', 'rawData');
export const ENC_PATH = path.join(ROOT, 'public', 'data', 'sales.enc.json');
export const OBJECTS_PATH = path.join(ROOT, 'public', 'data', 'objects.json');
export const DISTRICTS_PATH = path.join(ROOT, 'public', 'data', 'districts.geojson');
export const PIN_PATH = path.join(ROOT, 'scripts', 'access.pin');

export const COL = {
  date: 'Дата',
  inn: 'ИНН участника',
  name: 'Наименование участника',
  subject: 'Субъект РФ',
  address: 'Адрес',
  cityDistrict: 'МД: Район города',
  channel: 'Канал продаж',
  product: 'БАД_Имя',
  network: 'Сеть',
  qty: 'Итог КОЛИЧЕСТВО, шт',
  sales: 'Итог СУММА ПРОДАЖ, руб.',
  city: 'Город',
  agent: 'Агент',
  pharmacyCode: 'Код аптеки',
};

export const norm = (value) => (value == null ? '' : String(value).trim());

export function toNumber(value) {
  if (value == null || value === '') return 0;
  const number = typeof value === 'number' ? value : parseFloat(String(value).replace(',', '.'));
  return Number.isFinite(number) ? number : 0;
}

const pad2 = (value) => String(value).padStart(2, '0');
const toYMD = (date) => `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
const serialToYMD = (value) => toYMD(new Date(Math.round((Math.floor(value) - 25569) * 86400000)));

export function toISODate(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return serialToYMD(value);
  const source = norm(value);
  if (/^\d+(\.\d+)?$/.test(source)) return serialToYMD(Number(source));
  let match = source.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  match = source.match(/^(\d{1,2})[.\/](\d{1,2})[.\/](\d{4})/);
  if (match) return `${match[3]}-${pad2(Number(match[2]))}-${pad2(Number(match[1]))}`;
  return null;
}

export function loDistrictFromAddress(address) {
  const match = address.match(/([А-ЯЁ][а-яё\-]+)\s+(?:р-н|район)/u);
  return match ? `${match[1]} район` : null;
}

export function parseFile(filePath, fileName) {
  const workbook = XLSX.readFile(filePath, { cellDates: false });
  const sheetName = workbook.SheetNames.find((name) => name.trim().toLowerCase() === 'data') ?? workbook.SheetNames[0];
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], {
    header: 1,
    raw: true,
    defval: null,
  });
  const headerIndex = rows.findIndex((row) => row?.some((cell) => norm(cell) === COL.date));
  if (headerIndex < 0) throw new Error(`В ${fileName} не найдена строка заголовков`);

  const headers = rows[headerIndex].map(norm);
  const index = {};
  headers.forEach((header, i) => {
    if (header && !(header in index)) index[header] = i;
  });
  const layout = index[COL.pharmacyCode] != null ? 'd6' : 'personal';
  const addressIndex = layout === 'd6' ? index[COL.pharmacyCode] + 1 : index[COL.address];
  const get = (row, name) => {
    const column = index[name];
    return column == null || column >= row.length ? null : row[column];
  };

  const records = [];
  let empty = 0;
  let noDate = 0;
  for (let i = headerIndex + 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.every((cell) => cell == null || cell === '')) {
      empty++;
      continue;
    }
    const date = toISODate(get(row, COL.date));
    if (!date) {
      noDate++;
      continue;
    }
    const subject = norm(get(row, COL.subject)).replace(/^г\s*[.]?\s*/u, '');
    const address = norm(addressIndex != null && addressIndex < row.length ? row[addressIndex] : null);
    let district = norm(get(row, COL.cityDistrict)).replace(/^р-\s*н\s+/u, '');
    if (!district && subject === 'Ленинградская область' && address) {
      district = loDistrictFromAddress(address) ?? '';
    }
    const city = norm(get(row, COL.city));
    records.push({
      d: date,
      m: date.slice(0, 7),
      a: norm(get(row, COL.agent)) || '(без агента)',
      sub: subject || null,
      ct: !city || city === '-' ? null : city,
      dst: district || null,
      ch: norm(get(row, COL.channel)) || null,
      p: norm(get(row, COL.product)),
      n: norm(get(row, COL.network)) || null,
      pt: norm(get(row, COL.name)),
      q: toNumber(get(row, COL.qty)),
      s: toNumber(get(row, COL.sales)),
      address,
      inn: norm(get(row, COL.inn)),
      pharmacyCode: norm(get(row, COL.pharmacyCode)),
    });
  }
  return {
    fileName,
    sheetName,
    layout,
    records,
    agents: new Set(records.map((record) => record.a)),
    empty,
    noDate,
  };
}

export function readSalesFiles(directory = RAW_DIR) {
  if (!fs.existsSync(directory)) throw new Error(`Нет папки ${directory}`);
  const files = fs.readdirSync(directory).filter((file) => file.toLowerCase().endsWith('.xlsx')).sort();
  if (!files.length) throw new Error(`В ${directory} нет .xlsx файлов`);
  return files.map((fileName) => parseFile(path.join(directory, fileName), fileName));
}

export function selectTakenRecords(parsed) {
  const personalAgents = new Set();
  for (const file of parsed) {
    if (file.agents.size === 1) for (const agent of file.agents) personalAgents.add(agent);
  }
  const taken = [];
  for (const file of parsed) {
    for (const record of file.records) {
      if (file.agents.size === 1 || !personalAgents.has(record.a)) taken.push(record);
    }
  }
  return { personalAgents, taken };
}

export function fileStats(records) {
  return records.reduce(
    (total, record) => ({ rows: total.rows + 1, q: total.q + record.q, s: total.s + record.s }),
    { rows: 0, q: 0, s: 0 },
  );
}

export function readPin() {
  let pin = process.env.ACCESS_PIN || '';
  if (!pin && fs.existsSync(PIN_PATH)) pin = fs.readFileSync(PIN_PATH, 'utf8').trim();
  if (!/^\d{4}$/.test(pin)) {
    throw new Error('Код доступа не задан: задайте ACCESS_PIN или scripts/access.pin (4 цифры)');
  }
  return pin;
}
