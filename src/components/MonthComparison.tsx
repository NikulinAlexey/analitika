import { useMemo, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, LabelList, XAxis, YAxis } from 'recharts';
import type { SaleRecord } from '../types/sales';
import { periodLabel } from '../data/periods';
import { networkLabel } from '../data/sales';
import { useIsMobile } from '../hooks/use-mobile';
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from './ui/chart';

const fmtInt = new Intl.NumberFormat('ru-RU');
const fmtAxis = new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumFractionDigits: 1 });
const fmtSigned = new Intl.NumberFormat('ru-RU', { signDisplay: 'exceptZero', maximumFractionDigits: 1 });
const fmtPercent = new Intl.NumberFormat('ru-RU', { style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 1 });

const DIMENSIONS = [
  { value: 'product', label: 'Продукты' },
  { value: 'network', label: 'Сети / организации' },
  { value: 'agent', label: 'Агенты' },
  { value: 'subject', label: 'Субъекты РФ' },
  { value: 'district', label: 'Районы' },
] as const;

type Dimension = (typeof DIMENSIONS)[number]['value'];
type Metric = 'sales' | 'quantity';

interface Props {
  records: SaleRecord[];
  periods: string[];
  allRegions: boolean;
}

interface ComparisonRow {
  label: string;
  first: number;
  second: number;
}

interface AxisTickProps {
  x?: number;
  y?: number;
  payload?: { value: string };
}

function CategoryAxisTick({ x = 0, y = 0, payload }: AxisTickProps) {
  const label = String(payload?.value ?? '');
  const shown = label.length > 26 ? `${label.slice(0, 25)}…` : label;
  return (
    <g transform={`translate(${x},${y})`}>
      <title>{label}</title>
      <text x={0} y={0} dy={4} textAnchor="end" fill="#43585f" fontSize={12}>{shown}</text>
    </g>
  );
}

function categoryLabel(record: SaleRecord, dimension: Dimension, allRegions: boolean): string | null {
  if (dimension === 'product') return record.p;
  if (dimension === 'network') return networkLabel(record);
  if (dimension === 'agent') return record.a;
  if (dimension === 'subject') return record.sub;
  if (allRegions && record.dst) return `${record.dst} (${record.sub})`;
  return record.dst;
}

