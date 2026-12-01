import type { Feature, FeatureCollection, MultiPolygon, Polygon } from 'geojson';

export interface DistrictProperties {
  name: string;
  region: 'spb' | 'lo';
  center: [number, number];
}

export type DistrictFeature = Feature<Polygon | MultiPolygon, DistrictProperties>;
export type DistrictsData = FeatureCollection<Polygon | MultiPolygon, DistrictProperties>;

export type FacilityType = 'pharmacy' | 'clinic';
export type FacilityRegion = 'spb' | 'lo';

export interface Facility {
  id: string;
  type: FacilityType;
  region: FacilityRegion;
  name: string;
  legalName?: string;
  address: string;
  district: string;
  lon: number;
  lat: number;
  source: '2gis' | 'manual';
  sourceId?: string;
  coordinateStatus: 'address' | 'manual' | 'legacy';
  /** Несколько участников Excel могут ссылаться на один филиал 2GIS. */
  matchKeys?: string[];
  /** Поддержка справочников прежнего формата. */
  matchKey?: string;
}

export interface FacilityProductSales {
  name: string;
  packs: number;
  amount: number;
  share: number;
}

export interface FacilityAnalytics {
  hasLinkedSales: boolean;
  packs: number;
  amount: number;
  activeMonths: number;
  products: FacilityProductSales[];
}

export interface DistrictStats {
  name: string;
  region: string;
  packs: number;
  amount: number;
  clinics: number;
  pharmacies: number;
  share: number;
  rank: number;
}
