// Export renderer: draws satellite tiles, course elements, and overlays onto a canvas.
// Everything is drawn from data (not screenshotted), so output is sharp at any size.
import { REGIONS, regionLabel, eventLabel } from '../lib/regions.js?v=202611300148';
import { CONE_BASE, TYPES, analyze, timingLights, trailerLabel } from '../course/elements.js?v=202611300148';
import { boxCorners, offsetLL, samplesAlong } from '../course/geometry.js?v=202611300148';
import { getUnits, formatLength } from '../lib/units.js?v=202611300148';

const TILE = 256;
const IMAGERY = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile';
const LABELS = [
  'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile',
  'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile',
];
export const ATTRIBUTION = 'Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community';
const MAX_NATIVE_ZOOM = 19;
const MAX_TILES = 420;

export const LAYERS = [
  { key: 'imagery', label: 'Satellite imagery', group: 'Map', default: true },
  { key: 'grayscale', label: 'Grayscale imagery', group: 'Map', default: false, parent: 'imagery' },
  { key: 'labels', label: 'Road & place labels', group: 'Map', default: false },
  { key: 'boundary', label: 'Venue boundary', group: 'Map', default: false },
  { key: 'path', label: 'Course path', group: 'Course', default: true },
  { key: 'arrows', label: 'Direction arrows', group: 'Course', default: true, parent: 'path' },
  { key: 'cones', label: 'Cones, pointers & gates', group: 'Course', default: true },
  { key: 'startfinish', label: 'Start / Finish', group: 'Course', default: true },
  { key: 'lights', label: 'Timing lights', group: 'Course', default: true, parent: 'startfinish' },
  { key: 'stations', label: 'Corner stations', group: 'Course', default: true },
  { key: 'trailers', label: 'Trailers', group: 'Facilities', default: true },
  { key: 'zones', label: 'Parking & grid', group: 'Facilities', default: true },
  { key: 'restricted', label: 'Restricted zones', group: 'Facilities', default: true },
  { key: 'custom', label: 'Custom markers', group: 'Facilities', default: true },
  { key: 'north', label: 'North arrow', group: 'Extras', default: true },
  { key: 'scale', label: 'Scale bar', group: 'Extras', default: true },
];

export const INFO_FIELDS = [
  { key: 'name', label: 'Venue name', default: true },
  { key: 'address', label: 'Address', default: true },
  { key: 'course', label: 'Course name', default: false },
  { key: 'region', label: 'SCCA region', default: false },
  { key: 'events', label: 'Event type', default: false },
  { key: 'stats', label: 'Course length & cone count', default: false },
  { key: 'contact', label: 'Contact', default: false },
  { key: 'notes', label: 'Venue notes', default: false },
  { key: 'courseNotes', label: 'Course notes', default: false },
];

const LAYER_OF = {
  path: 'path', cone: 'cones', pointer: 'cones', gate: 'cones', start: 'startfinish', finish: 'startfinish',
  trailer: 'trailers', parking: 'zones', grid: 'zones', restricted: 'restricted', station: 'stations', custom: 'custom',
};

