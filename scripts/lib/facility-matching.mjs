import fs from 'node:fs';
import path from 'node:path';
import {
  addressForMatch,
  buildFacilityIndex,
  canonicalDistrict,
  facilityMatchKey,
  normalizeLegalName,
} from './facility-registry.mjs';
import { norm, ROOT } from './sales-source.mjs';
import { enabledRegions, regionForSubject } from './region-registry.mjs';

export const MATCH_REPORT_DIR = path.join(ROOT, 'reports');
export const MATCH_REPORT_JSON = path.join(MATCH_REPORT_DIR, 'facility-matching.json');
export const MATCH_REPORT_MD = path.join(MATCH_REPORT_DIR, 'facility-matching.md');

function addParticipantRecord(participant, record, districts, regions) {
  participant.rows += 1;
  participant.packs += record.q ?? 0;
  participant.amount += record.s ?? 0;
  if (record.address) participant.addresses.add(record.address);
  if (record.pt) participant.legalNames.add(record.pt);
  if (record.n && record.n !== 'Others') participant.networks.add(record.n);
  const region = regionForSubject(record.sub, { regions })?.slug ?? null;
  if (region) participant.regions.add(region);
  const district = districts && record.dst
    ? canonicalDistrict(record.dst, districts.features ?? districts, region ?? undefined)
    : null;
  if (district) participant.districts.add(district);
}

export function buildSalesParticipants(records, districts = null, regions = enabledRegions()) {
  const byKey = new Map();
  const missingKey = [];
  for (const record of records) {
    const matchKey = facilityMatchKey(record);
    if (!matchKey) {
      missingKey.push(record);
      continue;
    }
    const participant = byKey.get(matchKey) ?? {
      matchKey,
      rows: 0,
      packs: 0,
      amount: 0,
      addresses: new Set(),
      legalNames: new Set(),
      networks: new Set(),
      regions: new Set(),
      districts: new Set(),
    };
    addParticipantRecord(participant, record, districts, regions);
    byKey.set(matchKey, participant);
  }
  return { participants: [...byKey.values()], missingKey };
}

function participantLabel(participant) {
  return [...participant.legalNames][0] ?? [...participant.networks][0] ?? '(без названия)';
}

function publicParticipant(participant) {
  return {
    matchKey: participant.matchKey,
    name: participantLabel(participant),
    address: [...participant.addresses][0] ?? '',
    district: [...participant.districts][0] ?? null,
    networks: [...participant.networks].sort((a, b) => a.localeCompare(b, 'ru')),
    rows: participant.rows,
    packs: participant.packs,
    amount: participant.amount,
  };
}

function regionNames(slug, regions) {
  const region = regions.find((candidate) => candidate.slug === slug);
  return region ? [region.name, region.geocoderRegion, ...region.salesSubjects] : [];
}

function candidateIndex(facilities, regions) {
  const byDistrict = new Map();
  const byRegion = new Map();
  const add = (map, key, facility) => {
    const list = map.get(key) ?? [];
    list.push(facility);
    map.set(key, list);
  };
  for (const facility of facilities) {
    if (facility.type !== 'pharmacy' || !facility.address) continue;
    const names = regionNames(facility.region, regions);
    const address = addressForMatch(facility.address, facility.district, names);
    if (!address) continue;
    add(byDistrict, `${facility.district}|${address}`, facility);
    add(byRegion, `${facility.region}|${addressForMatch(facility.address, '', names)}`, facility);
  }
  return { byDistrict, byRegion };
}

function uniqueFacilities(facilities) {
  return [...new Map(facilities.filter(Boolean).map((facility) => [facility.id, facility])).values()];
}

function addressCandidates(participant, index, regions) {
  const result = [];
  for (const address of participant.addresses) {
    if (participant.districts.size) {
      for (const district of participant.districts) {
        for (const region of participant.regions) {
          const names = regionNames(region, regions);
          result.push(...(index.byDistrict.get(`${district}|${addressForMatch(address, district, names)}`) ?? []));
        }
      }
    } else {
      for (const region of participant.regions) {
        const names = regionNames(region, regions);
        result.push(...(index.byRegion.get(`${region}|${addressForMatch(address, '', names)}`) ?? []));
      }
    }
  }
  return uniqueFacilities(result);
}

