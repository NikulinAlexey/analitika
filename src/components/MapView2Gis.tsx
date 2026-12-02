import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, KeyRound, LoaderCircle, WifiOff } from 'lucide-react';
import { load } from '@2gis/mapgl';
import type { Clusterer } from '@2gis/mapgl-clusterer';
import type { HtmlMarker, Map as MapGLMap } from '@2gis/mapgl/types';
import type { DistrictsData, Facility } from '../types';
import type { RegionMapConfig } from '../data/regions';
import { createDistrictLayer } from './map-districts';
import {
  createFacilityClusterer,
  createSelectedFacilityMarker,
  facilityInputMarkers,
} from './map-facilities';

type MapGLApi = Awaited<ReturnType<typeof load>>;
type MapStatus = 'loading' | 'ready' | 'offline' | 'error' | 'missing-key';

interface Props {
  districts: DistrictsData;
  view: RegionMapConfig;
  objects: Facility[];
  packsByDistrict: Map<string, number>;
  selected: string | null;
  selectedObjectId: string | null;
  onSelect: (name: string) => void;
  onObjectSelect: (id: string) => void;
}

interface TooltipState {
  facility: Facility;
  left: number;
  top: number;
}

function initialStatus(apiKey: string | undefined): MapStatus {
  if (!apiKey) return 'missing-key';
  return navigator.onLine ? 'loading' : 'offline';
}