// ---------- Web Mercator ----------
export function mercX(lng) { return (lng + 180) / 360; }
export function mercY(lat) {
  const s = Math.sin((lat * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
}
function lngFromX(x) { return x * 360 - 180; }
function latFromY(y) { return (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI; }

// ---------- Tiles ----------
const tileCache = new Map();
function loadImage(url) {
  if (!tileCache.has(url)) {
    tileCache.set(url, new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => { tileCache.delete(url); resolve(null); };
      img.src = url;
    }));
  }
  return tileCache.get(url);
}

async function drawTiles(ctx, base, view, mapW, ox, oy) {
  // Pick the lowest zoom whose tiles cover the frame at >= 1 tile px per output px.
  const spanX = view.x1 - view.x0;
  let z = Math.ceil(Math.log2(mapW / (spanX * TILE)));
  z = Math.max(0, Math.min(MAX_NATIVE_ZOOM, z));
  const count = (zz) => {
    const n = 2 ** zz;
    return (Math.floor(view.x1 * n) - Math.floor(view.x0 * n) + 1) * (Math.floor(view.y1 * n) - Math.floor(view.y0 * n) + 1);
  };
  while (z > 0 && count(z) > MAX_TILES) z--;
  const n = 2 ** z;
  const tx0 = Math.floor(view.x0 * n);
  const tx1 = Math.floor(view.x1 * n);
  const ty0 = Math.floor(view.y0 * n);
  const ty1 = Math.floor(view.y1 * n);
  const scale = mapW / (spanX * n * TILE); // output px per tile px
  const jobs = [];
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const x = ox + (tx / n - view.x0) * n * TILE * scale;
      const y = oy + (ty / n - view.y0) * n * TILE * scale;
      const size = TILE * scale;
      jobs.push(loadImage(`${base}/${z}/${ty}/${tx}`).then((img) => ({ img, x, y, size })));
    }
  }
  const tiles = await Promise.all(jobs);
  let missing = 0;
  for (const t of tiles) {
    if (!t.img) { missing++; continue; }
    // Overdraw by half a pixel to hide seams.
    ctx.drawImage(t.img, Math.floor(t.x), Math.floor(t.y), Math.ceil(t.size) + 1, Math.ceil(t.size) + 1);
  }
  return { zoom: z, missing };
}

/** Convert the map area to grayscale, slightly darkened so course colors pop. */
function grayscale(ctx, area) {
  const x = Math.round(area.x); const y = Math.round(area.y);
  const w = Math.round(area.w); const h = Math.round(area.h);
  const img = ctx.getImageData(x, y, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const l = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) * 0.85;
    d[i] = l; d[i + 1] = l; d[i + 2] = l;
  }
  ctx.putImageData(img, x, y);
}

