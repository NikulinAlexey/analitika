import type { Feature, FeatureCollection, MultiPolygon, Polygon } from 'geojson';

export interface DistrictProperties {
  name: string;
  region: string;
  center: [number, number];
}

export type DistrictFeature = Feature<Polygon | MultiPolygon, DistrictProperties>;
export type DistrictsData = FeatureCollection<Polygon | MultiPolygon, DistrictProperties>;

export interface RegionDefinition {
  slug: string;
  name: string;
  shortName: string;
  enabled: boolean;
  salesSubjects: string[];
  geocoderRegion: string;
  center: [number, number];
  zoom: number;
  districts: string[];
  files: {
    districts: string;
    objects: string;
    meta: string;
  };
}

export interface RegionManifest {
  schemaVersion: 1;
  regions: RegionDefinition[];
}

export interface RegionMeta {
  slug: string;
  status: 'legacy' | 'ready';
  updatedAt: string | null;
  districtsUpdatedAt?: string;
  districts: number;
  facilities: {
    total: number;
    pharmacy: number;
    clinic: number;
  };
  lastImport?: {
    online: boolean;
    cacheHits: number;
    apiRequests: number;
    maxRequests: number;
  } | null;
}

export type FacilityType = 'pharmacy' | 'clinic';
export type FacilityRegion = string;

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