function nameCandidates(participant, candidates) {
  const excelNames = new Set([
    ...[...participant.legalNames].map(normalizeLegalName),
    ...[...participant.networks].map(normalizeLegalName),
  ].filter(Boolean));
  if (!excelNames.size) return [];
  return candidates.filter((facility) => {
    const facilityNames = [facility.name, facility.legalName].map(normalizeLegalName).filter(Boolean);
    return facilityNames.some((name) => excelNames.has(name));
  });
}

function attachMatchKey(facility, matchKey) {
  facility.matchKeys = [...new Set([...facility.matchKeys, matchKey])].sort();
}

function emptyParticipantResult(participant, status) {
  return { ...publicParticipant(participant), status, matchedBy: null, facility: null, candidates: [] };
}

export function matchFacilitiesToSales(records, facilities, options = {}) {
  const { manualLinks = [], districts = null, regions = enabledRegions() } = options;
  const districtFeatures = districts?.features ?? districts;
  const nextFacilities = facilities.map((facility) => {
    const { matchKey: _matchKey, ...rest } = facility;
    return { ...rest, matchKeys: [] };
  });
  const facilityIndex = buildFacilityIndex(nextFacilities);
  const manualByKey = new Map();
  const manualTargetByKey = new Map();

  for (const link of manualLinks) {
    const sourceId = String(link.sourceId);
    if (manualTargetByKey.has(link.matchKey) && manualTargetByKey.get(link.matchKey) !== sourceId) {
      throw new Error(`matchKey ${link.matchKey} связан с несколькими объектами 2GIS`);
    }
    manualTargetByKey.set(link.matchKey, sourceId);
    const facility = facilityIndex.bySourceId.get(sourceId);
    if (facility) {
      if (facility.type !== 'pharmacy') {
        throw new Error(`Ручная связь ${link.matchKey} указывает не на аптеку: ${link.sourceId}`);
      }
      attachMatchKey(facility, link.matchKey);
      manualByKey.set(link.matchKey, facility);
    }
  }

  const { participants, missingKey } = buildSalesParticipants(records, districtFeatures, regions);
  const index = candidateIndex(nextFacilities, regions);
  const results = [];
  for (const participant of participants) {
    const manualFacility = manualByKey.get(participant.matchKey);
    if (manualFacility) {
      results.push({
        ...publicParticipant(participant),
        status: 'manual',
        matchedBy: 'manual',
        facility: {
          id: manualFacility.id,
          sourceId: manualFacility.sourceId,
          name: manualFacility.name,
          address: manualFacility.address,
        },
        candidates: [],
      });
      continue;
    }
    if (manualTargetByKey.has(participant.matchKey)) {
      results.push({
        ...emptyParticipantResult(participant, 'manual_target_missing'),
        matchedBy: 'manual',
        missingSourceId: manualTargetByKey.get(participant.matchKey),
      });
      continue;
    }

    const candidates = addressCandidates(participant, index, regions);
    let facility = null;
    let matchedBy = null;
    if (candidates.length === 1) {
      [facility] = candidates;
      matchedBy = 'address';
    } else if (candidates.length > 1) {
      const named = nameCandidates(participant, candidates);
      if (named.length === 1) {
        [facility] = named;
        matchedBy = 'address_name';
      }
    }
    if (facility) {
      attachMatchKey(facility, participant.matchKey);
      results.push({
        ...publicParticipant(participant),
        status: 'auto',
        matchedBy,
        facility: { id: facility.id, sourceId: facility.sourceId, name: facility.name, address: facility.address },
        candidates: [],
      });
    } else {
      results.push({
        ...emptyParticipantResult(participant, candidates.length ? 'ambiguous' : 'unmatched'),
        candidates: candidates.map((candidate) => ({
          id: candidate.id,
          sourceId: candidate.sourceId,
          name: candidate.name,
          address: candidate.address,
        })),
      });
    }
  }

  const activeManualKeys = new Set(results.filter((item) => item.status === 'manual').map((item) => item.matchKey));
  const orphanedManualLinks = manualLinks
    .filter((link) => !activeManualKeys.has(link.matchKey))
    .map((link) => ({ ...link, targetExists: facilityIndex.bySourceId.has(String(link.sourceId)) }));
  const missingKeyResult = {
    rows: missingKey.length,
    packs: missingKey.reduce((sum, record) => sum + (record.q ?? 0), 0),
    amount: missingKey.reduce((sum, record) => sum + (record.s ?? 0), 0),
  };
  const recordsFor = (statuses) => results
    .filter((item) => statuses.includes(item.status))
    .reduce((sum, item) => sum + item.rows, 0);
  const summary = {
    facilities: nextFacilities.length,
    pharmacies: nextFacilities.filter((facility) => facility.type === 'pharmacy').length,
    clinics: nextFacilities.filter((facility) => facility.type === 'clinic').length,
    participants: results.length,
    auto: results.filter((item) => item.status === 'auto').length,
    manual: results.filter((item) => item.status === 'manual').length,
    ambiguous: results.filter((item) => item.status === 'ambiguous').length,
    unmatched: results.filter((item) => ['unmatched', 'manual_target_missing'].includes(item.status)).length,
    records: records.length,
    linkedRecords: recordsFor(['auto', 'manual']),
    ambiguousRecords: recordsFor(['ambiguous']),
    unmatchedRecords: recordsFor(['unmatched', 'manual_target_missing']) + missingKeyResult.rows,
  };
  results.sort((a, b) => a.status.localeCompare(b.status) || b.amount - a.amount || a.name.localeCompare(b.name, 'ru'));
  return {
    facilities: nextFacilities,
    report: {
      version: 1,
      summary,
      missingKey: missingKeyResult,
      orphanedManualLinks,
      participants: results,
    },
  };
}