// ---------- Text helpers ----------
const FONT = 'Inter, "Segoe UI", system-ui, sans-serif';
function wrap(ctx, text, maxW) {
  const lines = [];
  for (const para of String(text).split(/\n/)) {
    const words = para.split(/\s+/).filter(Boolean);
    let line = '';
    for (const w of words) {
      const t = line ? `${line} ${w}` : w;
      if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t;
    }
    lines.push(line);
  }
  return lines;
}
function outlinedText(ctx, text, x, y, u, color = '#fff') {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(0,0,0,.9)';
  ctx.lineWidth = 3 * u;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ---------- Info box ----------
/** Builds the info box lines. Returns [{ text, kind }] where kind is title|sub|body|meta. */
function infoLines(venue, course, info, fields) {
  const out = [];
  if (fields.name && venue.name) out.push({ text: venue.name, kind: 'title' });
  if (fields.course && course?.name) out.push({ text: course.name, kind: 'sub' });
  if (fields.address && venue.address) out.push({ text: venue.address, kind: 'body' });
  const tags = [];
  if (fields.region && venue.region != null && REGIONS[venue.region]) tags.push(`SCCA ${regionLabel(venue.region)}`);
  if (fields.events) {
    const ev = course?.eventTypes?.length ? course.eventTypes : (venue.eventTypes || []);
    if (ev.length) tags.push(ev.map(eventLabel).join(' & '));
  }
  if (tags.length) out.push({ text: tags.join(' · '), kind: 'meta' });
  if (fields.stats && course) {
    const parts = [];
    if (info.length) parts.push(`Course ${formatLength(info.length)}`);
    parts.push(`${info.counts.totalCones} cones`);
    if (info.counts.stations) parts.push(`${info.counts.stations} corner stations`);
    out.push({ text: parts.join(' · '), kind: 'meta' });
  }
  if (fields.contact) {
    const c = venue.contact || {};
    const t = [c.name, c.phone, c.email].filter(Boolean).join(' · ');
    if (t) out.push({ text: `Contact: ${t}`, kind: 'body' });
  }
  if (fields.notes && venue.notes) out.push({ text: venue.notes, kind: 'body' });
  if (fields.courseNotes && course?.notes) out.push({ text: course.notes, kind: 'body' });
  return out;
}

const STYLE = {
  title: (u) => ({ font: `700 ${22 * u}px ${FONT}`, lh: 28 * u, color: '#ffffff' }),
  sub: (u) => ({ font: `600 ${16 * u}px ${FONT}`, lh: 22 * u, color: '#f26b1d' }),
  body: (u) => ({ font: `400 ${14 * u}px ${FONT}`, lh: 19 * u, color: '#e3e5e8' }),
  meta: (u) => ({ font: `500 ${13 * u}px ${FONT}`, lh: 18 * u, color: '#b9bdc4' }),
};

/** Lay out info box text for a given width. Returns { rows, height }. */
function layoutInfo(ctx, lines, maxTextW, u) {
  const rows = [];
  let h = 0;
  for (const l of lines) {
    const st = STYLE[l.kind](u);
    ctx.font = st.font;
    let wrapped = wrap(ctx, l.text, maxTextW);
    if (wrapped.length > 6) wrapped = [...wrapped.slice(0, 5), `${wrapped[5]}…`];
    for (const w of wrapped) { rows.push({ text: w, ...st }); h += st.lh; }
  }
  return { rows, height: h };
}

/**
 * Output layout: canvas size, map area, and info placement.
 * opts: { width, height, infoPos, ... } where infoPos is tl|tr|bl|br|above|below|none.
 */
export function computeLayout(opts, venue, course, elements) {
  const W = opts.width;
  const H = opts.height;
  const u = Math.max(W, H) / 1000;
  const info = analyze(elements || [], { lat: (venue.bounds.north + venue.bounds.south) / 2, lng: (venue.bounds.east + venue.bounds.west) / 2 });
  const lines = opts.infoPos === 'none' ? [] : infoLines(venue, course, info, opts.fields);
  const measure = document.createElement('canvas').getContext('2d');
  const pad = 16 * u;
  let infoBox = null;
  let map = { x: 0, y: 0, w: W, h: H };
  if (lines.length) {
    if (opts.infoPos === 'above' || opts.infoPos === 'below') {
      const lay = layoutInfo(measure, lines, W - 2 * pad - 6 * u, u);
      const bh = Math.ceil(lay.height + 2 * pad);
      infoBox = { x: 0, y: opts.infoPos === 'above' ? 0 : H - bh, w: W, h: bh, rows: lay.rows, band: true };
      map = { x: 0, y: opts.infoPos === 'above' ? bh : 0, w: W, h: H - bh };
    } else {
      const maxW = Math.min(W * 0.46, 420 * u);
      const lay = layoutInfo(measure, lines, maxW - 2 * pad - 6 * u, u);
      measure.font = STYLE.title(u).font;
      const textW = Math.max(...lay.rows.map((r) => { measure.font = r.font; return measure.measureText(r.text).width; }));
      const bw = Math.ceil(Math.min(maxW, textW + 2 * pad + 6 * u));
      const bh = Math.ceil(lay.height + 2 * pad);
      const m = 18 * u;
      const x = opts.infoPos.endsWith('l') ? m : W - bw - m;
      const y = opts.infoPos.startsWith('t') ? m : H - bh - m;
      infoBox = { x, y, w: bw, h: bh, rows: lay.rows, band: false };
    }
  }
  return { W, H, u, map, infoBox, info };
}

function drawInfo(ctx, box, u) {
  if (!box) return;
  ctx.save();
  ctx.fillStyle = box.band ? '#1f2024' : 'rgba(24, 25, 28, 0.9)';
  if (box.band) ctx.fillRect(box.x, box.y, box.w, box.h);
  else { roundRect(ctx, box.x, box.y, box.w, box.h, 10 * u); ctx.fill(); }
  ctx.fillStyle = '#f26b1d';
  if (box.band) ctx.fillRect(box.x, box.y + (box.y === 0 ? box.h - 4 * u : 0), box.w, 4 * u);
  else { roundRect(ctx, box.x, box.y, 6 * u, box.h, 3 * u); ctx.fill(); }
  const pad = 16 * u;
  let y = box.y + pad;
  ctx.textBaseline = 'top';
  for (const r of box.rows) {
    ctx.font = r.font;
    ctx.fillStyle = r.color;
    ctx.fillText(r.text, box.x + pad + 6 * u, y + (r.lh - parseFloat(r.font.split(' ')[1])) / 2);
    y += r.lh;
  }
  ctx.restore();
}

// ---------- Overlays ----------
function niceScale(maxMeters) {
  const imperial = getUnits() === 'imperial';
  const unitM = imperial ? 0.3048 : 1;
  const steps = imperial ? [10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000] : [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000];
  let pick = steps[0];
  for (const s of steps) if (s * unitM <= maxMeters) pick = s;
  const label = imperial ? (pick >= 5280 ? `${pick / 5280} mi` : `${pick} ft`) : (pick >= 1000 ? `${pick / 1000} km` : `${pick} m`);
  return { meters: pick * unitM, label };
}

function drawScale(ctx, x, y, ppm, u, maxPx) {
  const { meters, label } = niceScale(maxPx / ppm);
  const w = meters * ppm;
  ctx.save();
  const h = 8 * u;
  ctx.fillStyle = 'rgba(24,25,28,.8)';
  roundRect(ctx, x - 10 * u, y - 26 * u, w + 20 * u, 40 * u, 6 * u);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.fillRect(x, y, w / 2, h);
  ctx.fillStyle = '#f26b1d';
  ctx.fillRect(x + w / 2, y, w / 2, h);
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 1.2 * u;
  ctx.strokeRect(x, y, w, h);
  ctx.font = `600 ${12 * u}px ${FONT}`;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'left';
  ctx.fillText('0', x - 3 * u, y - 5 * u);
  ctx.textAlign = 'right';
  ctx.fillText(label, x + w + 4 * u, y - 5 * u);
  ctx.restore();
  return w + 20 * u;
}

function drawNorth(ctx, cx, cy, u) {
  const r = 22 * u;
  ctx.save();
  ctx.fillStyle = 'rgba(24,25,28,.8)';
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 1.5 * u; ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx, cy - r * 0.72); ctx.lineTo(cx + r * 0.34, cy + r * 0.12); ctx.lineTo(cx, cy - r * 0.02); ctx.closePath();
  ctx.fillStyle = '#f26b1d'; ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx, cy - r * 0.72); ctx.lineTo(cx - r * 0.34, cy + r * 0.12); ctx.lineTo(cx, cy - r * 0.02); ctx.closePath();
  ctx.fillStyle = '#ffffff'; ctx.fill();
  ctx.font = `700 ${11 * u}px ${FONT}`;
  ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('N', cx, cy + r * 0.48);
  ctx.restore();
}

