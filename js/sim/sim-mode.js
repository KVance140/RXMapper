// Simulation mode: pick a vehicle and surface, estimate the run time, and play it back on the map.
/* global L */
import { el, clear, toast } from '../lib/dom.js?v=202611300053';
import { getUnits, onUnitsChange, formatLength } from '../lib/units.js?v=202611300053';
import { TYPES, migrateElements, cloneElements } from '../course/elements.js?v=202611300053';
import { boundsCenter } from '../lib/geo.js?v=202611300053';
import { PRESETS, SURFACES, simulate } from './sim.js?v=202611300053';

const KEY = 'rxm.sim.settings';
const MPH = 2.236936;
const KMH = 3.6;

function load() {
  const d = { preset: 'stock_fwd', surface: 'dirt', vehicle: { ...PRESETS.stock_fwd } };
  try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); return s ? { ...d, ...s, vehicle: { ...d.vehicle, ...s.vehicle } } : d; } catch { return d; }
}
function save(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage blocked */ } }

const speedText = (ms) => (getUnits() === 'imperial' ? `${(ms * MPH).toFixed(1)} mph` : `${(ms * KMH).toFixed(1)} km/h`);
const fmtTime = (t) => {
  if (!Number.isFinite(t)) return '-';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return m ? `${m}:${s.toFixed(2).padStart(5, '0')}` : `${s.toFixed(2)} s`;
};

