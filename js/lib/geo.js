// Geometry helpers. Bounds are plain objects: { north, south, east, west } in degrees.

const EARTH_RADIUS_M = 6371008.8; // mean Earth radius (IUGG)

const toRad = (d) => (d * Math.PI) / 180;

/** Great-circle distance in meters between two {lat, lng} points (haversine). */
export function distanceMeters(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Width (east-west, measured at the middle latitude) and height (north-south) in meters. */
export function boundsSize(b) {
  const midLat = (b.north + b.south) / 2;
  const midLng = (b.east + b.west) / 2;
  const width = distanceMeters({ lat: midLat, lng: b.west }, { lat: midLat, lng: b.east });
  const height = distanceMeters({ lat: b.south, lng: midLng }, { lat: b.north, lng: midLng });
  return { width, height, area: width * height };
}

export function normalizeBounds(b) {
  return {
    north: Math.max(b.north, b.south),
    south: Math.min(b.north, b.south),
    east: Math.max(b.east, b.west),
    west: Math.min(b.east, b.west),
  };
}

export function boundsCenter(b) {
  return { lat: (b.north + b.south) / 2, lng: (b.east + b.west) / 2 };
}

/** Intersection of two bounds, or null if they don't overlap. */
export function intersectBounds(a, b) {
  const north = Math.min(a.north, b.north);
  const south = Math.max(a.south, b.south);
  const east = Math.min(a.east, b.east);
  const west = Math.max(a.west, b.west);
  if (north <= south || east <= west) return null;
  return { north, south, east, west };
}

/**
 * Venues whose area overlaps `bounds`. Returns [{ venue, overlapOfNew, overlapOfExisting }]
 * where the overlap values are fractions (0..1) of each area, sorted by largest overlap.
 */
export function findOverlaps(bounds, venues, excludeId = null) {
  const newArea = boundsSize(bounds).area;
  const results = [];
  for (const venue of venues) {
    if (!venue.bounds || venue.id === excludeId) continue;
    const inter = intersectBounds(bounds, venue.bounds);
    if (!inter) continue;
    const interArea = boundsSize(inter).area;
    const existingArea = boundsSize(venue.bounds).area;
    results.push({
      venue,
      overlapOfNew: newArea ? interArea / newArea : 0,
      overlapOfExisting: existingArea ? interArea / existingArea : 0,
    });
  }
  return results.sort((x, y) => Math.max(y.overlapOfNew, y.overlapOfExisting) - Math.max(x.overlapOfNew, x.overlapOfExisting));
}

export function toLeafletBounds(b) {
  return [[b.south, b.west], [b.north, b.east]];
}

export function fromLeafletBounds(lb) {
  return normalizeBounds({ north: lb.getNorth(), south: lb.getSouth(), east: lb.getEast(), west: lb.getWest() });
}
