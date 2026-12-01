import { Clusterer } from '@2gis/mapgl-clusterer';
import type { ClustererPointerEvent, InputMarker } from '@2gis/mapgl-clusterer';
import type { Map as MapGLMap, HtmlMarker } from '@2gis/mapgl/types';
import type { Facility } from '../types';

type MapGLApi = typeof import('@2gis/mapgl/types');

interface Callbacks {
  onSelect: (id: string) => void;
  onHover: (facility: Facility, element: HTMLElement) => void;
  onLeave: () => void;
}

function facilityButton(facility: Facility, callbacks: Callbacks): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `mapgl-facility mapgl-facility--${facility.type}`;
  button.dataset.facilityId = facility.id;
  button.setAttribute('aria-label', `${facility.name}, ${facility.type === 'pharmacy' ? 'аптека' : 'поликлиника'}, ${facility.address}`);
  button.innerHTML = '<span aria-hidden="true">+</span>';
  button.addEventListener('pointerenter', () => callbacks.onHover(facility, button));
  button.addEventListener('pointerleave', callbacks.onLeave);
  button.addEventListener('focus', callbacks.onLeave);
  button.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      callbacks.onSelect(facility.id);
    }
  });
  return button;
}

export function facilityInputMarkers(facilities: Facility[], callbacks: Callbacks): InputMarker[] {
  return facilities.map((facility) => ({
    type: 'html',
    coordinates: [facility.lon, facility.lat],
    html: facilityButton(facility, callbacks),
    anchor: [22, 22],
    // Pinch/drag, начатые на HTML-маркере, должны обрабатываться картой.
    preventMapInteractions: false,
    userData: { facilityId: facility.id },
  }));
}

export function createFacilityClusterer(map: MapGLMap, onSelect: (id: string) => void): Clusterer {
  const clusterer = new Clusterer(map, {
    radius: 56,
    disableClusteringAtZoom: 17,
    clusterStyle: (count) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'mapgl-cluster';
      button.setAttribute('aria-label', `Приблизить к ${count} объектам`);
      button.textContent = String(count);
      // Кластер также не должен перехватывать мобильный pinch/drag у карты.
      return { type: 'html', html: button, anchor: [22, 22], preventMapInteractions: false };
    },
  });
  clusterer.on('click', (event: ClustererPointerEvent) => {
    if (event.target.type === 'marker') {
      const facilityId = event.target.data.userData?.facilityId;
      if (typeof facilityId === 'string') onSelect(facilityId);
      return;
    }
    const zoom = Math.min(18, clusterer.getClusterExpansionZoom(event.target.id) + 0.25);
    map.setCenter(event.lngLat);
    map.setZoom(zoom);
  });
  return clusterer;
}

export function createSelectedFacilityMarker(
  api: MapGLApi,
  map: MapGLMap,
  facility: Facility,
  callbacks: Callbacks,
): HtmlMarker {
  const button = facilityButton(facility, callbacks);
  button.classList.add('is-selected');
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    callbacks.onSelect(facility.id);
  });
  return new api.HtmlMarker(map, {
    coordinates: [facility.lon, facility.lat],
    html: button,
    anchor: [22, 22],
    zIndex: 20,
    // Pinch/drag, начатые на HTML-маркере, должны обрабатываться картой.
    preventMapInteractions: false,
    userData: { facilityId: facility.id },
  });
}
