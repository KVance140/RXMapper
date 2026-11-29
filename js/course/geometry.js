// Local planar geometry for course layouts.
// A "frame" maps lat/lng to x (meters east) / y (meters north) around an origin using an
// equirectangular projection. Over a venue-sized area (< 2 km) the error is well under 0.1%.
// Headings are compass degrees: 0 = north, 90 = east, clockwise.

const R = 6371008.8;
const D2R = Math.PI / 180;

export function makeFrame(lat0, lng0) {
  const kx = R * D2R * Math.cos(lat0 * D2R);
  const ky = R * D2R;
  return {
    toXY: (p) => ({ x: (p.lng - lng0) * kx, y: (p.lat - lat0) * ky }),
    toLL: (q) => ({ lat: lat0 + q.y / ky, lng: lng0 + q.x / kx }),
  };
}

/** Unit vector of travel for a heading. */
export function dirVec(heading) {
  const h = heading * D2R;
  return { x: Math.sin(h), y: Math.cos(h) };
}
/** Unit vector pointing to the right of travel. */
export function rightVec(heading) {
  const h = heading * D2R;
  return { x: Math.cos(h), y: -Math.sin(h) };
}
export function headingOf(v) {
  return ((Math.atan2(v.x, v.y) / D2R) + 360) % 360;
}
export function normHeading(h) {
  return ((h % 360) + 360) % 360;
}

/** Offset a lat/lng by `along` meters in the heading direction and `right` meters to its right. */
export function offsetLL(p, heading, along, right = 0) {
  const f = makeFrame(p.lat, p.lng);
  const d = dirVec(heading);
  const r = rightVec(heading);
  return f.toLL({ x: d.x * along + r.x * right, y: d.y * along + r.y * right });
}

/** Corners of a rectangle centered on p, `length` along heading, `width` across. */
export function boxCorners(p, heading, length, width) {
  return [
    offsetLL(p, heading, length / 2, -width / 2),
    offsetLL(p, heading, length / 2, width / 2),
    offsetLL(p, heading, -length / 2, width / 2),
    offsetLL(p, heading, -length / 2, -width / 2),
  ];
}

/** Centripetal Catmull-Rom spline through points (in XY), sampled every ~`step` meters. */
export function smoothXY(pts, step = 1) {
  if (pts.length < 3) return pts.slice();
  const out = [pts[0]];
  const ext = [
    { x: 2 * pts[0].x - pts[1].x, y: 2 * pts[0].y - pts[1].y },
    ...pts,
    { x: 2 * pts[pts.length - 1].x - pts[pts.length - 2].x, y: 2 * pts[pts.length - 1].y - pts[pts.length - 2].y },
  ];
  const tj = (ti, a, b) => ti + Math.max(Math.hypot(b.x - a.x, b.y - a.y), 1e-6) ** 0.5;
  for (let i = 1; i < ext.length - 2; i++) {
    const [p0, p1, p2, p3] = [ext[i - 1], ext[i], ext[i + 1], ext[i + 2]];
    const t0 = 0;
    const t1 = tj(t0, p0, p1);
    const t2 = tj(t1, p1, p2);
    const t3 = tj(t2, p2, p3);
    const segLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const n = Math.max(2, Math.ceil(segLen / step));
    for (let k = 1; k <= n; k++) {
      const t = t1 + ((t2 - t1) * k) / n;
      const lerp = (a, b, ta, tb) => ({
        x: ((tb - t) / (tb - ta)) * a.x + ((t - ta) / (tb - ta)) * b.x,
        y: ((tb - t) / (tb - ta)) * a.y + ((t - ta) / (tb - ta)) * b.y,
      });
      const A1 = lerp(p0, p1, t0, t1);
      const A2 = lerp(p1, p2, t1, t2);
      const A3 = lerp(p2, p3, t2, t3);
      const B1 = lerp(A1, A2, t0, t2);
      const B2 = lerp(A2, A3, t1, t3);
      out.push(lerp(B1, B2, t1, t2));
    }
  }
  return out;
}

export function polylineLength(pts) {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return len;
}

/**
 * Nearest point on a polyline (XY) to q.
 * Returns { dist, along, point, heading } where `along` is distance from the polyline start.
 */
export function projectOnPolyline(pts, q) {
  let best = null;
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const L2 = dx * dx + dy * dy;
    const L = Math.sqrt(L2);
    let t = L2 ? ((q.x - a.x) * dx + (q.y - a.y) * dy) / L2 : 0;
    t = Math.max(0, Math.min(1, t));
    const p = { x: a.x + dx * t, y: a.y + dy * t };
    const d = Math.hypot(q.x - p.x, q.y - p.y);
    if (!best || d < best.dist) best = { dist: d, along: acc + L * t, point: p, heading: headingOf({ x: dx, y: dy }) };
    acc += L;
  }
  return best;
}

/** Evenly spaced points along a polyline (XY) with headings, for direction arrows. */
export function samplesAlong(pts, spacing, startAt = spacing / 2) {
  const out = [];
  let acc = 0;
  let next = startAt;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    while (L > 0 && next <= acc + L) {
      const t = (next - acc) / L;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, heading: headingOf({ x: b.x - a.x, y: b.y - a.y }) });
      next += spacing;
    }
    acc += L;
  }
  return out;
}

/** Meters per screen pixel at a latitude and zoom (Web Mercator). */
export function metersPerPixel(lat, zoom) {
  return (40075016.686 * Math.cos(lat * D2R)) / 2 ** (zoom + 8);
}
