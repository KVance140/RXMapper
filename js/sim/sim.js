// Lap-time simulation: a point-mass vehicle on the drawn course path.
//
// Method (standard quasi-steady-state lap simulation):
//  1. Resample the course path every 1 m and estimate curvature.
//  2. Corner speed limit at each point: v = sqrt(grip * g * R), capped at top speed.
//  3. Forward pass: accelerate as hard as power/traction allow (friction ellipse).
//  4. Backward pass: brake early enough to make every corner (friction ellipse).
//  5. Time = sum of ds / v. Timing runs from the start lights to the finish lights,
//     with the car launching from rest at the start gate.
import { projectOnPolyline, polylineLength } from '../course/geometry.js?v=202611300002';
import { analyze, timingLights } from '../course/elements.js?v=202611300002';

const G = 9.81;
const HP_W = 745.7;
const LB_KG = 0.45359237;
const RHO = 1.2; // air density, kg/m^3

// Generic vehicle classes for grassroots rallycross on dirt. All editable in the UI.
export const PRESETS = {
  stock_fwd: { label: 'Stock FWD compact', hp: 130, weightLb: 2800, grip: 0.65, brake: 0.65, launch: 0.35, topMph: 90, cda: 0.65 },
  stock_awd: { label: 'Stock AWD wagon/hatch', hp: 170, weightLb: 3300, grip: 0.68, brake: 0.65, launch: 0.5, topMph: 95, cda: 0.75 },
  prepared_awd: { label: 'Prepared AWD turbo', hp: 260, weightLb: 3200, grip: 0.75, brake: 0.72, launch: 0.6, topMph: 105, cda: 0.75 },
  modified_rwd: { label: 'Modified RWD', hp: 220, weightLb: 2500, grip: 0.72, brake: 0.72, launch: 0.45, topMph: 105, cda: 0.65 },
  truck: { label: 'Stock pickup / SUV', hp: 280, weightLb: 4600, grip: 0.58, brake: 0.6, launch: 0.4, topMph: 90, cda: 1.1 },
};

// Surface multipliers on grip, braking, and launch traction.
export const SURFACES = {
  dirt: { label: 'Dry packed dirt', k: 1.0 },
  gravel: { label: 'Loose gravel', k: 0.85 },
  grass: { label: 'Dry grass', k: 0.8 },
  wet_grass: { label: 'Wet grass', k: 0.62 },
  mud: { label: 'Mud', k: 0.5 },
};

/** Resample an XY polyline at fixed spacing. */
function resample(pts, ds) {
  const out = [pts[0]];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    let t = ds - carry;
    while (t <= L) {
      out.push({ x: a.x + ((b.x - a.x) * t) / L, y: a.y + ((b.y - a.y) * t) / L });
      t += ds;
    }
    carry = L - (t - ds);
  }
  const last = pts[pts.length - 1];
  const tail = out[out.length - 1];
  if (Math.hypot(last.x - tail.x, last.y - tail.y) > ds * 0.3) out.push(last);
  return out;
}

/** Curvature (1/m) at each resampled point, from heading change over a short window, smoothed. */
function curvature(p, ds, w = 3) {
  const n = p.length;
  const head = [];
  for (let i = 0; i < n - 1; i++) head.push(Math.atan2(p[i + 1].y - p[i].y, p[i + 1].x - p[i].x));
  head.push(head[head.length - 1]);
  const k = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - w);
    const b = Math.min(n - 1, i + w);
    if (b === a) continue;
    let d = head[b] - head[a];
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    k[i] = Math.abs(d) / ((b - a) * ds);
  }
  // Smooth with a moving average.
  const s = new Array(n).fill(0);
  const m = 3;
  for (let i = 0; i < n; i++) {
    let sum = 0; let c = 0;
    for (let j = Math.max(0, i - m); j <= Math.min(n - 1, i + m); j++) { sum += k[j]; c++; }
    s[i] = sum / c;
  }
  return s;
}

/**
 * Run the simulation.
 * vehicle: { hp, weightLb, grip, brake, launch, topMph, cda }  surface: key of SURFACES
 * Returns { ok, error?, time, distance, avgSpeed, topSpeed, minCornerSpeed, samples: [{s, v, t, x, y}], startS, finishS, timedFromStartLights }
 */