export default function MapView2Gis({
  districts,
  view,
  objects,
  packsByDistrict,
  selected,
  selectedObjectId,
  onSelect,
  onObjectSelect,
}: Props) {
  const apiKey = import.meta.env.VITE_DGIS_MAPGL_KEY as string | undefined;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<MapGLApi | null>(null);
  const mapRef = useRef<MapGLMap | null>(null);
  const clustererRef = useRef<Clusterer | null>(null);
  const districtCleanupRef = useRef<(() => void) | null>(null);
  const selectedMarkerRef = useRef<HtmlMarker | null>(null);
  const hoverTimerRef = useRef(0);
  const [retry, setRetry] = useState(0);
  const [status, setStatus] = useState<MapStatus>(() => initialStatus(apiKey));
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);

  const hideTooltip = useCallback(() => {
    window.clearTimeout(hoverTimerRef.current);
    setTooltip(null);
  }, []);

  const showTooltip = useCallback((facility: Facility, element: HTMLElement) => {
    window.clearTimeout(hoverTimerRef.current);
    const marker = element.getBoundingClientRect();
    const container = containerRef.current?.getBoundingClientRect();
    if (!container) return;
    const left = Math.max(140, Math.min(container.width - 140, marker.left + marker.width / 2 - container.left));
    const top = Math.max(96, marker.top - container.top - 8);
    hoverTimerRef.current = window.setTimeout(() => setTooltip({ facility, left, top }), 250);
  }, []);

  const onSelectRef = useRef(onSelect);
  const facilityCallbacksRef = useRef({ onSelect: onObjectSelect, onHover: showTooltip, onLeave: hideTooltip });
  useEffect(() => { onSelectRef.current = onSelect; }, [onSelect]);
  useEffect(() => {
    facilityCallbacksRef.current = { onSelect: onObjectSelect, onHover: showTooltip, onLeave: hideTooltip };
  }, [onObjectSelect, showTooltip, hideTooltip]);

  useEffect(() => {
    if (!apiKey || !navigator.onLine) return;
    let cancelled = false;
    let map: MapGLMap | null = null;
    let loadTimeout = 0;

    load().then((api) => {
      if (cancelled || !containerRef.current) return;
      apiRef.current = api;
      map = new api.Map(containerRef.current, {
        key: apiKey,
        center: view.center,
        zoom: view.zoom,
        minZoom: view.minZoom,
        maxZoom: 18,
        pitch: 0,
        rotation: 0,
        zoomControl: 'bottomRight',
        copyright: 'bottomRight',
        enableTrackResize: true,
      });
      mapRef.current = map;
      map.once('styleload', () => {
        if (cancelled) return;
        window.clearTimeout(loadTimeout);
        setStatus('ready');
      });
      map.on('styleloaderror', () => {
        if (!cancelled) setStatus('error');
      });
      map.on('movestart', hideTooltip);
      loadTimeout = window.setTimeout(() => {
        if (!cancelled) setStatus('error');
      }, 20000);
    }).catch(() => {
      if (!cancelled) setStatus(navigator.onLine ? 'error' : 'offline');
    });

    return () => {
      cancelled = true;
      window.clearTimeout(loadTimeout);
      window.clearTimeout(hoverTimerRef.current);
      districtCleanupRef.current?.();
      districtCleanupRef.current = null;
      selectedMarkerRef.current?.destroy();
      selectedMarkerRef.current = null;
      clustererRef.current?.destroy();
      clustererRef.current = null;
      map?.destroy();
      mapRef.current = null;
      apiRef.current = null;
    };
  }, [apiKey, retry, hideTooltip, view]);

  useEffect(() => {
    const handleOffline = () => setStatus('offline');
    const handleOnline = () => {
      if (!apiKey) return;
      setStatus('loading');
      setRetry((value) => value + 1);
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [apiKey]);

  useEffect(() => {
    if (status !== 'ready' || !apiRef.current || !mapRef.current) return;
    districtCleanupRef.current = createDistrictLayer(
      apiRef.current,
      mapRef.current,
      districts,
      packsByDistrict,
      selected,
      (name) => onSelectRef.current(name),
    );
    return () => {
      districtCleanupRef.current?.();
      districtCleanupRef.current = null;
    };
  }, [status, districts, packsByDistrict, selected]);

  useEffect(() => {
    if (status !== 'ready' || !mapRef.current) return;
    const clusterer = createFacilityClusterer(mapRef.current, (id) => facilityCallbacksRef.current.onSelect(id));
    clustererRef.current = clusterer;
    return () => {
      if (clustererRef.current === clusterer) {
        clusterer.destroy();
        clustererRef.current = null;
      }
    };
  }, [status]);

  useEffect(() => {
    if (status !== 'ready' || !clustererRef.current) return;
    const callbacks = {
      onSelect: (id: string) => facilityCallbacksRef.current.onSelect(id),
      onHover: (facility: Facility, element: HTMLElement) => facilityCallbacksRef.current.onHover(facility, element),
      onLeave: () => facilityCallbacksRef.current.onLeave(),
    };
    clustererRef.current.load(facilityInputMarkers(
      objects.filter((facility) => facility.id !== selectedObjectId),
      callbacks,
    ));
  }, [status, objects, selectedObjectId]);

  useEffect(() => {
    selectedMarkerRef.current?.destroy();
    selectedMarkerRef.current = null;
    if (status !== 'ready' || !apiRef.current || !mapRef.current || !selectedObjectId) return;
    const facility = objects.find((object) => object.id === selectedObjectId);
    if (!facility) return;
    selectedMarkerRef.current = createSelectedFacilityMarker(apiRef.current, mapRef.current, facility, {
      onSelect: (id) => facilityCallbacksRef.current.onSelect(id),
      onHover: (value, element) => facilityCallbacksRef.current.onHover(value, element),
      onLeave: () => facilityCallbacksRef.current.onLeave(),
    });
    return () => {
      selectedMarkerRef.current?.destroy();
      selectedMarkerRef.current = null;
    };
  }, [status, objects, selectedObjectId]);

  const retryLoad = () => {
    hideTooltip();
    setStatus(navigator.onLine ? 'loading' : 'offline');
    if (navigator.onLine) setRetry((value) => value + 1);
  };

  return (
    <div className="mapgl-wrap">
      <div
        ref={containerRef}
        className="mapgl-container"
        role="application"
        tabIndex={0}
        aria-label="Интерактивная карта 2ГИС с районами и учреждениями"
      />

      {tooltip && status === 'ready' && (
        <div className="map-tooltip" style={{ left: tooltip.left, top: tooltip.top }} role="tooltip">
          <strong>{tooltip.facility.name}</strong>
          <span>{tooltip.facility.type === 'pharmacy' ? 'Аптека' : 'Поликлиника'} · {tooltip.facility.district}</span>
          <span>{tooltip.facility.address}</span>
        </div>
      )}

      {status !== 'ready' && (
        <div className={`map-status map-status--${status}`} role={status === 'loading' ? 'status' : 'alert'}>
          {status === 'loading' && <LoaderCircle className="map-status__spin" size={28} aria-hidden="true" />}
          {status === 'offline' && <WifiOff size={30} aria-hidden="true" />}
          {status === 'error' && <AlertCircle size={30} aria-hidden="true" />}
          {status === 'missing-key' && <KeyRound size={30} aria-hidden="true" />}
          <strong>
            {status === 'loading' && 'Загружаем карту…'}
            {status === 'offline' && 'Нет интернет-соединения'}
            {status === 'error' && 'Не удалось загрузить карту'}
            {status === 'missing-key' && 'Карта не настроена'}
          </strong>
          <p>
            {status === 'loading' && 'Загружаем географическую подложку и объекты.'}
            {status === 'offline' && 'Проверьте подключение. После восстановления сети карта загрузится автоматически.'}
            {status === 'error' && 'Проверьте соединение и попробуйте ещё раз. Остальная аналитика доступна.'}
            {status === 'missing-key' && 'Задайте VITE_DGIS_MAPGL_KEY и перезапустите Vite.'}
          </p>
          {(status === 'offline' || status === 'error') && (
            <button type="button" onClick={retryLoad}>Повторить</button>
          )}
        </div>
      )}
    </div>
  );
}
