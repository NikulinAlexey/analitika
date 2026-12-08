import type { Facility, FacilityAnalytics, FacilityProductSales } from '../types';
import type { Period, SaleRecord } from '../types/sales';

type FacilityInput = Partial<Facility> & Pick<Facility, 'name' | 'type' | 'district' | 'lon' | 'lat'>;

export function normalizeFacilities(value: unknown, regionSlug: string): Facility[] {
  if (!Array.isArray(value)) throw new Error('Справочник objects.json должен содержать массив');
  return value.map((input: FacilityInput, index) => {
    if (!input.name || !['pharmacy', 'clinic'].includes(input.type) || !input.district) {
      throw new Error(`Некорректный объект objects.json с индексом ${index}`);
    }
    if (input.region && input.region !== regionSlug) {
      throw new Error(`Объект ${input.name} относится к ${input.region}, ожидался ${regionSlug}`);
    }
    for (const coordinate of [input.lon, input.lat]) {
      if (!Number.isFinite(coordinate)) throw new Error(`Некорректные координаты объекта ${input.name}`);
    }
    return {
      id: input.id ?? `legacy-${index}-${input.lon}-${input.lat}`,
      type: input.type,
      region: regionSlug,
      name: input.name,
      legalName: input.legalName,
      address: input.address?.trim() || (input.source === '2gis'
        ? 'Адрес не указан в 2GIS'
        : 'Адрес будет добавлен после импорта 2GIS'),
      district: input.district,
      lon: input.lon,
      lat: input.lat,
      source: input.source ?? 'manual',
      sourceId: input.sourceId,
      coordinateStatus: input.coordinateStatus ?? 'legacy',
      matchKeys: input.matchKeys ? [...new Set(input.matchKeys)] : undefined,
      matchKey: input.matchKey,
    };
  });
}

export function groupFacilitiesByDistrict(facilities: Facility[]): Map<string, Facility[]> {
  const result = new Map<string, Facility[]>();
  for (const facility of facilities) {
    const list = result.get(facility.district) ?? [];
    list.push(facility);
    result.set(facility.district, list);
  }
  for (const list of result.values()) {
    list.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name, 'ru') || a.address.localeCompare(b.address, 'ru'));
  }
  return result;
}

export function getFacilityAnalytics(
  records: SaleRecord[],
  objectId: string,
  period: Period,
): FacilityAnalytics {
  const linked = records.filter((record) => record.o === objectId);
  const selected = period === 'all' ? linked : linked.filter((record) => record.m === period);
  const products = new Map<string, { packs: number; amount: number }>();
  let packs = 0;
  let amount = 0;
  const months = new Set<string>();
  for (const record of selected) {
    packs += record.q;
    amount += record.s;
    months.add(record.m);
    const product = products.get(record.p) ?? { packs: 0, amount: 0 };
    product.packs += record.q;
    product.amount += record.s;
    products.set(record.p, product);
  }
  const productRows: FacilityProductSales[] = [...products.entries()]
    .map(([name, value]) => ({
      name,
      ...value,
      share: amount > 0 ? (value.amount / amount) * 100 : 0,
    }))
    .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name, 'ru'));
  return {
    hasLinkedSales: linked.length > 0,
    packs,
    amount,
    activeMonths: months.size,
    products: productRows,
  };
}
