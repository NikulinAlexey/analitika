import type { Period, SaleRecord } from '../types/sales';

const MONTH_NAMES = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];

export function periodLabel(period: Period): string {
  if (period === 'all') return 'Весь период';
  const [year, month] = period.split('-');
  return `${MONTH_NAMES[Number(month) - 1] ?? month} ${year}`;
}

export function listPeriods(records: SaleRecord[]): string[] {
  return [...new Set(records.map((record) => record.m))].sort();
}

export function periodShortLabel(period: Period): string {
  if (period === 'all') return 'Весь';
  const [year, month] = period.split('-');
  const full = MONTH_NAMES[Number(month) - 1] ?? month;
  return `${full.slice(0, 3)} ${year.slice(2)}`;
}