// ---------- Course elements ----------
function hatchPattern(ctx, u) {
  const s = Math.max(6, Math.round(10 * u));
  const c = document.createElement('canvas');
  c.width = s; c.height = s;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(255,77,79,0.2)'; g.fillRect(0, 0, s, s);
  g.strokeStyle = 'rgba(255,77,79,0.75)'; g.lineWidth = s * 0.35;
  g.beginPath(); g.moveTo(-s, s * 2); g.lineTo(s * 2, -s); g.moveTo(-s, s); g.lineTo(s, -s); g.moveTo(0, s * 2); g.lineTo(s * 2, 0); g.stroke();
  return ctx.createPattern(c, 'repeat');
}

function drawElements(ctx, elements, analysis, venue, layers, P, ppm, u) {
  const on = (type) => layers[LAYER_OF[type]] !== false;
  const coneSide = Math.max(CONE_BASE * ppm, 4.5 * u);
  const drawCone = (pt) => {
    ctx.fillStyle = '#f26b1d';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = Math.max(0.8 * u, coneSide * 0.12);
    ctx.fillRect(pt.x - coneSide / 2, pt.y - coneSide / 2, coneSide, coneSide);
    ctx.strokeRect(pt.x - coneSide / 2, pt.y - coneSide / 2, coneSide, coneSide);
  };
  const rot = (heading) => (heading * Math.PI) / 180;

  if (layers.boundary) {
    const a = P({ lat: venue.bounds.north, lng: venue.bounds.west });
    const b = P({ lat: venue.bounds.south, lng: venue.bounds.east });
    ctx.save();
    ctx.setLineDash([8 * u, 6 * u]);
    ctx.strokeStyle = 'rgba(230,232,235,.9)';
    ctx.lineWidth = 2 * u;
    ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
    ctx.restore();
  }

  // Zones and trailers first
  const BOX = {
    trailer: { fill: 'rgba(141,147,156,.92)', stroke: '#fff', dash: [] },
    parking: { fill: 'rgba(62,155,255,.2)', stroke: '#7fb2ff', dash: [8, 5] },
    grid: { fill: 'rgba(242,107,29,.18)', stroke: '#f26b1d', dash: [8, 5] },
    restricted: { fill: null, stroke: '#ff4d4f', dash: [9, 6] },
  };
  for (const e of elements) {
    if (TYPES[e.type]?.kind !== 'box' || !on(e.type)) continue;
    const st = BOX[e.type];
    const pts = boxCorners(e, e.heading, e.length, e.width).map(P);
    ctx.save();
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.fillStyle = st.fill || hatchPattern(ctx, u);
    ctx.fill();
    ctx.setLineDash(st.dash.map((d) => d * u));
    ctx.strokeStyle = st.stroke;
    ctx.lineWidth = 2 * u;
    ctx.stroke();
    ctx.restore();
    const c = P(e);
    const text = e.type === 'trailer' ? trailerLabel(e) : (e.label || TYPES[e.type].label);
    ctx.save();
    ctx.font = `700 ${12 * u}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    outlinedText(ctx, text, c.x, c.y, u);
    ctx.restore();
  }

  // Path and arrows
  if (on('path') && analysis.pathXY.length >= 2) {
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    analysis.pathLL.forEach((p, i) => { const q = P(p); i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y); });
    ctx.strokeStyle = 'rgba(11,42,58,.55)';
    ctx.lineWidth = 7 * u;
    ctx.stroke();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 4 * u;
    ctx.stroke();
    ctx.restore();
    if (layers.arrows) {
      const spacing = Math.max(30, (70 * u) / ppm);
      for (const s of samplesAlong(analysis.pathXY, spacing)) {
        const q = P(analysis.frame.toLL(s));
        ctx.save();
        ctx.translate(q.x, q.y);
        ctx.rotate(rot(s.heading));
        ctx.beginPath();
        ctx.moveTo(-5 * u, 4 * u); ctx.lineTo(0, -3 * u); ctx.lineTo(5 * u, 4 * u);
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        ctx.strokeStyle = '#0b2a3a'; ctx.lineWidth = 4.5 * u; ctx.stroke();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.2 * u; ctx.stroke();
        ctx.restore();
      }
    }
  }

  // Gates, start, finish, lights
  for (const e of elements) {
    if (TYPES[e.type]?.kind !== 'gate' || !on(e.type)) continue;
    const off = e.width / 2 + CONE_BASE / 2;
    const l = P(offsetLL(e, e.heading, 0, -off));
    const r = P(offsetLL(e, e.heading, 0, off));
    ctx.save();
    if (e.type === 'gate') {
      ctx.setLineDash([3 * u, 3 * u]);
      ctx.strokeStyle = 'rgba(255,255,255,.9)';
      ctx.lineWidth = 1.5 * u;
    } else if (e.type === 'start') {
      ctx.strokeStyle = '#46a758';
      ctx.lineWidth = 3.5 * u;
    } else {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 3.5 * u;
    }
    ctx.beginPath(); ctx.moveTo(l.x, l.y); ctx.lineTo(r.x, r.y); ctx.stroke();
    if (e.type === 'finish') {
      ctx.setLineDash([3.5 * u, 3.5 * u]);
      ctx.strokeStyle = '#111';
      ctx.stroke();
    }
    ctx.restore();
    drawCone(l);
    drawCone(r);
    if (e.type !== 'gate') {
      if (layers.lights) {
        const t = timingLights(e);
        const a = P(t.left);
        const b = P(t.right);
        ctx.save();
        ctx.setLineDash([2 * u, 3 * u]);
        ctx.strokeStyle = '#ffd23f';
        ctx.lineWidth = 1.5 * u;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        ctx.setLineDash([]);
        const s = 7 * u;
        for (const p of [a, b]) {
          ctx.fillStyle = '#ffd23f'; ctx.fillRect(p.x - s / 2, p.y - s / 2, s, s);
          ctx.strokeStyle = '#111'; ctx.lineWidth = 1 * u; ctx.strokeRect(p.x - s / 2, p.y - s / 2, s, s);
        }
        ctx.restore();
      }
      // Label pill behind the gate (opposite the direction of travel)
      const c = P(offsetLL(e, e.heading, -Math.max(2, (14 * u) / ppm), 0));
      const text = e.type === 'start' ? 'START' : 'FINISH';
      ctx.save();
      ctx.font = `700 ${11 * u}px ${FONT}`;
      const tw = ctx.measureText(text).width + 10 * u;
      ctx.fillStyle = e.type === 'start' ? '#46a758' : '#ffffff';
      roundRect(ctx, c.x - tw / 2, c.y - 8 * u, tw, 16 * u, 4 * u);
      ctx.fill();
      ctx.fillStyle = e.type === 'start' ? '#fff' : '#111';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(text, c.x, c.y + 0.5 * u);
      ctx.restore();
    }
  }

  // Points
  for (const e of elements) {
    if (TYPES[e.type]?.kind !== 'point' || !on(e.type)) continue;
    const p = P(e);
    if (e.type === 'cone') drawCone(p);
    else if (e.type === 'pointer') {
      const len = Math.max(0.7 * ppm, 11 * u);
      const w = Math.max(CONE_BASE * ppm, 6 * u);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(rot(e.heading));
      ctx.beginPath(); ctx.moveTo(0, -len / 2); ctx.lineTo(w / 2, len / 2); ctx.lineTo(-w / 2, len / 2); ctx.closePath();
      ctx.fillStyle = '#f26b1d'; ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2 * u; ctx.stroke();
      ctx.restore();
    } else if (e.type === 'station') {
      const n = analysis.stationNumbers.get(e.id) ?? '';
      const r = 12 * u;
      ctx.save();
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = '#2f3237'; ctx.fill();
      ctx.strokeStyle = '#f26b1d'; ctx.lineWidth = 2.5 * u; ctx.stroke();
      ctx.font = `700 ${12 * u}px ${FONT}`;
      ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(n), p.x, p.y + 0.5 * u);
      ctx.restore();
    } else if (e.type === 'custom') {
      const r = 6 * u;
      ctx.save();
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = e.color || '#f26b1d'; ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * u; ctx.stroke();
      if (e.label) {
        ctx.font = `600 ${12 * u}px ${FONT}`;
        ctx.textBaseline = 'middle';
        outlinedText(ctx, e.label, p.x + r + 5 * u, p.y, u);
      }
      ctx.restore();
    }
  }
}

/**
 * Render an export.
 * opts: { width, height, frame: {north, south, east, west}, layers, infoPos, fields }
 * Returns { canvas, warnings }.
 */
export async function renderExport({ venue, course, elements = [], opts }) {
  if (document.fonts?.ready) await document.fonts.ready;
  const layout = computeLayout(opts, venue, course, elements);
  const { W, H, u, map, infoBox, info } = layout;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#2a2c30';
  ctx.fillRect(0, 0, W, H);

  // Mercator view of the map area
  const f = opts.frame;
  // Keep pixels square: use the frame's width and center, and derive the height from the map area.
  const view = { x0: mercX(f.west), x1: mercX(f.east) };
  const sx = map.w / (view.x1 - view.x0);
  const sy = sx;
  const cy = (mercY(f.north) + mercY(f.south)) / 2;
  view.y0 = cy - map.h / (2 * sy);
  view.y1 = cy + map.h / (2 * sy);
  const P = (ll) => ({ x: map.x + (mercX(ll.lng) - view.x0) * sx, y: map.y + (mercY(ll.lat) - view.y0) * sy });
  const center = { lat: latFromY((view.y0 + view.y1) / 2), lng: lngFromX((view.x0 + view.x1) / 2) };
  const c0 = P(center);
  const c1 = P(offsetLL(center, 90, 10, 0));
  const ppm = Math.hypot(c1.x - c0.x, c1.y - c0.y) / 10; // output px per meter

  const warnings = [];
  ctx.save();
  ctx.beginPath();
  ctx.rect(map.x, map.y, map.w, map.h);
  ctx.clip();
  if (opts.layers.imagery) {
    const r = await drawTiles(ctx, IMAGERY, view, map.w, map.x, map.y);
    if (r.missing) warnings.push(`${r.missing} imagery tile(s) failed to load.`);
    if (opts.layers.grayscale) grayscale(ctx, map);
  }
  if (opts.layers.labels) for (const base of LABELS) await drawTiles(ctx, base, view, map.w, map.x, map.y);
  drawElements(ctx, elements, info, venue, opts.layers, P, ppm, u);
  ctx.restore();

  // Overlays inside the map area, avoiding the info box corner.
  const m = 18 * u;
  const pos = opts.infoPos;
  if (opts.layers.north) {
    const right = !(pos === 'tr');
    drawNorth(ctx, right ? map.x + map.w - m - 22 * u : map.x + m + 22 * u, map.y + m + 22 * u, u);
  }
  // Attribution strip (required by the imagery provider)
  if (opts.layers.imagery || opts.layers.labels) {
    ctx.save();
    ctx.font = `400 ${9.5 * u}px ${FONT}`;
    const tw = ctx.measureText(ATTRIBUTION).width + 12 * u;
    ctx.fillStyle = 'rgba(24,25,28,.7)';
    ctx.fillRect(map.x + map.w - tw, map.y + map.h - 16 * u, tw, 16 * u);
    ctx.fillStyle = '#d6d8dc';
    ctx.textBaseline = 'middle';
    ctx.fillText(ATTRIBUTION, map.x + map.w - tw + 6 * u, map.y + map.h - 8 * u);
    ctx.restore();
  }
  if (opts.layers.scale) {
    const leftCorner = pos !== 'bl';
    const maxPx = map.w * 0.22;
    const { meters } = niceScale(maxPx / ppm);
    const w = meters * ppm;
    const x = leftCorner ? map.x + m + 10 * u : map.x + map.w - m - w - 10 * u;
    drawScale(ctx, x, map.y + map.h - m - 22 * u, ppm, u, maxPx);
  }
  drawInfo(ctx, infoBox, u);
  return { canvas, warnings, layout };
}

/** Aspect ratio (w/h) of the map area for given output options. */
export function mapAspect(opts, venue, course, elements) {
  const l = computeLayout(opts, venue, course, elements);
  return l.map.w / l.map.h;
}
