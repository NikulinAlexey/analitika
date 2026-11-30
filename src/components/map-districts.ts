import type { DistrictsData } from '../types';
import type { Map as MapGLMap } from '@2gis/mapgl/types';

type MapGLApi = typeof import('@2gis/mapgl/types');
type Destroyable = { destroy: () => void };

function rgb(a: [number, number, number], b: [number, number, number], t: number): string {
  const color = a.map((value, index) => Math.round(value + (b[index] - value) * Math.max(0, Math.min(1, t))));
  return `rgb(${color[0]},${color[1]},${color[2]})`;
}

function activeColor(packs: number): string {
  const t = Math.min(packs / 100, 1);
  return t < 0.5 ? rgb([154, 176, 104], [204, 142, 42], t * 2) : '#cc8e2a';
}

export function createDistrictLayer(
  api: MapGLApi,
  map: MapGLMap,
  districts: DistrictsData,
  packsByDistrict: Map<string, number>,
  selected: string | null,
  onSelect: (name: string) => void,
): () => void {
  const objects: Destroyable[] = [];
  for (const feature of districts.features) {
    const name = feature.properties.name;
    const isSelected = selected === name;
    const color = isSelected ? activeColor(packsByDistrict.get(name) ?? 0) : '#173f4d0d';
    const polygons = feature.geometry.type === 'MultiPolygon' ? feature.geometry.coordinates : [feature.geometry.coordinates];
    for (const coordinates of polygons) {
      const polygon = new api.Polygon(map, {
        coordinates,
        color,
        strokeColor: isSelected ? '#8d5c13' : '#315b68',
        strokeWidth: isSelected ? 2 : 1,
        interactive: true,
        zIndex: isSelected ? 3 : 1,
        userData: { district: name },
      });
      polygon.on('click', () => onSelect(name));
      polygon.on('mouseover', () => { map.getContainer().style.cursor = 'pointer'; });
      polygon.on('mouseout', () => { map.getContainer().style.cursor = ''; });
      objects.push(polygon);
    }
    objects.push(new api.Label(map, {
      coordinates: feature.properties.center,
      text: name.replace(' район', ''),
      color: isSelected ? '#173f4d' : '#294853',
      fontSize: 11,
      haloColor: '#f3f1e8',
      haloRadius: 2,
      minZoom: 8,
      zIndex: 4,
      interactive: false,
    }));
  }
  return () => {
    for (const object of objects) object.destroy();
    map.getContainer().style.cursor = '';
  };
}
