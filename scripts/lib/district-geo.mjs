export function geometryRings(geometry) {
  if (geometry.type === 'Polygon') return geometry.coordinates;
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.flat();
  throw new Error(`Неподдерживаемый тип геометрии: ${geometry.type}`);
}

export function pointInRing(point, ring) {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const [x, y] = ring[index];
    const [previousX, previousY] = ring[previous];
    const crosses = (y > point[1]) !== (previousY > point[1])
      && point[0] < ((previousX - x) * (point[1] - y)) / (previousY - y) + x;
    if (crosses) inside = !inside;
  }
  return inside;
}

export function pointInGeometry(point, geometry) {
  if (geometry.type === 'Polygon') {
    const [outer, ...holes] = geometry.coordinates;
    return pointInRing(point, outer) && !holes.some((ring) => pointInRing(point, ring));
  }
  if (geometry.type === 'MultiPolygon') {
    return geometry.coordinates.some((polygon) => {
      const [outer, ...holes] = polygon;
      return pointInRing(point, outer) && !holes.some((ring) => pointInRing(point, ring));
    });
  }
  return false;
}

export function districtAtLonLat(lon, lat, collection, region) {
  return collection.features.find((feature) => (
    (!region || feature.properties.region === region)
    && pointInGeometry([lon, lat], feature.geometry)
  ))?.properties.name ?? null;
}

export function featureBounds(feature) {
  const points = geometryRings(feature.geometry).flat();
  const longitudes = points.map((point) => point[0]);
  const latitudes = points.map((point) => point[1]);
  return [
    Math.min(...longitudes),
    Math.min(...latitudes),
    Math.max(...longitudes),
    Math.max(...latitudes),
  ];
}

export function featureCenter(feature) {
  const [minLon, minLat, maxLon, maxLat] = featureBounds(feature);
  return [(minLon + maxLon) / 2, (minLat + maxLat) / 2];
}