/** Color for a speed fraction 0..1: red (slow) -> yellow -> green (fast). */
function speedColor(f) {
  const stops = [[229, 72, 77], [255, 210, 63], [70, 167, 88]];
  const x = Math.max(0, Math.min(1, f)) * 2;
  const i = Math.min(1, Math.floor(x));
  const t = x - i;
  const c = stops[i].map((a, k) => Math.round(a + (stops[i + 1][k] - a) * t));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

const CAR_SVG = '<svg viewBox="0 0 20 36" width="16" height="29" aria-hidden="true">'
  + '<rect x="1" y="1" width="18" height="34" rx="6" fill="#f26b1d" stroke="#111" stroke-width="1.5"/>'
  + '<path d="M4 10 Q10 6 16 10 L15 14 H5 Z" fill="#1b1d21"/>'
  + '<path d="M5 26 H15 L16 30 Q10 32 4 30 Z" fill="#1b1d21"/>'
  + '<rect x="4" y="15" width="12" height="10" rx="2" fill="#ff9a5c"/>'
  + '<rect x="3" y="2.5" width="4" height="2" rx="1" fill="#fff6d0"/><rect x="13" y="2.5" width="4" height="2" rx="1" fill="#fff6d0"/>'
  + '</svg>';

export function createSimMode({ map, store, sidebar, panel, hooks }) {
  const lmap = map.leaflet;
  const layer = L.layerGroup();
  const S = { active: false, venue: null, courses: [], course: null, elements: [], settings: load(), result: null, compare: null, anim: null, car: null, playT: 0, rate: 4 };

  async function enter(venue, { courseId = null } = {}) {
    S.active = true;
    S.venue = venue;
    layer.addTo(lmap);
    try { S.courses = await store.listCourses(venue.id); } catch (e) { toast(e.message, { error: true }); S.courses = []; }
    setCourse(S.courses.find((c) => c.id === courseId) || S.courses[0] || null);
  }

  function exit() {
    stop();
    S.active = false;
    layer.clearLayers();
    layer.remove();
  }

  function setCourse(course) {
    stop();
    S.course = course;
    S.elements = course ? migrateElements(cloneElements(course.elements)) : [];
    hooks.onCourseChange?.(course?.id || null);
    S.result = null;
    S.compare = null;
    run(false);
    if (S.venue) map.fitBounds(S.venue.bounds, false);
  }

  // ---------- Simulation ----------
  function origin() { return boundsCenter(S.venue.bounds); }

  function run(showToast = true) {
    stop();
    if (!S.course) { S.result = null; renderAll(); return; }
    const r = simulate(S.elements, origin(), S.settings.vehicle, S.settings.surface);
    S.result = r;
    S.playT = r.ok ? r.tStart : 0;
    if (!r.ok && showToast) toast(r.error, { error: true });
    renderAll();
  }

  function runCompare() {
    const rows = [];
    for (const [key, v] of Object.entries(PRESETS)) {
      const r = simulate(S.elements, origin(), v, S.settings.surface);
      if (r.ok) rows.push({ key, label: v.label, time: r.time, avg: r.avgSpeed, top: r.topSpeed });
    }
    const mine = S.result?.ok ? { key: 'current', label: 'Your settings', time: S.result.time, avg: S.result.avgSpeed, top: S.result.topSpeed } : null;
    S.compare = [...rows, ...(mine ? [mine] : [])].sort((a, b) => a.time - b.time);
    renderPanel();
  }

  // ---------- Map ----------
  function drawMap() {
    layer.clearLayers();
    if (!S.active || !S.venue) return;
    const b = S.venue.bounds;
    L.rectangle([[b.south, b.west], [b.north, b.east]], { color: '#c9ccd1', weight: 1.5, dashArray: '6 6', fill: false, interactive: false }).addTo(layer);
    for (const e of S.elements) {
      const k = TYPES[e.type]?.kind;
      if (k === 'gate' || k === 'point') {
        const color = e.type === 'start' ? '#46a758' : e.type === 'finish' ? '#ffffff' : '#f26b1d';
        L.circleMarker([e.lat, e.lng], { radius: e.type === 'start' || e.type === 'finish' ? 6 : 3, color, weight: 2, fillOpacity: 1, interactive: false }).addTo(layer);
      }
    }
    const r = S.result;
    if (!r?.ok) return;
    const timed = r.samples;
    const vmin = Math.min(...timed.filter((q) => q.s >= r.timeStartS).map((q) => q.v));
    const vmax = Math.max(...timed.map((q) => q.v));
    const chunk = 4;
    for (let i = 0; i < timed.length - 1; i += chunk) {
      const seg = timed.slice(i, i + chunk + 1).map((q) => { const ll = r.frame.toLL(q); return [ll.lat, ll.lng]; });
      const f = (timed[i].v - vmin) / Math.max(0.1, vmax - vmin);
      L.polyline(seg, { color: speedColor(f), weight: 6, opacity: 0.95, interactive: false, lineCap: 'butt' }).addTo(layer);
    }
    // Slowest corner marker
    S.car = L.marker([0, 0], {
      icon: L.divIcon({ className: 'sim-car-wrap', html: `<div class="sim-car">${CAR_SVG}</div><div class="sim-speed"></div>`, iconSize: [0, 0], iconAnchor: [0, 0] }),
      interactive: false, zIndexOffset: 2000,
    }).addTo(layer);
    placeCar(S.playT);
  }

  function sampleAt(t) {
    const s = S.result.samples;
    let lo = 0; let hi = s.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (s[mid].t <= t) lo = mid; else hi = mid; }
    const a = s[lo]; const b = s[hi];
    const f = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
    // Heading over a few meters around the car, so the icon turns smoothly.
    const p0 = s[Math.max(0, lo - 2)]; const p1 = s[Math.min(s.length - 1, hi + 2)];
    const heading = (Math.atan2(p1.x - p0.x, p1.y - p0.y) * 180) / Math.PI;
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, v: a.v + (b.v - a.v) * f, s: a.s + (b.s - a.s) * f, heading };
  }

  function placeCar(t) {
    if (!S.car || !S.result?.ok) return;
    const q = sampleAt(t);
    const ll = S.result.frame.toLL(q);
    S.car.setLatLng([ll.lat, ll.lng]);
    const node = S.car.getElement();
    if (node) {
      const body = node.querySelector('.sim-car');
      if (body) body.style.transform = `translate(-50%, -50%) rotate(${q.heading}deg)`;
      const tag = node.querySelector('.sim-speed');
      if (tag) { tag.hidden = S.settings.showSpeed === false; tag.textContent = speedText(q.v); }
    }
    const clock = document.getElementById('sim-clock');
    if (clock) {
      const timing = Math.max(0, Math.min(t, S.result.tEnd) - S.result.tStart);
      clock.textContent = `${fmtTime(t < S.result.tStart ? 0 : timing)} · ${speedText(q.v)}`;
    }
    drawChart(q.s);
  }

  // ---------- Playback ----------
  function play() {
    if (!S.result?.ok) return;
    if (S.playT >= S.result.tEnd) S.playT = 0;
    let last = performance.now();
    const step = (now) => {
      S.playT += ((now - last) / 1000) * S.rate;
      last = now;
      if (S.playT >= S.result.tEnd) { S.playT = S.result.tEnd; placeCar(S.playT); stop(); return; }
      placeCar(S.playT);
      S.anim = requestAnimationFrame(step);
    };
    S.anim = requestAnimationFrame(step);
    updatePlayButton();
  }
  function stop() {
    if (S.anim) cancelAnimationFrame(S.anim);
    S.anim = null;
    updatePlayButton();
  }
  function updatePlayButton() {
    const b = document.getElementById('sim-play');
    if (b) b.textContent = S.anim ? 'Pause' : (S.result?.ok && S.playT >= S.result.tEnd ? 'Replay' : 'Play run');
  }

  // ---------- Chart ----------
  function drawChart(cursorS = null) {
    const c = document.getElementById('sim-chart');
    if (!c || !S.result?.ok) return;
    const r = S.result;
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth; const H = 150;
    c.width = W * dpr; c.height = H * dpr;
    const ctx = c.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, W, H);
    const pad = { l: 34, r: 8, t: 8, b: 20 };
    const pts = r.samples;
    const s0 = pts[0].s; const s1 = pts[pts.length - 1].s;
    const conv = getUnits() === 'imperial' ? MPH : KMH;
    const vTop = Math.ceil((Math.max(...pts.map((q) => q.v)) * conv) / 10) * 10 || 10;
    const X = (s) => pad.l + ((s - s0) / (s1 - s0 || 1)) * (W - pad.l - pad.r);
    const Y = (v) => H - pad.b - ((v * conv) / vTop) * (H - pad.t - pad.b);
    ctx.font = '10px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#7b8088';
    ctx.strokeStyle = '#3a3d43';
    ctx.lineWidth = 1;
    for (let g = 0; g <= vTop; g += vTop / 4) {
      const y = Y(g / conv);
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(W - pad.r, y); ctx.stroke();
      ctx.fillText(String(Math.round(g)), 4, y + 3);
    }
    ctx.fillText(getUnits() === 'imperial' ? 'mph' : 'km/h', 4, H - 6);
    // Timed section shading
    ctx.fillStyle = 'rgba(242,107,29,.08)';
    ctx.fillRect(X(r.timeStartS), pad.t, X(r.timeEndS) - X(r.timeStartS), H - pad.t - pad.b);
    ctx.beginPath();
    pts.forEach((q, i) => (i ? ctx.lineTo(X(q.s), Y(q.v)) : ctx.moveTo(X(q.s), Y(q.v))));
    ctx.strokeStyle = '#f26b1d';
    ctx.lineWidth = 2;
    ctx.stroke();
    if (cursorS !== null) {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(X(cursorS), pad.t); ctx.lineTo(X(cursorS), H - pad.b); ctx.stroke();
    }
    ctx.fillStyle = '#7b8088';
    ctx.textAlign = 'right';
    ctx.fillText(formatLength(s1 - s0), W - pad.r, H - 6);
    ctx.textAlign = 'left';
  }

  // ---------- UI ----------
  function renderAll() { drawMap(); renderSidebar(); renderPanel(); }

  function numField(label, value, unit, onCommit, { step = 1, min = 0, max = 100000 } = {}) {
    const input = el('input', { type: 'number', step, min, max, value });
    input.addEventListener('change', () => {
      const v = parseFloat(input.value);
      if (!Number.isFinite(v) || v < min || v > max) { input.value = value; return; }
      onCommit(v);
    });
    return el('label', { class: 'field sim-field' }, el('span', {}, `${label}${unit ? ` (${unit})` : ''}`), input);
  }

  function setVehicle(patch) {
    S.settings.vehicle = { ...S.settings.vehicle, ...patch };
    S.settings.preset = 'custom';
    save(S.settings);
    run(false);
  }

  function renderSidebar() {
    if (!S.active) return;
    clear(sidebar);
    const st = S.settings;
    const v = st.vehicle;
    const imperial = getUnits() === 'imperial';
    sidebar.append(el('div', { class: 'side-head' },
      el('button', { class: 'link-btn', style: 'text-align:left', onclick: () => hooks.requestMode('location') }, '‹ ', S.venue.name || 'Venue')));
    const body = el('div', { class: 'side-scroll' });

    const csel = el('select', { 'aria-label': 'Course' },
      S.courses.length ? null : el('option', { value: '' }, 'No courses yet'),
      S.courses.map((c) => el('option', { value: c.id, selected: c.id === S.course?.id }, c.name)));
    csel.addEventListener('change', () => setCourse(S.courses.find((c) => c.id === csel.value) || null));
    body.append(el('div', { class: 'tool-group' }, 'Course'), csel);

    const psel = el('select', { 'aria-label': 'Vehicle' },
      Object.entries(PRESETS).map(([k, p]) => el('option', { value: k, selected: k === st.preset }, p.label)),
      el('option', { value: 'custom', selected: st.preset === 'custom' }, 'Custom (edited)'));
    psel.addEventListener('change', () => {
      if (psel.value === 'custom') return;
      st.preset = psel.value;
      st.vehicle = { ...PRESETS[psel.value] };
      save(st);
      run(false);
    });
    body.append(el('div', { class: 'tool-group' }, 'Vehicle'), psel);

    const grid = el('div', { class: 'sim-grid' },
      numField('Power', imperial ? v.hp : Math.round(v.hp * 0.7457), imperial ? 'hp' : 'kW', (x) => setVehicle({ hp: imperial ? x : x / 0.7457 }), { min: 20, max: 2000 }),
      numField('Weight', imperial ? v.weightLb : Math.round(v.weightLb * 0.45359), imperial ? 'lb' : 'kg', (x) => setVehicle({ weightLb: imperial ? x : x / 0.45359 }), { step: 10, min: 500, max: 12000 }),
      numField('Cornering grip', v.grip, 'g', (x) => setVehicle({ grip: x }), { step: 0.01, min: 0.2, max: 2 }),
      numField('Braking', v.brake, 'g', (x) => setVehicle({ brake: x }), { step: 0.01, min: 0.2, max: 2 }),
      numField('Launch traction', v.launch, 'g', (x) => setVehicle({ launch: x }), { step: 0.01, min: 0.1, max: 2 }),
      numField('Top speed', imperial ? v.topMph : Math.round(v.topMph * 1.609), imperial ? 'mph' : 'km/h', (x) => setVehicle({ topMph: imperial ? x : x / 1.609 }), { min: 20, max: 250 }),
    );
    body.append(grid);

    const ssel = el('select', { 'aria-label': 'Surface' }, Object.entries(SURFACES).map(([k, s]) => el('option', { value: k, selected: k === st.surface }, s.label)));
    ssel.addEventListener('change', () => { st.surface = ssel.value; save(st); S.compare = null; run(false); });
    body.append(el('div', { class: 'tool-group' }, 'Surface'), ssel);
    body.append(el('p', { class: 'faint', style: 'margin-top:12px' }, 'Grip values are on dry packed dirt; the surface scales them. A typical street tire on dirt is about 0.6–0.75 g.'));
    sidebar.append(body);
  }

  function renderPanel() {
    if (!S.active) return;
    clear(panel);
    panel.hidden = false;
    const r = S.result;
    if (!S.course) {
      panel.append(el('div', { class: 'panel-section' }, el('h2', { style: 'margin:0 0 8px;font-size:18px' }, 'Simulation'),
        el('p', { class: 'muted', style: 'margin:0' }, 'This venue has no courses yet. Create one in Course Setup and draw its path.')));
      return;
    }
    if (!r?.ok) {
      panel.append(el('div', { class: 'panel-section' }, el('h2', { style: 'margin:0 0 8px;font-size:18px' }, 'Simulation'),
        el('div', { class: 'notice notice-muted', style: 'margin:0' }, r?.error || 'Run the simulation to see results.')));
      return;
    }
    const stat = (k, v) => el('div', { class: 'stat' }, el('div', { class: 'k' }, k), el('div', { class: 'v' }, v));
    panel.append(
      el('div', { class: 'panel-section' },
        el('h3', {}, 'Estimated run time'),
        el('div', { class: 'sim-time' }, fmtTime(r.time)),
        el('div', { class: 'faint', style: 'margin-bottom:12px' },
          r.timedFromStartLights ? `Standing start at the start gate, timed from the start lights to the ${r.hasFinish ? 'finish lights' : 'end of the path'}.` : 'No start gate placed, so this is timed from rest along the whole path.'),
        el('div', { class: 'stat-grid' },
          stat('Timed distance', formatLength(r.distance)),
          stat('Average speed', speedText(r.avgSpeed)),
          stat('Top speed', speedText(r.topSpeed)),
          stat('Slowest corner', r.minCornerSpeed !== null ? speedText(r.minCornerSpeed) : '-'))),
      el('div', { class: 'panel-section' },
        el('h3', {}, 'Speed along the course'),
        el('canvas', { id: 'sim-chart', class: 'sim-chart' }),
        el('div', { class: 'sim-legend' }, el('span', {}, 'Slow'), el('span', { class: 'ramp' }), el('span', {}, 'Fast')),
        el('div', { class: 'row', style: 'margin-top:12px' },
          el('button', { class: 'btn btn-primary', id: 'sim-play', onclick: () => (S.anim ? stop() : play()) }, 'Play run'),
          el('select', { 'aria-label': 'Playback speed', onchange: (e) => { S.rate = parseFloat(e.target.value); } },
            [1, 2, 4, 8].map((x) => el('option', { value: x, selected: x === S.rate }, `${x}× speed`)))),
        el('label', { class: 'check', style: 'margin-top:10px' },
          el('input', { type: 'checkbox', checked: S.settings.showSpeed !== false, onchange: (e) => { S.settings.showSpeed = e.target.checked; save(S.settings); placeCar(S.playT); } }),
          ' Show speed next to the car'),
        el('div', { class: 'faint', id: 'sim-clock', style: 'margin-top:8px' }, '')),
      el('div', { class: 'panel-section' },
        el('h3', {}, 'Compare vehicles', el('button', { class: 'btn btn-small', onclick: runCompare }, S.compare ? 'Refresh' : 'Compare')),
        S.compare ? el('table', { class: 'users sim-table' },
          el('thead', {}, el('tr', {}, el('th', {}, 'Vehicle'), el('th', {}, 'Time'), el('th', {}, 'Avg'))),
          el('tbody', {}, S.compare.map((row) => el('tr', { class: row.key === 'current' ? 'mine' : '' },
            el('td', {}, row.label), el('td', {}, fmtTime(row.time)), el('td', {}, speedText(row.avg))))))
          : el('p', { class: 'faint', style: 'margin:0' }, `Runs every vehicle class on ${SURFACES[S.settings.surface].label.toLowerCase()}.`)),
      el('div', { class: 'panel-section' },
        el('p', { class: 'faint', style: 'margin:0' }, 'This is an estimate for planning: an ideal driver on the drawn line, with no wheelspin, slides, or traffic. Real runs are usually a little slower. Use it to compare layouts and check that a course is in your target time range.')),
    );
    requestAnimationFrame(() => { drawChart(null); placeCar(S.playT); updatePlayButton(); });
  }

  onUnitsChange(() => { if (S.active) renderAll(); });

  return { enter, exit, get courseId() { return S.course?.id || null; } };
}
