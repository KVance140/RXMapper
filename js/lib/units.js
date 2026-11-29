// Unit preference and formatting. All values are stored in meters; this only affects display.

const KEY = 'rxm.units';
const FT_PER_M = 1 / 0.3048; // international foot, exact
const SQFT_PER_SQM = 10.7639;
const SQM_PER_ACRE = 4046.8564224;
const SQM_PER_HECTARE = 10000;

let current = 'imperial';
try { current = localStorage.getItem(KEY) === 'metric' ? 'metric' : 'imperial'; } catch { /* storage blocked */ }

const listeners = new Set();

export function getUnits() { return current; }

export function setUnits(units) {
  current = units === 'metric' ? 'metric' : 'imperial';
  try { localStorage.setItem(KEY, current); } catch { /* storage blocked */ }
  listeners.forEach((fn) => fn(current));
}

export function onUnitsChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/** Format a length given in meters. */
export function formatLength(m) {
  if (!Number.isFinite(m)) return '-';
  if (current === 'imperial') {
    const ft = m * FT_PER_M;
    if (ft >= 5280 * 0.5) return `${(ft / 5280).toFixed(2)} mi`;
    return `${Math.round(ft).toLocaleString()} ft`;
  }
  if (m >= 1000) return `${(m / 1000).toFixed(2)} km`;
  return `${Math.round(m).toLocaleString()} m`;
}

/** Format an area given in square meters. */
export function formatArea(sqm) {
  if (!Number.isFinite(sqm)) return '-';
  if (current === 'imperial') {
    const acres = sqm / SQM_PER_ACRE;
    if (acres >= 1) return `${acres.toFixed(1)} acres`;
    return `${Math.round(sqm * SQFT_PER_SQM).toLocaleString()} sq ft`;
  }
  const ha = sqm / SQM_PER_HECTARE;
  if (ha >= 1) return `${ha.toFixed(2)} ha`;
  return `${Math.round(sqm).toLocaleString()} m²`;
}

/** Short-length unit used in editing inputs: feet (imperial) or meters (metric). */
export function lengthUnit() { return current === 'imperial' ? 'ft' : 'm'; }
/** Meters -> number in the current short unit, rounded for display in inputs. */
export function toUnit(m, digits = 1) {
  const v = current === 'imperial' ? m * FT_PER_M : m;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}
/** Number in the current short unit -> meters. */
export function fromUnit(v) { return current === 'imperial' ? v / FT_PER_M : v; }
/** Format a short length with inches/cm precision where it matters. */
export function formatShort(m) {
  if (!Number.isFinite(m)) return '-';
  if (current === 'imperial') {
    const totalIn = Math.round(m * FT_PER_M * 12);
    const ft = Math.floor(totalIn / 12);
    const inch = totalIn % 12;
    return inch ? `${ft}′ ${inch}″` : `${ft} ft`;
  }
  return `${m.toFixed(2)} m`;
}
export const FT = 0.3048; // one foot in meters (exact)