const md = (value) => String(value ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ');
const money = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });

export function facilityMatchReportMarkdown(report) {
  const statusLabels = {
    auto: 'Автоматически',
    manual: 'Вручную',
    ambiguous: 'Спорное совпадение',
    unmatched: 'Не найдено',
    manual_target_missing: 'Ручной объект отсутствует',
  };
  const lines = [
    '# Сопоставление Excel и 2GIS',
    '',
    'Отчёт описывает только привязку продаж. Все строки Excel сохраняются в общей аналитике независимо от результата.',
    '',
    '## Сводка',
    '',
    `- Объекты 2GIS: ${report.summary.facilities} (аптеки: ${report.summary.pharmacies}, поликлиники: ${report.summary.clinics}).`,
    `- Участники Excel: ${report.summary.participants}; автоматически: ${report.summary.auto}; вручную: ${report.summary.manual}.`,
    `- Спорные: ${report.summary.ambiguous}; не найдены: ${report.summary.unmatched}.`,
    `- Строки Excel: ${report.summary.records}; связаны: ${report.summary.linkedRecords}; спорные: ${report.summary.ambiguousRecords}; не связаны: ${report.summary.unmatchedRecords}.`,
    '',
    '## Требуют внимания',
    '',
    '| Статус | matchKey | Участник | Адрес | Район | Строк | Сумма | Кандидаты 2GIS |',
    '| --- | --- | --- | --- | --- | ---: | ---: | --- |',
  ];
  const attention = report.participants.filter((item) => !['auto', 'manual'].includes(item.status));
  if (!attention.length) lines.push('| — | — | — | — | — | 0 | 0 | Нет нерешённых участников |');
  for (const item of attention) {
    const candidates = item.missingSourceId
      ? `Отсутствует sourceId ${item.missingSourceId}`
      : item.candidates.map((candidate) => `${candidate.name} [${candidate.sourceId}]`).join('; ') || '—';
    lines.push(`| ${statusLabels[item.status] ?? item.status} | \`${item.matchKey}\` | ${md(item.name)} | ${md(item.address)} | ${md(item.district)} | ${item.rows} | ${money.format(item.amount)} | ${md(candidates)} |`);
  }
  lines.push('', '## Ручные связи без текущих строк Excel', '');
  if (!report.orphanedManualLinks.length) {
    lines.push('Нет.');
  } else {
    for (const link of report.orphanedManualLinks) {
      lines.push(`- \`${link.matchKey}\` → \`${link.sourceId}\`; объект в справочнике: ${link.targetExists ? 'да' : 'нет'}.`);
    }
  }
  lines.push('', 'После добавления ручной связи выполните `npm run convert`. Не выбирайте объект, если совпадение не подтверждено.', '');
  return lines.join('\n');
}

export function writeFacilityMatchReport(report, options = {}) {
  const jsonPath = options.jsonPath ?? MATCH_REPORT_JSON;
  const markdownPath = options.markdownPath ?? MATCH_REPORT_MD;
  fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
  fs.mkdirSync(path.dirname(markdownPath), { recursive: true });
  fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(markdownPath, facilityMatchReportMarkdown(report));
  return { jsonPath, markdownPath };
}
