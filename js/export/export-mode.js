// Export mode: choose a frame on the map, layers, info box, and download a high-quality image or PDF.
/* global L */
import { el, clear, toast } from '../lib/dom.js?v=202611300148';
import { onUnitsChange } from '../lib/units.js?v=202611300148';
import { TYPES, migrateElements, cloneElements, analyze } from '../course/elements.js?v=202611300148';
import { boxCorners } from '../course/geometry.js?v=202611300148';
import { LAYERS, INFO_FIELDS, renderExport, computeLayout, mercX, mercY } from './render.js?v=202611300148';

const FORMATS = {
  square: { label: 'Square', ratio: 1, sizes: { standard: [1080, 1080], high: [2160, 2160], max: [4096, 4096] } },
  landscape: { label: '16:9', ratio: 16 / 9, sizes: { standard: [1920, 1080], high: [3840, 2160], max: [4096, 2304] } },
  portrait: { label: '4:5', ratio: 4 / 5, sizes: { standard: [1080, 1350], high: [2160, 2700], max: [3276, 4096] } },
  letter: { label: 'Letter', ratio: 11 / 8.5, sizes: { standard: [1650, 1275], high: [3300, 2550], max: [4400, 3400] } },
  custom: { label: 'Custom', ratio: null, sizes: { standard: 1080, high: 2160, max: 4096 } },
};
const QUALITY = { standard: 'Standard', high: 'High', max: 'Maximum' };
const INFO_POS = [
  ['tl', 'On map, top left'], ['tr', 'On map, top right'], ['bl', 'On map, bottom left'], ['br', 'On map, bottom right'],
  ['above', 'Above the map'], ['below', 'Below the map'], ['none', 'Hidden'],
];
const PREVIEW_LONG = 720;
const SETTINGS_KEY = 'rxm.export.settings';
const JSPDF_URL = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';

function defaultSettings() {
  return {
    format: 'square',
    quality: 'high',
    fileType: 'png',
    infoPos: 'tl',
    layers: Object.fromEntries(LAYERS.map((l) => [l.key, l.default])),
    fields: Object.fromEntries(INFO_FIELDS.map((f) => [f.key, f.default])),
  };
}
function loadSettings() {
  const d = defaultSettings();
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
    if (!s) return d;
    return { ...d, ...s, layers: { ...d.layers, ...(s.layers || {}) }, fields: { ...d.fields, ...(s.fields || {}) } };
  } catch { return d; }
}
function saveSettings(s) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* storage blocked */ }
}

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'export';
const latFromY = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
const lngFromX = (x) => x * 360 - 180;

