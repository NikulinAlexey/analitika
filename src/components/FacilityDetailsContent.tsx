import { useMemo } from 'react';
import { Building2, MapPin, X } from 'lucide-react';
import type { Facility } from '../types';
import type { Period, SaleRecord } from '../types/sales';
import { getFacilityAnalytics } from '../data/facilities';
import { periodLabel } from '../data/periods';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui/select';

const fmtInt = new Intl.NumberFormat('ru-RU');

interface Props {
  facility: Facility;
  records: SaleRecord[];
  period: Period;
  periods: string[];
  onPeriodChange: (period: Period) => void;
  onClose: () => void;
}

export default function FacilityDetailsContent({
  facility,
  records,
  period,
  periods,
  onPeriodChange,
  onClose,
}: Props) {
  const analytics = useMemo(
    () => getFacilityAnalytics(records, facility.id, period),
    [records, facility.id, period],
  );
  const typeLabel = facility.type === 'pharmacy' ? 'Аптека' : 'Поликлиника';

  return (
    <div className="facility-details">
      <header className="facility-details__header">
        <div className="facility-details__heading">
          <span className={`facility-details__badge facility-details__badge--${facility.type}`}>
            {typeLabel}
          </span>
          <h2>{facility.name}</h2>
          {facility.legalName && facility.legalName !== facility.name && (
            <p className="facility-details__legal">{facility.legalName}</p>
          )}
          <div className="facility-details__address">
            <MapPin size={16} aria-hidden="true" />
            <span>{facility.address}</span>
          </div>
          <span className="facility-details__district">{facility.district}{facility.region === 'spb' ? ', Санкт-Петербург' : ''}</span>
        </div>
        <button type="button" className="facility-details__close" onClick={onClose} aria-label="Закрыть карточку объекта">
          <X size={20} />
        </button>
      </header>

      <div className="facility-details__body">
        {facility.coordinateStatus === 'legacy' && (
          <div className="facility-details__notice" role="note">
            Позиция этой точки ещё не прошла адресную сверку. Запустите импорт 2GIS для обновления справочника.
          </div>
        )}

        <div className="facility-period">
          <label htmlFor={`facility-period-${facility.id}`}>Период данных</label>
          <Select value={period} onValueChange={onPeriodChange}>
            <SelectTrigger id={`facility-period-${facility.id}`} className="facility-period__trigger" aria-label="Период данных по объекту">
              <SelectValue placeholder="Выберите период" />
            </SelectTrigger>
            <SelectContent className="z-[1100]">
              <SelectItem value="all">Весь период</SelectItem>
              {periods.map((value) => <SelectItem key={value} value={value}>{periodLabel(value)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>

        {!analytics.hasLinkedSales ? (
          <div className="facility-details__empty">
            <Building2 size={26} aria-hidden="true" />
            <h3>{facility.type === 'clinic' ? 'Нет связанных продаж' : 'Объект ещё не связан с продажами'}</h3>
            <p>
              {facility.type === 'clinic'
                ? `С этой поликлиникой нет записей о продажах${period === 'all' ? '' : ` за период «${periodLabel(period)}»`}. Это справочная карточка учреждения.`
                : 'Проверьте привязку адреса после импорта справочника. Нулевые продажи не подставляются.'}
            </p>
          </div>
        ) : (
          <>
            <section className="facility-metrics" aria-label={`Продажи: ${periodLabel(period)}`}>
              <div className="facility-metric">
                <strong>{fmtInt.format(analytics.amount)} ₽</strong>
                <span>сумма продаж</span>
              </div>
              <div className="facility-metric">
                <strong>{fmtInt.format(analytics.packs)}</strong>
                <span>штук продано</span>
              </div>
              <div className="facility-metric">
                <strong>{analytics.activeMonths}</strong>
                <span>активных месяцев</span>
              </div>
            </section>

            <section className="facility-products">
              <div className="facility-products__head">
                <h3>Продажи по препаратам</h3>
                <span>{periodLabel(period)}</span>
              </div>
              {analytics.products.length === 0 ? (
                <p className="facility-products__empty">За выбранный период у этой аптеки нет продаж.</p>
              ) : (
                <div className="facility-products__scroll">
                  <table>
                    <thead>
                      <tr><th>Препарат</th><th className="num">Шт</th><th className="num">Сумма, ₽</th><th className="num">Доля</th></tr>
                    </thead>
                    <tbody>
                      {analytics.products.map((product) => (
                        <tr key={product.name}>
                          <td>{product.name}</td>
                          <td className="num">{fmtInt.format(product.packs)}</td>
                          <td className="num">{fmtInt.format(product.amount)}</td>
                          <td className="num">{product.share.toFixed(1)}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