export function simulate(elements, origin, vehicle, surfaceKey = 'dirt') {
  const info = analyze(elements, origin);
  if (info.pathXY.length < 2 || info.length < 10) return { ok: false, error: 'Draw the course path in Course Setup first (at least 10 m long).' };

  const ds = 1;
  const p = resample(info.pathXY, ds);
  const n = p.length;
  const sAt = (i) => i * ds;
  const kappa = curvature(p, ds);

  const surf = (SURFACES[surfaceKey] || SURFACES.dirt).k;
  const mass = vehicle.weightLb * LB_KG + 80; // + driver
  const power = vehicle.hp * HP_W * 0.85; // drivetrain losses
  const grip = vehicle.grip * surf * G;
  const brake = vehicle.brake * surf * G;
  const launch = Math.min(vehicle.launch * surf, vehicle.grip * surf) * G;
  const vmax = vehicle.topMph * 0.44704;
  const cda = vehicle.cda ?? 0.7;
  const roll = 0.025 * G; // rolling resistance on dirt
  const drag = (v) => (0.5 * RHO * cda * v * v) / mass + roll;

  // Where timing starts and ends along the path.
  const start = elements.find((e) => e.type === 'start');
  const finish = elements.find((e) => e.type === 'finish');
  const proj = (ll) => projectOnPolyline(p, info.frame.toXY(ll)).along;
  let launchS = 0;
  let timeStartS = 0;
  let timeEndS = sAt(n - 1);
  let timedFromStartLights = false;
  if (start) {
    launchS = proj(start);
    timeStartS = proj(timingLights(start).center);
    if (timeStartS < launchS) timeStartS = launchS;
    timedFromStartLights = true;
  }
  if (finish) {
    const fl = proj(timingLights(finish).center);
    if (fl > timeStartS + 10) timeEndS = fl;
  }
  if (timeEndS - timeStartS < 10) return { ok: false, error: 'The start and finish are too close together along the path. Check that the path runs from start to finish in driving order.' };

  const i0 = Math.max(0, Math.floor(launchS / ds));
  const i1 = Math.min(n - 1, Math.ceil(timeEndS / ds) + 1);

  // Corner limits
  const vlim = new Array(n);
  for (let i = 0; i < n; i++) {
    const R = kappa[i] > 1e-4 ? 1 / kappa[i] : Infinity;
    vlim[i] = Math.min(vmax, Math.sqrt(grip * Math.max(R, 2)));
  }

  // Friction ellipse: longitudinal capacity left after cornering.
  const ellipse = (v, i) => {
    const lat = v * v * kappa[i];
    const r = Math.min(1, lat / grip);
    return Math.sqrt(Math.max(0, 1 - r * r));
  };

  // Forward pass (acceleration), from rest at the launch point.
  const v = new Array(n).fill(0);
  v[i0] = 0;
  for (let i = i0; i < i1; i++) {
    const vi = Math.max(v[i], 0.5);
    const tractionA = launch * ellipse(vi, i);
    const powerA = power / (mass * vi);
    const a = Math.min(tractionA, powerA) - drag(vi);
    const next = Math.sqrt(Math.max(0, v[i] * v[i] + 2 * Math.max(a, 0) * ds));
    v[i + 1] = Math.min(next, vlim[i + 1]);
  }
  // Backward pass (braking)
  for (let i = i1; i > i0; i--) {
    const vi = v[i];
    const a = brake * ellipse(vi, i) + drag(vi);
    const prev = Math.sqrt(vi * vi + 2 * a * ds);
    if (prev < v[i - 1]) v[i - 1] = prev;
  }

  // Integrate time
  const samples = [];
  let t = 0;
  let tStart = null;
  let tEnd = null;
  for (let i = i0; i <= i1; i++) {
    if (i > i0) {
      const vAvg = (v[i] + v[i - 1]) / 2;
      t += ds / Math.max(vAvg, 0.3);
    }
    const s = sAt(i);
    if (tStart === null && s >= timeStartS) tStart = t;
    if (tEnd === null && s >= timeEndS) tEnd = t;
    samples.push({ s, v: v[i], t, x: p[i].x, y: p[i].y, i });
  }
  if (tStart === null) tStart = 0;
  if (tEnd === null) tEnd = t;

  const timed = samples.filter((q) => q.s >= timeStartS && q.s <= timeEndS);
  const topSpeed = Math.max(...timed.map((q) => q.v));
  // Slowest point in a real corner (radius under 60 m)
  const cornerPts = timed.filter((q) => kappa[q.i] > 1 / 60);
  const minCornerSpeed = cornerPts.length ? Math.min(...cornerPts.map((q) => q.v)) : null;
  const distance = timeEndS - timeStartS;
  const time = tEnd - tStart;

  return {
    ok: true,
    time,
    distance,
    avgSpeed: distance / time,
    topSpeed,
    minCornerSpeed,
    samples,
    tStart,
    tEnd,
    timeStartS,
    timeEndS,
    timedFromStartLights,
    hasFinish: !!finish,
    frame: info.frame,
    pathLength: polylineLength(p),
  };
}
