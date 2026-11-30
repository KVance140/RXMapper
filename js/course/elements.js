// Course element types, defaults, and derived values (path geometry, station numbers, counts).
import { FT } from '../lib/units.js?v=202611300053';
import { makeFrame, smoothXY, polylineLength, projectOnPolyline, offsetLL } from './geometry.js?v=202611300053';

export const CONE_BASE = 10.5 * 0.0254; // 10.5 in square base

// kind: point | gate | box | path
export const TYPES = {
  path: { label: 'Course path', group: 'course', kind: 'path' },
  cone: { label: 'Cone', group: 'cones', kind: 'point' },
  pointer: { label: 'Pointer', group: 'cones', kind: 'point', rotates: true },
  gate: { label: 'Gate', group: 'cones', kind: 'gate', defaults: { width: 8 * FT } },
  start: { label: 'Start', group: 'timing', kind: 'gate', single: true, defaults: { width: 8 * FT, lightDistance: 4 * FT, lightOffset: 0, lightSpread: 3 * FT } },
  finish: { label: 'Finish', group: 'timing', kind: 'gate', single: true, defaults: { width: 8 * FT, lightDistance: 1 * FT, lightOffset: 0, lightSpread: 3 * FT } },
  trailer: { label: 'Trailer', group: 'trailers', kind: 'box', defaults: { length: 20 * FT, width: 8 * FT, timing: false, registration: false } },
  parking: { label: 'Parking zone', group: 'zones', kind: 'box', defaults: { length: 150 * FT, width: 80 * FT, label: 'Parking' } },
  restricted: { label: 'Restricted zone', group: 'zones', kind: 'box', defaults: { length: 60 * FT, width: 40 * FT, label: 'Do not enter' } },
  grid: { label: 'Grid', group: 'zones', kind: 'box', defaults: { length: 80 * FT, width: 40 * FT, label: 'Grid' } },
  station: { label: 'Corner station', group: 'stations', kind: 'point' },
  custom: { label: 'Custom marker', group: 'custom', kind: 'point', defaults: { label: 'Note', color: '#f26b1d' } },
};

export const GROUPS = {
  course: 'Course path',
  cones: 'Cones',
  timing: 'Start / Finish',
  trailers: 'Trailers',
  zones: 'Zones',
  stations: 'Corner stations',
  custom: 'Custom',
};

export const CUSTOM_COLORS = [
  ['#f26b1d', 'Orange'], ['#ffffff', 'White'], ['#ffd23f', 'Yellow'],
  ['#e5484d', 'Red'], ['#3e9bff', 'Blue'], ['#46a758', 'Green'],
];

let seq = 0;
export function newId() {
  seq = (seq + 1) % 1e6;
  return Date.now().toString(36) + seq.toString(36) + Math.random().toString(36).slice(2, 6);
}

export function createElement(type, at, extra = {}) {
  const def = TYPES[type];
  const base = { id: newId(), type };
  if (def.kind === 'path') return { ...base, points: [{ lat: at.lat, lng: at.lng }], smooth: true };
  return { ...base, lat: at.lat, lng: at.lng, heading: 0, ...(def.defaults || {}), ...extra };
}

export function cloneElements(elements) {
  return JSON.parse(JSON.stringify(elements || []));
}

/** Label for a trailer from its Timing / Registration tick boxes. */
export function trailerLabel(e) {
  const roles = [e.timing && 'Timing', e.registration && 'Registration'].filter(Boolean);
  return roles.length ? roles.join(' / ') : 'Trailer';
}

/** Bring elements saved by older versions up to date. */
export function migrateElements(elements) {
  return elements.map((e) => {
    if (e.type === 'timing_trailer' || e.type === 'registration_trailer') {
      const { label, ...rest } = e;
      return { ...rest, type: 'trailer', timing: e.type === 'timing_trailer', registration: e.type === 'registration_trailer' };
    }
    return e;
  });
}

/**
 * Derived course geometry, recomputed after each change.
 * Returns { frame, pathXY, pathLL, length, stationNumbers: Map(id -> n), counts }.
 */
export function analyze(elements, origin) {
  const frame = makeFrame(origin.lat, origin.lng);
  const path = elements.find((e) => e.type === 'path');
  let pathXY = [];
  if (path && path.points.length >= 2) {
    const raw = path.points.map((p) => frame.toXY(p));
    pathXY = path.smooth ? smoothXY(raw, 1) : raw;
  }
  const length = pathXY.length >= 2 ? polylineLength(pathXY) : 0;
  const pathLL = pathXY.map((q) => frame.toLL(q));

  // Corner stations: numbered by distance along the path, counting from the start gate if there is one.
  const stations = elements.filter((e) => e.type === 'station');
  const stationNumbers = new Map();
  if (pathXY.length >= 2) {
    const start = elements.find((e) => e.type === 'start');
    const startAlong = start ? projectOnPolyline(pathXY, frame.toXY(start)).along : 0;
    const ranked = stations.map((s) => {
      let along = projectOnPolyline(pathXY, frame.toXY(s)).along - startAlong;
      if (along < 0) along += length; // before the start on the path: counts as end of lap
      return { s, along };
    }).sort((a, b) => a.along - b.along);
    ranked.forEach((r, i) => stationNumbers.set(r.s.id, i + 1));
  } else {
    stations.forEach((s, i) => stationNumbers.set(s.id, i + 1));
  }

  const count = (t) => elements.filter((e) => e.type === t).length;
  const gateCones = (count('gate') + count('start') + count('finish')) * 2;
  const counts = {
    cones: count('cone'),
    pointers: count('pointer'),
    gates: count('gate'),
    totalCones: count('cone') + count('pointer') + gateCones,
    stations: stations.length,
  };
  return { frame, pathXY, pathLL, length, stationNumbers, counts };
}

/** Where the timing-light beam crosses for a start/finish element. Returns beam center and both ends. */
export function timingLights(el) {
  const center = offsetLL(el, el.heading, el.lightDistance || 0, el.lightOffset || 0);
  // Width is the clear opening between cones; lights stand `lightSpread` outside each cone.
  const half = (el.width || 0) / 2 + CONE_BASE + (el.lightSpread || 0);
  return {
    center,
    left: offsetLL(center, el.heading, 0, -half),
    right: offsetLL(center, el.heading, 0, half),
  };
}