function MonthComparisonContent({ records, periods, allRegions }: Props) {
  const isMobile = useIsMobile();
  const [firstMonth, setFirstMonth] = useState(periods[periods.length - 2]);
  const [secondMonth, setSecondMonth] = useState(periods[periods.length - 1]);
  const [dimension, setDimension] = useState<Dimension>('product');
  const [metric, setMetric] = useState<Metric>('sales');
  const unit = metric === 'sales' ? '₽' : 'шт.';
  const metricLabel = metric === 'sales' ? 'Сумма продаж' : 'Количество продаж';
  const dimensionLabel = DIMENSIONS.find((item) => item.value === dimension)?.label ?? '';

  const { rows, firstTotal, secondTotal, hasRecords } = useMemo(() => {
    const categories = new Map<string, ComparisonRow>();
    let first = 0;
    let second = 0;
    let hasSelectedRecords = false;
    for (const record of records) {
      if (record.m !== firstMonth && record.m !== secondMonth) continue;
      hasSelectedRecords = true;
      const value = metric === 'sales' ? record.s : record.q;
      if (record.m === firstMonth) first += value;
      else second += value;
      const label = categoryLabel(record, dimension, allRegions);
      if (!label) continue;
      const current = categories.get(label) ?? { label, first: 0, second: 0 };
      if (record.m === firstMonth) current.first += value;
      else current.second += value;
      categories.set(label, current);
    }
    const sortedRows = [...categories.values()]
      .sort((a, b) => (b.first + b.second) - (a.first + a.second) || a.label.localeCompare(b.label, 'ru'))
      .slice(0, 8);
    return { rows: sortedRows, firstTotal: first, secondTotal: second, hasRecords: hasSelectedRecords };
  }, [records, firstMonth, secondMonth, dimension, metric, allRegions]);

  const chartConfig = useMemo(() => ({
    first: { label: periodLabel(firstMonth), color: '#173f4d' },
    second: { label: periodLabel(secondMonth), color: '#cc8e2a' },
  }), [firstMonth, secondMonth]);
  const difference = secondTotal - firstTotal;
  const percent = firstTotal === 0 ? null : difference / firstTotal;
  const differenceClass = difference > 0 ? 'is-positive' : difference < 0 ? 'is-negative' : '';
  const chartHeight = Math.max(280, rows.length * 58 + 70);

  return (
    <>
      <div className="month-comparison__head">
        <p>Динамика второго месяца относительно первого с учётом выбранных фильтров</p>
        <div className="month-comparison__metric" role="group" aria-label="Показатель сравнения">
          <button type="button" className={metric === 'sales' ? 'is-active' : ''} aria-pressed={metric === 'sales'} onClick={() => setMetric('sales')}>Сумма, ₽</button>
          <button type="button" className={metric === 'quantity' ? 'is-active' : ''} aria-pressed={metric === 'quantity'} onClick={() => setMetric('quantity')}>Количество, шт.</button>
        </div>
      </div>

      <div className="month-comparison__controls">
        <label className="field field--light">
          <span>Первый месяц</span>
          <select className="field__select" value={firstMonth} onChange={(event) => setFirstMonth(event.target.value)}>
            {periods.map((period) => <option key={period} value={period} disabled={period === secondMonth}>{periodLabel(period)}</option>)}
          </select>
        </label>
        <label className="field field--light">
          <span>Второй месяц</span>
          <select className="field__select" value={secondMonth} onChange={(event) => setSecondMonth(event.target.value)}>
            {periods.map((period) => <option key={period} value={period} disabled={period === firstMonth}>{periodLabel(period)}</option>)}
          </select>
        </label>
        <label className="field field--light">
          <span>Разрез</span>
          <select className="field__select" value={dimension} onChange={(event) => setDimension(event.target.value as Dimension)}>
            {DIMENSIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </label>
      </div>

      <div className="month-comparison__summary">
        <div>
          <span>{periodLabel(firstMonth)}</span>
          <strong>{fmtInt.format(firstTotal)} {unit}</strong>
        </div>
        <div>
          <span>{periodLabel(secondMonth)}</span>
          <strong>{fmtInt.format(secondTotal)} {unit}</strong>
        </div>
        <div>
          <span>Изменение</span>
          <strong className={differenceClass}>
            {fmtSigned.format(difference)} {unit}
            <small>{percent === null ? '—' : fmtPercent.format(percent)}</small>
          </strong>
        </div>
      </div>

      <div className="month-comparison__body">
        <h4>{metricLabel}: {dimensionLabel.toLocaleLowerCase('ru')}</h4>
        {hasRecords && rows.length > 0 ? (
          <ChartContainer
            config={chartConfig}
            className="month-comparison__chart"
            style={{ height: chartHeight, aspectRatio: 'auto' }}
          >
            <BarChart data={rows} layout="vertical" margin={{ top: 8, right: isMobile ? 46 : 72, left: 8, bottom: 4 }} barCategoryGap="28%" barGap={4}>
              <CartesianGrid horizontal={false} stroke="#d9d5c6" />
              <XAxis type="number" tickFormatter={(value: number) => fmtAxis.format(value)} tick={{ fill: '#43585f', fontSize: 11 }} axisLine={false} tickLine={false} />
              <YAxis type="category" dataKey="label" width={isMobile ? 110 : 190} tick={<CategoryAxisTick />} axisLine={false} tickLine={false} interval={0} />
              <ChartTooltip
                cursor={{ fill: 'rgba(23,63,77,0.05)' }}
                content={<ChartTooltipContent formatter={(value, name) => `${String(name)}: ${fmtInt.format(Number(value))} ${unit}`} />}
              />
              <ChartLegend content={<ChartLegendContent />} />
              <Bar dataKey="first" fill="var(--color-first)" radius={[0, 4, 4, 0]} maxBarSize={17} isAnimationActive={false}>
                <LabelList dataKey="first" position="right" formatter={(value: unknown) => fmtInt.format(Number(value))} className="month-comparison__bar-label" />
              </Bar>
              <Bar dataKey="second" fill="var(--color-second)" radius={[0, 4, 4, 0]} maxBarSize={17} isAnimationActive={false}>
                <LabelList dataKey="second" position="right" formatter={(value: unknown) => fmtInt.format(Number(value))} className="month-comparison__bar-label" />
              </Bar>
            </BarChart>
          </ChartContainer>
        ) : (
          <p className="month-comparison__empty">Нет данных по выбранным месяцам и фильтрам</p>
        )}
        {hasRecords && rows.length > 0 && <p className="month-comparison__note">До 8 категорий с наибольшим суммарным значением за оба месяца</p>}
      </div>
    </>
  );
}

export default function MonthComparison(props: Props) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <section className="month-comparison" aria-labelledby="month-comparison-title">
      <h3 id="month-comparison-title">
        <button
          type="button"
          className="month-comparison__toggle"
          aria-expanded={!collapsed}
          aria-controls="month-comparison-content"
          onClick={() => setCollapsed((value) => !value)}
        >
          <span>Сравнение месяцев</span>
          <ChevronDown className={`month-comparison__chevron ${collapsed ? 'is-collapsed' : ''}`} size={19} aria-hidden="true" />
        </button>
      </h3>
      <div id="month-comparison-content" className="month-comparison__content" hidden={collapsed}>
        {props.periods.length < 2 ? (
          <p className="month-comparison__empty">Для сравнения нужны данные минимум за два месяца</p>
        ) : (
          <MonthComparisonContent key={props.periods.join('|')} {...props} />
        )}
      </div>
    </section>
  );
}