export function createExportMode({ map, store, sidebar, panel, hooks }) {
  const lmap = map.leaflet;
  const layer = L.layerGroup();
  const S = {
    active: false, venue: null, courses: [], course: null, elements: [], frame: null,
    settings: loadSettings(), previewTimer: null, previewSeq: 0, busy: false,
  };

  // ---------- Lifecycle ----------
  async function enter(venue, { courseId = null } = {}) {
    S.active = true;
    S.venue = venue;
    layer.addTo(lmap);
    try { S.courses = await store.listCourses(venue.id); } catch (e) { toast(e.message, { error: true }); S.courses = []; }
    const course = S.courses.find((c) => c.id === courseId) || S.courses[0] || null;
    setCourse(course, true);
  }

  function exit() {
    S.active = false;
    layer.clearLayers();
    layer.remove();
    clearTimeout(S.previewTimer);
  }

  function setCourse(course, fit) {
    S.course = course;
    S.elements = course ? migrateElements(cloneElements(course.elements)) : [];
    hooks.onCourseChange?.(course?.id || null);
    if (fit || !S.frame) fitTo('course');
    else { enforceAspect(); drawMap(); }
    renderSidebar();
    renderPanel();
    schedulePreview();
  }

  // ---------- Output size and frame ----------
  function frameAspect() {
    const f = S.frame;
    return (mercX(f.east) - mercX(f.west)) / (mercY(f.south) - mercY(f.north));
  }

  /** Output width/height in px for the current settings. */
  function outputSize() {
    const fmt = FORMATS[S.settings.format];
    if (fmt.ratio) return fmt.sizes[S.settings.quality];
    // Custom: long side fixed, the map area keeps the frame's shape, plus any info band.
    const long = fmt.sizes[S.settings.quality];
    const a = S.frame ? frameAspect() : 1;
    let W = a >= 1 ? long : Math.round(long * a);
    let H = a >= 1 ? Math.round(long / a) : long;
    for (let i = 0; i < 2; i++) {
      const lay = computeLayout(optsFor(W, H), S.venue, S.course, S.elements);
      const band = lay.infoBox?.band ? lay.infoBox.h : 0;
      H = Math.round(W / a + band);
    }
    return [W, H];
  }

  function optsFor(W, H) {
    return { width: W, height: H, frame: S.frame, layers: S.settings.layers, infoPos: S.settings.infoPos, fields: S.settings.fields };
  }

  /** Map-area aspect (w/h) the frame must have so nothing is stretched. */
  function targetAspect() {
    const fmt = FORMATS[S.settings.format];
    if (!fmt.ratio) return null;
    const [W, H] = fmt.sizes[S.settings.quality];
    const lay = computeLayout(optsFor(W, H), S.venue, S.course, S.elements);
    return lay.map.w / lay.map.h;
  }

  function setFrameMerc(x0, x1, y0, y1) {
    S.frame = { west: lngFromX(Math.min(x0, x1)), east: lngFromX(Math.max(x0, x1)), north: latFromY(Math.min(y0, y1)), south: latFromY(Math.max(y0, y1)) };
  }

  function enforceAspect() {
    const a = targetAspect();
    if (!a || !S.frame) return;
    const x0 = mercX(S.frame.west); const x1 = mercX(S.frame.east);
    const y0 = mercY(S.frame.north); const y1 = mercY(S.frame.south);
    const cx = (x0 + x1) / 2; const cy = (y0 + y1) / 2;
    let w = x1 - x0; let h = y1 - y0;
    // Keep the frame's area roughly the same while changing its shape.
    const area = w * h;
    w = Math.sqrt(area * a); h = w / a;
    setFrameMerc(cx - w / 2, cx + w / 2, cy - h / 2, cy + h / 2);
  }

  function contentBounds(which) {
    const pts = [];
    if (which === 'course') {
      for (const e of S.elements) {
        if (e.type === 'path') e.points.forEach((p) => pts.push(p));
        else if (TYPES[e.type]?.kind === 'box') boxCorners(e, e.heading, e.length, e.width).forEach((p) => pts.push(p));
        else pts.push(e);
      }
    }
    if (!pts.length) {
      const b = S.venue.bounds;
      return { x0: mercX(b.west), x1: mercX(b.east), y0: mercY(b.north), y1: mercY(b.south) };
    }
    const xs = pts.map((p) => mercX(p.lng)); const ys = pts.map((p) => mercY(p.lat));
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  }

  function fitTo(which) {
    const b = contentBounds(which);
    let w = (b.x1 - b.x0) || 1e-6; let h = (b.y1 - b.y0) || 1e-6;
    const cx = (b.x0 + b.x1) / 2; const cy = (b.y0 + b.y1) / 2;
    w *= 1.16; h *= 1.16; // margin
    // Leave room for an info box drawn over the map.
    if (['tl', 'tr', 'bl', 'br'].includes(S.settings.infoPos)) { w *= 1.08; h *= 1.18; }
    const a = targetAspect() || (w / h);
    if (w / h > a) h = w / a; else w = h * a;
    setFrameMerc(cx - w / 2, cx + w / 2, cy - h / 2, cy + h / 2);
    drawMap();
    lmap.fitBounds([[S.frame.south, S.frame.west], [S.frame.north, S.frame.east]], { padding: [50, 50], maxZoom: 20 });
  }

  // ---------- Map: context and frame handles ----------
  function drawMap() {
    layer.clearLayers();
    if (!S.active) return;
    const b = S.venue.bounds;
    L.rectangle([[b.south, b.west], [b.north, b.east]], { color: '#c9ccd1', weight: 1.5, dashArray: '6 6', fill: false, interactive: false }).addTo(layer);
    const info = analyze(S.elements, { lat: (b.north + b.south) / 2, lng: (b.east + b.west) / 2 });
    if (info.pathLL.length) L.polyline(info.pathLL.map((p) => [p.lat, p.lng]), { color: '#38bdf8', weight: 3, interactive: false }).addTo(layer);
    for (const e of S.elements) {
      const k = TYPES[e.type]?.kind;
      if (k === 'box') L.polygon(boxCorners(e, e.heading, e.length, e.width).map((p) => [p.lat, p.lng]), { color: '#fff', weight: 1, fillOpacity: 0.15, interactive: false }).addTo(layer);
      else if (k === 'gate' || k === 'point') L.circleMarker([e.lat, e.lng], { radius: 3, color: '#f26b1d', weight: 2, fillOpacity: 1, interactive: false }).addTo(layer);
    }
    drawFrame();
  }

  function drawFrame() {
    const f = S.frame;
    // Dim everything outside the frame.
    const world = [[-85, -180], [-85, 180], [85, 180], [85, -180]];
    const hole = [[f.north, f.west], [f.north, f.east], [f.south, f.east], [f.south, f.west]];
    const mask = L.polygon([world, hole], { stroke: false, fillColor: '#000', fillOpacity: 0.45, interactive: false }).addTo(layer);
    const rect = L.rectangle([[f.south, f.west], [f.north, f.east]], { color: '#f26b1d', weight: 3, fill: false, interactive: false }).addTo(layer);
    const icon = (html, s) => L.divIcon({ className: '', html, iconSize: [s, s], iconAnchor: [s / 2, s / 2] });
    const corners = () => [[S.frame.north, S.frame.west], [S.frame.north, S.frame.east], [S.frame.south, S.frame.east], [S.frame.south, S.frame.west]];
    const handles = corners().map((c) => L.marker(c, { icon: icon('<div class="handle"></div>', 14), draggable: true, zIndexOffset: 1000 }).addTo(layer));
    const mover = L.marker([(f.north + f.south) / 2, (f.east + f.west) / 2], {
      icon: icon('<div class="handle-move" title="Drag to move the frame"><svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 2l3 3h-2v6h6V9l3 3-3 3v-2h-6v6h2l-3 3-3-3h2v-6H5v2l-3-3 3-3v2h6V5H9z" fill="#fff"/></svg></div>', 28),
      draggable: true, zIndexOffset: 1100,
    }).addTo(layer);
    const refresh = (skip) => {
      rect.setBounds([[S.frame.south, S.frame.west], [S.frame.north, S.frame.east]]);
      mask.setLatLngs([world, [[S.frame.north, S.frame.west], [S.frame.north, S.frame.east], [S.frame.south, S.frame.east], [S.frame.south, S.frame.west]]]);
      corners().forEach((c, i) => { if (i !== skip) handles[i].setLatLng(c); });
      if (skip !== 'move') mover.setLatLng([(S.frame.north + S.frame.south) / 2, (S.frame.east + S.frame.west) / 2]);
      updateSizeReadout();
    };
    const opposite = [2, 3, 0, 1];
    handles.forEach((h, i) => {
      let anchor = null;
      h.on('dragstart', () => {
        const c = corners()[opposite[i]];
        anchor = { x: mercX(c[1]), y: mercY(c[0]) };
      });
      h.on('drag', (ev) => {
        const p = ev.target.getLatLng();
        const dx = mercX(p.lng) - anchor.x; const dy = mercY(p.lat) - anchor.y;
        let w = Math.abs(dx); let hgt = Math.abs(dy);
        const a = targetAspect();
        if (a) { const size = Math.max(w, hgt * a); w = size; hgt = size / a; }
        const x1 = anchor.x + Math.sign(dx || 1) * w; const y1 = anchor.y + Math.sign(dy || 1) * hgt;
        setFrameMerc(anchor.x, x1, anchor.y, y1);
        refresh(i);
      });
      h.on('dragend', () => { refresh(); schedulePreview(); });
    });
    let start = null;
    mover.on('dragstart', (ev) => { start = { p: ev.target.getLatLng(), f: { ...S.frame } }; });
    mover.on('drag', (ev) => {
      const p = ev.target.getLatLng();
      const dx = mercX(p.lng) - mercX(start.p.lng); const dy = mercY(p.lat) - mercY(start.p.lat);
      setFrameMerc(mercX(start.f.west) + dx, mercX(start.f.east) + dx, mercY(start.f.north) + dy, mercY(start.f.south) + dy);
      refresh('move');
    });
    mover.on('dragend', () => { refresh(); schedulePreview(); });
  }

  // ---------- Settings UI ----------
  function update(fn, { reframe = false } = {}) {
    fn(S.settings);
    saveSettings(S.settings);
    if (reframe) {
      enforceAspect();
      drawMap();
      lmap.fitBounds([[S.frame.south, S.frame.west], [S.frame.north, S.frame.east]], { padding: [50, 50], maxZoom: 20 });
    }
    renderSidebar();
    renderPanel();
    schedulePreview();
  }

  function seg(options, value, onPick) {
    return el('div', { class: 'seg seg-wrap' }, options.map(([v, label]) =>
      el('button', { type: 'button', class: v === value ? 'active' : '', onclick: () => onPick(v) }, label)));
  }

  function check(label, checked, onChange, { disabled = false, sub = false } = {}) {
    const cb = el('input', { type: 'checkbox', checked, disabled });
    cb.addEventListener('change', () => onChange(cb.checked));
    return el('label', { class: 'check export-check' + (sub ? ' sub' : '') + (disabled ? ' disabled' : '') }, cb, el('span', {}, label));
  }

  function renderSidebar() {
    if (!S.active) return;
    clear(sidebar);
    const st = S.settings;
    sidebar.append(el('div', { class: 'side-head' },
      el('button', { class: 'link-btn', style: 'text-align:left', onclick: () => hooks.requestMode('location') }, '‹ ', S.venue.name || 'Venue')));
    const body = el('div', { class: 'side-scroll' });

    const sel = el('select', { 'aria-label': 'Course' },
      el('option', { value: '' }, 'Venue only (no course)'),
      S.courses.map((c) => el('option', { value: c.id, selected: c.id === S.course?.id }, c.name)));
    sel.addEventListener('change', () => setCourse(S.courses.find((c) => c.id === sel.value) || null, true));
    body.append(el('div', { class: 'tool-group' }, 'Course'), sel);

    body.append(el('div', { class: 'tool-group' }, 'Format'),
      seg(Object.entries(FORMATS).map(([k, f]) => [k, f.label]), st.format, (v) => update((s) => { s.format = v; }, { reframe: true })),
      el('div', { class: 'tool-group' }, 'Quality'),
      seg(Object.entries(QUALITY), st.quality, (v) => update((s) => { s.quality = v; }, { reframe: true })),
      el('div', { class: 'faint', id: 'export-size', style: 'margin-top:6px' }),
      el('div', { class: 'tool-group' }, 'Frame'),
      el('div', { class: 'row' },
        el('button', { class: 'btn btn-small', onclick: () => { fitTo('course'); schedulePreview(); } }, 'Fit course'),
        el('button', { class: 'btn btn-small', onclick: () => { fitTo('venue'); schedulePreview(); } }, 'Fit venue')),
      el('p', { class: 'faint', style: 'margin:6px 0 0' }, st.format === 'custom' ? 'Drag the orange frame corners to any shape.' : 'Drag the orange frame on the map to choose the area. Its shape is locked to the format.'));

    let group = null;
    for (const l of LAYERS) {
      if (l.group !== group) { group = l.group; body.append(el('div', { class: 'tool-group' }, group === 'Extras' ? 'Map extras' : group)); }
      const parentOff = l.parent && !st.layers[l.parent];
      body.append(check(l.label, !!st.layers[l.key], (v) => update((s) => { s.layers[l.key] = v; }), { disabled: parentOff, sub: !!l.parent }));
    }

    const pos = el('select', { 'aria-label': 'Info box position' }, INFO_POS.map(([v, label]) => el('option', { value: v, selected: v === st.infoPos }, label)));
    pos.addEventListener('change', () => update((s) => { s.infoPos = pos.value; }, { reframe: true }));
    body.append(el('div', { class: 'tool-group' }, 'Info box'), pos);
    for (const f of INFO_FIELDS) {
      body.append(check(f.label, !!st.fields[f.key], (v) => update((s) => { s.fields[f.key] = v; }, { reframe: true }), { disabled: st.infoPos === 'none' }));
    }
    sidebar.append(body);
    updateSizeReadout();
  }

  function updateSizeReadout() {
    const d = document.getElementById('export-size');
    if (!d || !S.frame) return;
    const [W, H] = outputSize();
    d.textContent = `${W} × ${H} px`;
  }

  function renderPanel() {
    if (!S.active) return;
    clear(panel);
    panel.hidden = false;
    const st = S.settings;
    const canvasHolder = el('div', { class: 'preview-holder', id: 'preview-holder' }, el('div', { class: 'faint' }, 'Rendering preview…'));
    panel.append(
      el('div', { class: 'panel-section' },
        el('h3', {}, 'Preview'),
        canvasHolder,
        el('div', { class: 'faint', id: 'preview-note', style: 'margin-top:8px' }, '')),
      el('div', { class: 'panel-section' },
        el('h3', {}, 'Download'),
        seg([['png', 'PNG'], ['jpg', 'JPG'], ['pdf', 'PDF']], st.fileType, (v) => update((s) => { s.fileType = v; })),
        el('p', { class: 'faint', style: 'margin:8px 0 12px' },
          st.fileType === 'png' ? 'PNG is sharpest, best for social media and slides.'
            : st.fileType === 'jpg' ? 'JPG is a smaller file, best for email.'
              : 'PDF is best for printing. Letter format fills a letter page.'),
        el('button', { class: 'btn btn-primary btn-block', id: 'btn-download', onclick: download }, 'Download'),
        el('div', { class: 'faint', id: 'download-status', style: 'margin-top:8px' }, '')),
    );
  }

  // ---------- Preview & download ----------
  function schedulePreview() {
    clearTimeout(S.previewTimer);
    S.previewTimer = setTimeout(preview, 250);
  }

  async function preview() {
    if (!S.active || !S.frame) return;
    const seq = ++S.previewSeq;
    const [W, H] = outputSize();
    const k = PREVIEW_LONG / Math.max(W, H);
    const opts = optsFor(Math.round(W * k), Math.round(H * k));
    try {
      const { canvas, warnings } = await renderExport({ venue: S.venue, course: S.course, elements: S.elements, opts });
      if (seq !== S.previewSeq || !S.active) return;
      canvas.className = 'preview-canvas';
      const holder = document.getElementById('preview-holder');
      if (holder) clear(holder).append(canvas);
      const note = document.getElementById('preview-note');
      if (note) note.textContent = warnings.length ? warnings.join(' ') : `Final image: ${W} × ${H} px`;
    } catch (e) {
      console.error(e);
      const holder = document.getElementById('preview-holder');
      if (holder) clear(holder).append(el('div', { class: 'error-text' }, 'Preview failed. ', e.message));
    }
  }

  async function loadJsPdf() {
    if (window.jspdf?.jsPDF) return window.jspdf.jsPDF;
    await new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = JSPDF_URL;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load the PDF library.'));
      document.head.append(s);
    });
    return window.jspdf.jsPDF;
  }

  async function download() {
    if (S.busy) return;
    S.busy = true;
    const btn = document.getElementById('btn-download');
    const status = document.getElementById('download-status');
    if (btn) btn.disabled = true;
    if (status) status.textContent = 'Rendering full-size image…';
    try {
      const [W, H] = outputSize();
      const { canvas, warnings } = await renderExport({ venue: S.venue, course: S.course, elements: S.elements, opts: optsFor(W, H) });
      const base = `${slug(S.venue.name)}${S.course ? `-${slug(S.course.name)}` : ''}`;
      const type = S.settings.fileType;
      if (type === 'pdf') {
        const JsPDF = await loadJsPdf();
        const letter = S.settings.format === 'letter';
        const landscape = W >= H;
        const doc = letter
          ? new JsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'in', format: 'letter' })
          : new JsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'px', format: [W, H], hotfixes: ['px_scaling'] });
        const pw = doc.internal.pageSize.getWidth();
        const ph = doc.internal.pageSize.getHeight();
        const scale = Math.min(pw / W, ph / H);
        const dw = W * scale; const dh = H * scale;
        doc.addImage(canvas.toDataURL('image/jpeg', 0.95), 'JPEG', (pw - dw) / 2, (ph - dh) / 2, dw, dh);
        doc.save(`${base}.pdf`);
      } else {
        const mime = type === 'jpg' ? 'image/jpeg' : 'image/png';
        const blob = await new Promise((res) => canvas.toBlob(res, mime, 0.92));
        if (!blob) throw new Error('The browser could not create the image. Try a smaller quality setting.');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${base}-${W}x${H}.${type}`;
        document.body.append(a);
        a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      }
      if (status) status.textContent = warnings.length ? `Downloaded with a warning: ${warnings.join(' ')}` : `Downloaded ${W} × ${H} ${type.toUpperCase()}.`;
    } catch (e) {
      console.error(e);
      if (status) status.textContent = '';
      toast(e.message || 'Export failed.', { error: true });
    } finally {
      S.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  onUnitsChange(() => { if (S.active) schedulePreview(); });

  return {
    enter, exit,
    get courseId() { return S.course?.id || null; },
  };
}
