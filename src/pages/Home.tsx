import { useEffect, useMemo, useRef, useState } from 'react';
import type { DistrictsData, DistrictStats, Facility } from '../types';
import type { Period, SaleRecord } from '../types/sales';
import { loadSales } from '../data/sales';
import { groupFacilitiesByDistrict, normalizeFacilities } from '../data/facilities';
import { listPeriods, periodLabel } from '../data/periods';
import MapView2Gis from '../components/MapView2Gis';
import DataTab from '../components/DataTab';
import FacilityList from '../components/FacilityList';
import FacilityDetailsDialog from '../components/FacilityDetailsDialog';
import AppHeader from '../components/AppHeader';
import '@/styles/app.scss';

const fmtInt = new Intl.NumberFormat('ru-RU');

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

export default function Home({ pin, onLogout }: { pin: string; onLogout: () => void }) {
  const [tab, setTab] = useState<'map' | 'data'>('data');
  const [mapData, setMapData] = useState<DistrictsData | null>(null);
  const [objects, setObjects] = useState<Facility[]>([]);
  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [month, setMonth] = useState<Period>('all');
  const [selectedDistrict, setSelectedDistrict] = useState<string | null>(null);
  const [selectedObjectId, setSelectedObjectId] = useState<string | null>(null);
  const [objectPeriod, setObjectPeriod] = useState<Period>('all');
  const [showPharmacies, setShowPharmacies] = useState(true);
  const [showClinics, setShowClinics] = useState(true);
  const [panelOpen, setPanelOpen] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 1024);

  useEffect(() => {
    if (!pin) return;
    let active = true;
    Promise.all([fetchJson('data/districts.geojson'), fetchJson('data/objects.json'), loadSales(pin)])
      .then(([map, facilityValue, salesValue]) => {
        if (!active) return;
        setMapData(map as DistrictsData);
        setObjects(normalizeFacilities(facilityValue));
        setSales(salesValue);
      })
      .catch((error: unknown) => {
        if (active) setLoadError(error instanceof Error ? error.message : 'Неизвестная ошибка загрузки');
      });
    return () => { active = false; };
  }, [pin]);

  const months = useMemo(() => listPeriods(sales), [sales]);
  const byMonth = useMemo(
    () => (month === 'all' ? sales : sales.filter((record) => record.m === month)),
    [sales, month],
  );
  const objectsByDistrict = useMemo(() => groupFacilitiesByDistrict(objects), [objects]);
  const visibleObjects = useMemo(
    () => objects.filter((object) => object.type === 'pharmacy' ? showPharmacies : showClinics),
    [objects, showPharmacies, showClinics],
  );

  const packsByDistrict = useMemo(() => {
    const result = new Map<string, number>();
    for (const record of byMonth) {
      if (record.dst) result.set(record.dst, (result.get(record.dst) ?? 0) + record.q);
    }
    return result;
  }, [byMonth]);

  const stats: DistrictStats[] = useMemo(() => {
    if (!mapData) return [];
    const salesBy = new Map<string, { q: number; s: number }>();
    for (const record of byMonth) {
      if (!record.dst) continue;
      const current = salesBy.get(record.dst) ?? { q: 0, s: 0 };
      current.q += record.q;
      current.s += record.s;
      salesBy.set(record.dst, current);
    }
    const all = mapData.features.map((feature) => ({
      name: feature.properties.name,
      region: feature.properties.region === 'spb' ? 'Санкт-Петербург' : 'Ленинградская область',
    }));
    const totalAmount = [...salesBy.values()].reduce((sum, value) => sum + value.s, 0);
    const list: DistrictStats[] = all.map((district) => {
      const record = salesBy.get(district.name);
      const amount = record?.s ?? 0;
      const facilities = objectsByDistrict.get(district.name) ?? [];
      return {
        name: district.name,
        region: district.region,
        packs: record?.q ?? 0,
        amount,
        clinics: facilities.filter((facility) => facility.type === 'clinic').length,
        pharmacies: facilities.filter((facility) => facility.type === 'pharmacy').length,
        share: totalAmount > 0 ? (amount / totalAmount) * 100 : 0,
        rank: 0,
      };
    });
    [...list].sort((a, b) => b.packs - a.packs).forEach((stat, index) => { stat.rank = index + 1; });
    return list;
  }, [mapData, objectsByDistrict, byMonth]);

  const total = useMemo(
    () => stats.reduce((sum, stat) => ({ packs: sum.packs + stat.packs, amount: sum.amount + stat.amount }), { packs: 0, amount: 0 }),
    [stats],
  );
  const selectedStats = selectedDistrict ? stats.find((stat) => stat.name === selectedDistrict) ?? null : null;
  const selectedObject = objects.find((object) => object.id === selectedObjectId) ?? null;
  const tableRows = useMemo(() => [...stats].sort((a, b) => b.amount - a.amount), [stats]);
  const districtFacilities = (selectedDistrict ? objectsByDistrict.get(selectedDistrict) : undefined) ?? [];
  const visibleDistrictFacilities = districtFacilities.filter((facility) => facility.type === 'pharmacy' ? showPharmacies : showClinics);
  const lastObjectTriggerRef = useRef<HTMLElement | SVGElement | null>(null);

  const handleDistrictSelect = (name: string) => {
    setSelectedDistrict((previous) => previous === name ? null : name);
    setPanelOpen(true);
  };

  const handleObjectSelect = (id: string) => {
    const active = document.activeElement;
    lastObjectTriggerRef.current = active instanceof HTMLElement || active instanceof SVGElement ? active : null;
    setObjectPeriod(month);
    setSelectedObjectId(id);
  };

  const handleObjectClose = () => {
    setSelectedObjectId(null);
    const trigger = lastObjectTriggerRef.current;
    if (trigger?.isConnected) requestAnimationFrame(() => trigger.focus());
    else containerFocusFallback();
  };

  const containerFocusFallback = () => {
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('.mapgl-container')?.focus();
    });
  };

  const togglePharmacies = () => {
    setShowPharmacies((value) => !value);
    if (selectedObject?.type === 'pharmacy') handleObjectClose();
  };

  const toggleClinics = () => {
    setShowClinics((value) => !value);
    if (selectedObject?.type === 'clinic') handleObjectClose();
  };

  return (
    <div className="app">
      <AppHeader
        tab={tab}
        onTabChange={setTab}
        period={month}
        periods={months}
        onPeriodChange={setMonth}
        showPharmacies={showPharmacies}
        showClinics={showClinics}
        onTogglePharmacies={togglePharmacies}
        onToggleClinics={toggleClinics}
        onLogout={onLogout}
      />

      {loadError && (
        <div className="load-error" role="alert">
          <span>Не удалось загрузить локальные данные: {loadError}</span>
          <button type="button" onClick={() => window.location.reload()}>Повторить</button>
        </div>
      )}

      {tab === 'data' ? (
        <DataTab records={sales} month={month} />
      ) : (
        <main className="layout">
          <section className={`map-wrap ${panelOpen ? 'is-narrow' : ''}`}>
            {!mapData && !loadError && <div className="map-loading" role="status">Загрузка карты…</div>}
            {mapData && (
              <MapView2Gis
                districts={mapData}
                objects={visibleObjects}
                packsByDistrict={packsByDistrict}
                selected={selectedDistrict}
                selectedObjectId={selectedObjectId}
                onSelect={handleDistrictSelect}
                onObjectSelect={handleObjectSelect}
              />
            )}
            <div className="map-chips" role="group" aria-label="Отображаемые объекты">
              <button
                type="button"
                className={`chip chip--pharm ${showPharmacies ? 'is-on' : ''}`}
                aria-pressed={showPharmacies}
                onClick={togglePharmacies}
              >
                Аптеки
              </button>
              <button
                type="button"
                className={`chip chip--clinic ${showClinics ? 'is-on' : ''}`}
                aria-pressed={showClinics}
                onClick={toggleClinics}
              >
                Поликлиники
              </button>
            </div>
            <button type="button" className={`panel-toggle ${panelOpen ? 'is-on' : ''}`} onClick={() => setPanelOpen((value) => !value)} aria-expanded={panelOpen}>
              {panelOpen ? 'К карте' : 'Статистика'}
            </button>
          </section>

          <aside className={`panel ${panelOpen ? 'is-open' : ''}`} aria-label="Статистика по районам">
            {selectedStats && (
              <div className="district-card">
                <div className="district-card__head">
                  <div>
                    <span className="district-card__region">{selectedStats.region}</span>
                    <h2>{selectedStats.name}</h2>
                  </div>
                  <button type="button" className="district-card__close" onClick={() => setSelectedDistrict(null)} aria-label="Снять выделение">
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
                  </button>
                </div>
                <div className="district-card__grid">
                  <div className="metric"><span className="metric__value">{fmtInt.format(selectedStats.packs)}</span><span className="metric__label">штук продано</span></div>
                  <div className="metric"><span className="metric__value">{fmtInt.format(selectedStats.amount)} ₽</span><span className="metric__label">сумма продаж</span></div>
                  <div className="metric"><span className="metric__value">{selectedStats.pharmacies}</span><span className="metric__label">аптек на карте</span></div>
                  <div className="metric"><span className="metric__value">{selectedStats.clinics}</span><span className="metric__label">поликлиник</span></div>
                  <div className="metric"><span className="metric__value">{selectedStats.share.toFixed(1)}%</span><span className="metric__label">доля в продажах региона</span></div>
                  <div className="metric"><span className="metric__value">№ {selectedStats.rank}</span><span className="metric__label">по продажам региона</span></div>
                </div>
              </div>
            )}

            {selectedDistrict && (
              <FacilityList facilities={visibleDistrictFacilities} selectedId={selectedObjectId} onSelect={handleObjectSelect} />
            )}

            <div className="totals">
              <div><span className="totals__label">Итого{month === 'all' ? '' : ` за ${periodLabel(month)}`}</span><strong>{fmtInt.format(total.packs)} шт</strong></div>
              <div><strong>{fmtInt.format(total.amount)} ₽</strong></div>
            </div>

            <div className="table-block">
              <h3>Продажи по районам{month === 'all' ? '' : ` · ${periodLabel(month)}`}</h3>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr><th>Район</th><th className="num">Шт</th><th className="num">Сумма, ₽</th></tr>
                  </thead>
                  <tbody>
                    {tableRows.map((stat) => (
                      <tr key={stat.name} className={stat.name === selectedDistrict ? 'is-selected' : ''}>
                        <td>
                          <button type="button" className="row-link" onClick={() => handleDistrictSelect(stat.name)}>
                            {stat.name}
                          </button>
                          <span className="row-region">{stat.region}</span>
                        </td>
                        <td className="num">{fmtInt.format(stat.packs)}</td>
                        <td className="num">{fmtInt.format(stat.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </aside>
        </main>
      )}
      <FacilityDetailsDialog
        facility={selectedObject}
        records={sales}
        period={objectPeriod}
        periods={months}
        onPeriodChange={setObjectPeriod}
        onClose={handleObjectClose}
      />
    </div>
  );
}
