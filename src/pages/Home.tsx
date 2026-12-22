import { useEffect, useMemo, useRef, useState } from 'react';
import type { DistrictsData, DistrictStats, Facility, RegionDefinition, RegionMeta } from '../types';
import type { Period, SaleRecord } from '../types/sales';
import { loadSales } from '../data/sales';
import { ALL_REGIONS, enabledRegions, filterSalesByRegion, loadRegionManifest, regionFileUrl } from '../data/regions';
import { groupFacilitiesByDistrict, normalizeFacilities } from '../data/facilities';
import { listPeriods, periodLabel } from '../data/periods';
import MapView2Gis from '../components/MapView2Gis';
import DataTab from '../components/DataTab';
import FacilityList from '../components/FacilityList';
import FacilityDetailsDialog from '../components/FacilityDetailsDialog';
import AppHeader from '../components/AppHeader';
import '@/styles/app.scss';

const fmtInt = new Intl.NumberFormat('ru-RU');
const fmtDate = new Intl.DateTimeFormat('ru-RU');

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

export default function Home({ pin, onLogout }: { pin: string; onLogout: () => void }) {
  const [tab, setTab] = useState<'map' | 'data'>('data');
  const [regions, setRegions] = useState<RegionDefinition[]>([]);
  const [regionSlug, setRegionSlug] = useState('spb');
  const lastRegionSlugRef = useRef('spb');
  const [regionMeta, setRegionMeta] = useState<RegionMeta | null>(null);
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
    Promise.all([loadRegionManifest(), loadSales(pin)])
      .then(([manifest, salesValue]) => {
        if (!active) return;
        const available = enabledRegions(manifest);
        setRegions(available);
        setRegionSlug((current) => current === ALL_REGIONS || available.some((region) => region.slug === current) ? current : available[0]?.slug ?? current);
        setSales(salesValue);
      })
      .catch((error: unknown) => {
        if (active) setLoadError(error instanceof Error ? error.message : 'Неизвестная ошибка загрузки');
      });
    return () => { active = false; };
  }, [pin]);

  const isAllRegions = regionSlug === ALL_REGIONS;
  const region = isAllRegions ? null : regions.find((candidate) => candidate.slug === regionSlug) ?? null;

  useEffect(() => {
    if (!region) return;
    let active = true;
    Promise.all([
      fetchJson(regionFileUrl(region, 'districts')),
      fetchJson(regionFileUrl(region, 'objects')),
      fetchJson(regionFileUrl(region, 'meta')),
    ])
      .then(([map, facilityValue, meta]) => {
        if (!active) return;
        setMapData(map as DistrictsData);
        setObjects(normalizeFacilities(facilityValue, region.slug));
        setRegionMeta(meta as RegionMeta);
      })
      .catch((error: unknown) => {
        if (active) setLoadError(error instanceof Error ? error.message : 'Неизвестная ошибка загрузки региона');
      });
    return () => { active = false; };
  }, [region]);

  const regionSales = useMemo(
    () => isAllRegions ? sales : filterSalesByRegion(sales, region),
    [sales, region, isAllRegions],
  );
  const months = useMemo(() => listPeriods(regionSales), [regionSales]);
  const byMonth = useMemo(
    () => (month === 'all' ? regionSales : regionSales.filter((record) => record.m === month)),
    [regionSales, month],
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
      region: region?.name ?? feature.properties.region,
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
  }, [mapData, objectsByDistrict, byMonth, region]);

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

  const handleRegionChange = (slug: string) => {
    if (slug === regionSlug) return;
    if (slug !== ALL_REGIONS) lastRegionSlugRef.current = slug;
    setSelectedDistrict(null);
    setSelectedObjectId(null);
    setLoadError(null);
    setMapData(null);
    setObjects([]);
    setRegionMeta(null);
    setRegionSlug(slug);
  };

  const handleTabChange = (nextTab: 'map' | 'data') => {
    if (nextTab === 'map' && regionSlug === ALL_REGIONS) {
      const fallback = regions.some((candidate) => candidate.slug === lastRegionSlugRef.current)
        ? lastRegionSlugRef.current
        : regions[0]?.slug;
      if (fallback) handleRegionChange(fallback);
    }
    setTab(nextTab);
  };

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
        regions={regions}
        regionSlug={regionSlug}
        onRegionChange={handleRegionChange}
        tab={tab}
        onTabChange={handleTabChange}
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
        <DataTab
          key={regionSlug}
          records={regionSales}
          month={month}
          regionName={isAllRegions ? 'Все регионы' : region?.shortName ?? regionSlug}
          allRegions={isAllRegions}
        />
      ) : (
        <main className="layout">
          <section className={`map-wrap ${panelOpen ? 'is-narrow' : ''}`}>
            {!mapData && !loadError && <div className="map-loading" role="status">Загрузка карты…</div>}
            {mapData && (
              <MapView2Gis
                key={regionSlug}
                districts={mapData}
                objects={visibleObjects}
                center={region?.center ?? [30.315, 59.94]}
                zoom={region?.zoom ?? 9.5}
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
            {regionMeta && (
              <div className="region-meta">
                <strong>{region?.name}</strong>
                <span>
                  {regionMeta.facilities.total} объектов
                  {regionMeta.updatedAt ? ` · обновлено ${fmtDate.format(new Date(regionMeta.updatedAt))}` : ' · прежний справочник'}
                </span>
              </div>
            )}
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
        regionName={region?.name ?? ''}
        records={regionSales}
        period={objectPeriod}
        periods={months}
        onPeriodChange={setObjectPeriod}
        onClose={handleObjectClose}
      />
    </div>
  );
}
