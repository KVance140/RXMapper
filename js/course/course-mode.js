// Course Setup mode: place and edit course elements on the venue.
/* global L */
import { eventTypeChecks, tagPills } from '../ui/tags.js?v=202612161518';
import { el, clear, toast, confirmDialog, promptDialog } from '../lib/dom.js?v=202612161518';
import { formatLength, formatShort, lengthUnit, toUnit, fromUnit } from '../lib/units.js?v=202612161518';
import { toLeafletBounds, boundsCenter } from '../lib/geo.js?v=202612161518';
import {
  TYPES, GROUPS, CUSTOM_COLORS, CONE_BASE, createElement, cloneElements, analyze, timingLights, newId,
  trailerLabel, migrateElements,
} from './elements.js?v=202612161518';
import {
  makeFrame, dirVec, rightVec, headingOf, normHeading, boxCorners, offsetLL, projectOnPolyline, samplesAlong, metersPerPixel,
} from './geometry.js?v=202612161518';

const TOOLS = [
  { group: 'Course', items: [['path', 'Path']] },
  { group: 'Cones', items: [['cone', 'Cone'], ['pointer', 'Pointer'], ['gate', 'Gate']] },
  { group: 'Start / Finish', items: [['start', 'Start'], ['finish', 'Finish']] },
  { group: 'Trailers', items: [['trailer', 'Trailer']] },
  { group: 'Zones', items: [['parking', 'Parking'], ['grid', 'Grid'], ['restricted', 'Restricted']] },
  { group: 'Workers', items: [['station', 'Corner station']] },
  { group: 'Other', items: [['custom', 'Custom']] },
];

const TOOL_HINTS = {
  path: 'Click to add points along the course in driving order. Double-click or press Enter to finish.',
  cone: 'Click to place cones. Press Esc when done.',
  pointer: 'Click to place pointer cones. They line up with the path; rotate with R.',
  gate: 'Click to place gates. They line up with the path automatically.',
  start: 'Click to place the start gate.',
  finish: 'Click to place the finish gate.',
  trailer: 'Click to place a trailer. Tick Timing and/or Registration in the right panel.',
  parking: 'Click to place a parking zone.',
  grid: 'Click to place the grid.',
  restricted: 'Click to place a restricted (do not enter) zone. Rename it in the right panel.',
  station: 'Click to place corner stations. They number themselves along the path.',
  custom: 'Click to place a custom marker.',
};

const ALIGN_RADIUS = 30;

const ROTATE_HTML = '<div class="handle-rotate" title="Drag to rotate"><svg viewBox="0 0 24 24" width="16" height="16"><path d="M20 12a8 8 0 1 1-2.34-5.66" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/><path d="M20 3v5h-5" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></div>'; // meters: gates placed within this distance of the path align to it

export function createCourseMode({ map, store, sidebar, panel, hooks }) {
  const lmap = map.leaflet;
  const layer = L.layerGroup();
  const hintBox = el('div', { class: 'tool-hint', hidden: true });
  lmap.getContainer().parentElement.append(hintBox);

  const S = {
    active: false,
    venue: null,
    courses: [],
    course: null,
    draft: null,      // { name, notes, published, elements }
    dirty: false,
    history: [],
    future: [],
    tool: 'select',
    selectedId: null,
    canEdit: false,
    editMode: false,
    info: null,       // analyze() result
    rubber: null,
  };

  // Permissions are per course: anyone approved can add a course to a published venue,
  // but only a course's creator (or an admin) edits it.
  const canAdd = () => !!S.venue && !!hooks.canAddCourse?.(S.venue);
  const canEditThis = () => !!S.course && !!hooks.canEditCourse?.(S.course);
  const canDeleteThis = () => !!S.course && !!hooks.canDeleteCourse?.(S.course, S.venue);
  const editing = () => S.active && S.editMode && canEditThis() && !!S.draft;
  const els = () => S.draft?.elements || [];
  const find = (id) => els().find((e) => e.id === id);
  const selected = () => (S.selectedId ? find(S.selectedId) : null);
  const origin = () => boundsCenter(S.venue.bounds);
  const mpp = () => metersPerPixel(origin().lat, lmap.getZoom());

  // ---------- Lifecycle ----------
  async function enter(venue, { courseId = null, canEdit = false, editMode = false } = {}) {
    S.active = true;
    S.venue = venue;
    S.canEdit = canEdit;
    S.editMode = editMode;
    S.tool = 'select';
    S.selectedId = null;
    layer.addTo(lmap);
    lmap.on('click', onMapClick);
    lmap.on('mousemove', onMouseMove);
    lmap.on('dblclick', onDblClick);
    lmap.on('zoomend', render);
    document.addEventListener('keydown', onKey);
    map.fitBounds(venue.bounds, false);
    renderSidebar();
    clear(panel);
    panel.hidden = false;
    await loadCourses(courseId);
  }

  function exit() {
    S.active = false;
    layer.remove();
    layer.clearLayers();
    lmap.off('click', onMapClick);
    lmap.off('mousemove', onMouseMove);
    lmap.off('dblclick', onDblClick);
    lmap.off('zoomend', render);
    lmap.doubleClickZoom.enable();
    lmap.getContainer().style.cursor = '';
    document.removeEventListener('keydown', onKey);
    hintBox.hidden = true;
    S.draft = null;
    S.course = null;
    S.dirty = false;
  }

  async function loadCourses(selectId) {
    try {
      S.courses = await store.listCourses(S.venue.id);
    } catch (e) {
      toast(e.message, { error: true });
      S.courses = [];
    }
    const pick = S.courses.find((c) => c.id === selectId) || S.courses[0] || null;
    openCourse(pick);
  }

  function openCourse(course) {
    S.course = course;
    S.draft = course ? {
      name: course.name || '', notes: course.notes || '', published: !!course.published,
      eventTypes: course.eventTypes || [],
      elements: migrateElements(cloneElements(course.elements)),
    } : null;
    S.dirty = false;
    S.history = [];
    S.future = [];
    S.selectedId = null;
    setTool('select', true);
    recompute();
    render();
    renderSidebar();
    renderPanel();
    hooks.onCourseChange?.(course?.id || null);
  }

  function setEditMode(on, canEdit = S.canEdit) {
    S.editMode = on;
    S.canEdit = canEdit;
    if (!editing()) setTool('select', true);
    render();
    renderSidebar();
    renderPanel();
  }

  // ---------- Changes & history ----------
  function recompute() {
    S.info = S.draft ? analyze(els(), origin()) : null;
  }

  function change(fn, { keepSelection = true } = {}) {
    if (!editing()) return;
    S.history.push(cloneElements(els()));
    if (S.history.length > 200) S.history.shift();
    S.future = [];
    fn();
    S.dirty = true;
    if (!keepSelection || (S.selectedId && !find(S.selectedId))) S.selectedId = null;
    afterChange();
  }

  function afterChange() {
    recompute();
    render();
    renderPanel();
    renderSidebar();
  }

  function undo() {
    if (!editing() || !S.history.length) return;
    S.future.push(cloneElements(els()));
    S.draft.elements = S.history.pop();
    S.dirty = true;
    if (S.selectedId && !find(S.selectedId)) S.selectedId = null;
    afterChange();
  }
  function redo() {
    if (!editing() || !S.future.length) return;
    S.history.push(cloneElements(els()));
    S.draft.elements = S.future.pop();
    S.dirty = true;
    if (S.selectedId && !find(S.selectedId)) S.selectedId = null;
    afterChange();
  }

  // ---------- Tools ----------
  function setTool(tool, silent = false) {
    if (S.tool === 'path' && tool !== 'path') finishPath(true);
    S.tool = tool;
    lmap.getContainer().style.cursor = tool === 'select' ? '' : 'crosshair';
    if (tool === 'path') lmap.doubleClickZoom.disable(); else lmap.doubleClickZoom.enable();
    hintBox.hidden = tool === 'select';
    if (tool !== 'select') {
      hintBox.textContent = TOOL_HINTS[tool] || '';
      S.selectedId = tool === 'path' ? (els().find((e) => e.type === 'path')?.id || null) : null;
    }
    if (!silent) { render(); renderSidebar(); renderPanel(); }
  }

  function alignedHeading(at) {
    if (!S.info?.pathXY?.length) return null;
    const pr = projectOnPolyline(S.info.pathXY, S.info.frame.toXY(at));
    return pr && pr.dist <= ALIGN_RADIUS ? pr.heading : null;
  }

  function onMapClick(e) {
    if (!S.active || !S.draft) return;
    const at = { lat: e.latlng.lat, lng: e.latlng.lng };
    if (S.tool === 'select' || !editing()) {
      if (S.selectedId) { S.selectedId = null; render(); renderPanel(); }
      return;
    }
    const type = S.tool;
    const def = TYPES[type];
    if (type === 'path') { addPathPoint(at); return; }

    const heading = (def.kind === 'gate' || type === 'pointer') ? (alignedHeading(at) ?? 0) : 0;
    if (def.single) {
      const existing = els().find((x) => x.type === type);
      if (existing) {
        change(() => { existing.lat = at.lat; existing.lng = at.lng; existing.heading = heading; });
        S.selectedId = existing.id;
        toast(`Moved the ${def.label.toLowerCase()}. A course has one ${def.label.toLowerCase()}.`);
        setTool('select');
        return;
      }
    }
    const item = createElement(type, at, { heading });
    change(() => els().push(item));
    if (def.single || def.kind === 'box' || type === 'custom') {
      S.selectedId = item.id;
      setTool('select');
    }
  }

  // ----- Path drawing -----
  function addPathPoint(at) {
    const path = els().find((x) => x.type === 'path');
    if (path) {
      const last = path.points[path.points.length - 1];
      const f = makeFrame(last.lat, last.lng);
      const q = f.toXY(at);
      if (Math.hypot(q.x, q.y) < 0.5) return; // double-click duplicate
      change(() => path.points.push(at));
      S.selectedId = path.id;
    } else {
      const item = createElement('path', at);
      change(() => els().push(item));
      S.selectedId = item.id;
    }
    render();
    renderPanel();
  }

  function finishPath(silent = false) {
    if (S.rubber) { S.rubber.remove(); S.rubber = null; }
    const path = els().find((x) => x.type === 'path');
    if (path && path.points.length < 2) {
      // A single point is not a path.
      S.draft.elements = els().filter((x) => x !== path);
      S.selectedId = null;
    }
    if (!silent) setTool('select');
  }

  function onDblClick() {
    if (S.tool === 'path') { finishPath(); }
  }

  function onMouseMove(e) {
    if (S.tool !== 'path' || !editing()) return;
    const path = els().find((x) => x.type === 'path');
    if (!path || !path.points.length) return;
    const last = path.points[path.points.length - 1];
    const pts = [[last.lat, last.lng], [e.latlng.lat, e.latlng.lng]];
    if (!S.rubber) S.rubber = L.polyline(pts, { color: '#38bdf8', weight: 2, dashArray: '4 6', interactive: false }).addTo(lmap);
    else S.rubber.setLatLngs(pts);
  }

  // ----- Keyboard -----
  function onKey(e) {
    if (!S.active) return;
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || document.querySelector('.modal-backdrop')) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
    if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); redo(); return; }
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); if (S.dirty) save(); return; }
    if (e.key === 'Escape') {
      if (S.tool !== 'select') setTool('select');
      else if (S.selectedId) { S.selectedId = null; render(); renderPanel(); }
      return;
    }
    if (e.key === 'Enter' && S.tool === 'path') { finishPath(); return; }
    const sel = selected();
    if (!sel || !editing()) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeSelected(); return; }
    if (e.key.toLowerCase() === 'r' && 'heading' in sel) {
      const step = e.shiftKey ? -15 : 15;
      change(() => { sel.heading = normHeading(sel.heading + step); });
    }
  }

  // ---------- Rendering ----------
  function render() {
    layer.clearLayers();
    if (!S.active || !S.venue) return;
    L.rectangle(toLeafletBounds(S.venue.bounds), {
      color: '#c9ccd1', weight: 2, dashArray: '6 6', fill: false, interactive: false,
    }).addTo(layer);
    if (!S.draft) return;

    const order = { box: 0, path: 1, gate: 2, point: 3 };
    const items = els().slice().sort((a, b) => order[TYPES[a.type].kind] - order[TYPES[b.type].kind]);
    for (const item of items) {
      const kind = TYPES[item.type].kind;
      if (kind === 'path') renderPath(item);
      else if (kind === 'box') renderBox(item);
      else if (kind === 'gate') renderGate(item);
      else renderPoint(item);
    }
  }

  const canDrag = () => editing() && S.tool === 'select';

  /** Click on an element: select it, or keep placing if a placement tool is active. */
  function clickItem(ev, id) {
    L.DomEvent.stopPropagation(ev);
    if (S.tool !== 'select') { onMapClick(ev); return; }
    selectItem(id);
  }

  function selectItem(id) {
    if (S.tool !== 'select') return;
    S.selectedId = id;
    render();
    renderPanel();
  }

  function divIcon(html, w, h = w, cls = '') {
    return L.divIcon({ className: `ce ${cls}`, html, iconSize: [w, h], iconAnchor: [w / 2, h / 2] });
  }

  function dragMarker(marker, item, { onDrag, onEnd } = {}) {
    marker.on('click', (ev) => clickItem(ev, item.id));
    if (!canDrag()) return;
    marker.on('dragstart', () => { S.selectedId = item.id; });
    if (onDrag) marker.on('drag', (ev) => onDrag(ev.target.getLatLng()));
    marker.on('dragend', (ev) => {
      const p = ev.target.getLatLng();
      if (onEnd) onEnd(p);
      else change(() => { item.lat = p.lat; item.lng = p.lng; });
    });
  }

  /** Icon for a point element. Returns { icon, size } (size in px, for the selection ring). */
  function pointIcon(item, isSel) {
    const m = mpp();
    if (item.type === 'cone') {
      const s = Math.max(CONE_BASE / m, 9);
      return { icon: divIcon(`<div class="cone-ico${isSel ? ' sel' : ''}" style="width:${s}px;height:${s}px"></div>`, s), size: s };
    }
    if (item.type === 'pointer') {
      const len = Math.max(0.7 / m, 16);
      const w = Math.max(CONE_BASE / m, 7);
      return { icon: divIcon(`<div class="rot${isSel ? ' sel' : ''}" style="transform:rotate(${item.heading}deg)"><svg width="${len}" height="${len}" viewBox="0 0 ${len} ${len}"><polygon points="${len / 2},1 ${len / 2 + w / 2},${len - 1} ${len / 2 - w / 2},${len - 1}" fill="#f26b1d" stroke="#fff" stroke-width="1.2"/></svg></div>`, len), size: len };
    }
    if (item.type === 'station') {
      const n = S.info?.stationNumbers.get(item.id) ?? '?';
      return { icon: divIcon(`<div class="station-ico${isSel ? ' sel' : ''}">${n}</div>`, 26), size: 26 };
    }
    const color = item.color || '#f26b1d';
    const label = escapeHtml(item.label || '');
    return { icon: divIcon(`<div class="custom-ico${isSel ? ' sel' : ''}"><span class="dot" style="background:${color}"></span>${label ? `<span class="lbl">${label}</span>` : ''}</div>`, 16, 16), size: 16 };
  }

  /** A bold ring around the selected element so it's easy to spot on busy imagery. */
  function addSelectionRing(latlng, size) {
    const d = Math.min(Math.max(size + 14, 26), 140);
    const ring = L.marker(latlng, { icon: divIcon(`<div class="sel-ring" style="width:${d}px;height:${d}px"></div>`, d), interactive: false, keyboard: false, zIndexOffset: 100 });
    ring.addTo(layer);
    return ring;
  }

  /**
   * Rotation grabber placed ahead of the element along its heading.
   * onLive(heading) previews while dragging; the change is committed on release.
   */
  function addRotateGrabber(item, sizePx, onLive) {
    const distM = (sizePx / 2 + 22) * mpp();
    const pos = offsetLL(item, item.heading, distM, 0);
    const h = L.marker([pos.lat, pos.lng], { icon: divIcon(ROTATE_HTML, 24), draggable: true, keyboard: false, zIndexOffset: 1200, title: 'Drag to rotate' });
    const f = makeFrame(item.lat, item.lng);
    let heading = item.heading;
    h.on('click', (ev) => L.DomEvent.stopPropagation(ev));
    h.on('drag', (ev) => {
      heading = Math.round(headingOf(f.toXY(ev.target.getLatLng())));
      onLive(heading);
    });
    h.on('dragend', () => change(() => { item.heading = normHeading(heading); }));
    h.addTo(layer);
    return h;
  }

  function renderPoint(item) {
    const isSel = item.id === S.selectedId;
    const { icon, size } = pointIcon(item, isSel);
    const marker = L.marker([item.lat, item.lng], { icon, draggable: canDrag(), keyboard: false, zIndexOffset: item.type === 'station' ? 600 : 400 });
    let ring = null;
    if (isSel) ring = addSelectionRing([item.lat, item.lng], size);
    dragMarker(marker, item, { onDrag: ring ? (p) => ring.setLatLng(p) : null });
    marker.addTo(layer);
    if (isSel && canDrag() && item.type === 'pointer') {
      addRotateGrabber(item, size, (h) => marker.setIcon(pointIcon({ ...item, heading: h }, true).icon));
    }
  }

  function gateHtml(item, isSel) {
    const m = mpp();
    const c = Math.max(CONE_BASE / m, 7);
    const half = Math.max((item.width / 2 + CONE_BASE / 2) / m, 10);
    const size = Math.ceil(2 * half + c + 16);
    const mid = size / 2;
    const line = item.type === 'start' ? '#46a758' : item.type === 'finish' ? '#ffffff' : '#ffffff';
    const dash = item.type === 'gate' ? '3 3' : item.type === 'finish' ? '4 4' : '';
    const coneRect = (x) => `<rect x="${x - c / 2}" y="${mid - c / 2}" width="${c}" height="${c}" rx="1.5" fill="#f26b1d" stroke="#fff" stroke-width="1"/>`;
    const arrow = `<polygon points="${mid},${mid - 9} ${mid + 5},${mid - 2} ${mid - 5},${mid - 2}" fill="${item.type === 'start' ? '#46a758' : '#ffffff'}" stroke="#000" stroke-opacity=".35" stroke-width=".8"/>`;
    const finishStripe = item.type === 'finish'
      ? `<line x1="${mid - half}" y1="${mid}" x2="${mid + half}" y2="${mid}" stroke="#111" stroke-width="3" stroke-dasharray="4 4" stroke-dashoffset="4"/>` : '';
    const svg = `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      <line x1="${mid - half}" y1="${mid}" x2="${mid + half}" y2="${mid}" stroke="${line}" stroke-width="${item.type === 'gate' ? 1.5 : 3}" ${dash ? `stroke-dasharray="${dash}"` : ''}/>
      ${finishStripe}${arrow}${coneRect(mid - half)}${coneRect(mid + half)}</svg>`;
    const label = item.type === 'gate' ? '' : `<span class="gate-lbl ${item.type}">${item.type === 'start' ? 'START' : 'FINISH'}</span>`;
    return { html: `<div class="gate-wrap${isSel ? ' sel' : ''}"><div class="rot" style="transform:rotate(${item.heading}deg)">${svg}</div>${label}</div>`, size };
  }

  function lightsHtml(item, isSel) {
    const m = mpp();
    const half = Math.max((item.width / 2 + CONE_BASE + (item.lightSpread || 0)) / m, 14);
    const size = Math.ceil(2 * half + 14);
    const mid = size / 2;
    const post = (x) => `<rect x="${x - 4}" y="${mid - 4}" width="8" height="8" fill="#ffd23f" stroke="#111" stroke-width="1"/>`;
    const svg = `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><line x1="${mid - half}" y1="${mid}" x2="${mid + half}" y2="${mid}" stroke="#ffd23f" stroke-width="1.5" stroke-dasharray="2 3"/>${post(mid - half)}${post(mid + half)}</svg>`;
    return { html: `<div class="${isSel ? 'sel' : ''}"><div class="rot" style="transform:rotate(${item.heading}deg)">${svg}</div></div>`, size };
  }

  function renderGate(item) {
    const isSel = item.id === S.selectedId;
    const g = gateHtml(item, isSel);
    const marker = L.marker([item.lat, item.lng], { icon: divIcon(g.html, g.size, g.size, 'gate'), draggable: canDrag(), keyboard: false, zIndexOffset: 300 });
    let lights = null;
    if (item.type === 'start' || item.type === 'finish') {
      const t = timingLights(item);
      const lh = lightsHtml(item, isSel);
      lights = L.marker([t.center.lat, t.center.lng], {
        icon: divIcon(lh.html, lh.size, lh.size, 'lights'), draggable: canDrag(), keyboard: false, zIndexOffset: 350,
        title: `Timing lights: ${formatShort(item.lightDistance)} after the ${item.type} gate`,
      });
      lights.on('click', (ev) => clickItem(ev, item.id));
      if (canDrag()) {
        const f = makeFrame(item.lat, item.lng);
        const toOffsets = (p) => {
          const q = f.toXY(p);
          const d = dirVec(item.heading);
          const r = rightVec(item.heading);
          return { lightDistance: Math.max(0, q.x * d.x + q.y * d.y), lightOffset: q.x * r.x + q.y * r.y };
        };
        lights.on('drag', (ev) => {
          const o = toOffsets(ev.target.getLatLng());
          lights.setTooltipContent?.(formatShort(o.lightDistance));
          updateLightsReadout(o);
        });
        lights.on('dragend', (ev) => {
          const o = toOffsets(ev.target.getLatLng());
          S.selectedId = item.id;
          change(() => Object.assign(item, o));
        });
      }
      lights.bindTooltip(formatShort(item.lightDistance), { permanent: isSel, direction: 'right', offset: [10, 0], className: 'dim-label' });
      lights.addTo(layer);
    }
    let ring = null;
    if (isSel) ring = addSelectionRing([item.lat, item.lng], Math.min(g.size, 120));
    dragMarker(marker, item, {
      onDrag: (p) => {
        if (ring) ring.setLatLng(p);
        if (!lights) return;
        const t = timingLights({ ...item, lat: p.lat, lng: p.lng });
        lights.setLatLng([t.center.lat, t.center.lng]);
      },
    });
    marker.addTo(layer);
    if (isSel && canDrag()) {
      addRotateGrabber(item, Math.min(g.size, 120), (h) => {
        const tmp = { ...item, heading: h };
        const gg = gateHtml(tmp, true);
        marker.setIcon(divIcon(gg.html, gg.size, gg.size, 'gate'));
        if (lights) {
          const t = timingLights(tmp);
          const lh = lightsHtml(tmp, true);
          lights.setLatLng([t.center.lat, t.center.lng]);
          lights.setIcon(divIcon(lh.html, lh.size, lh.size, 'lights'));
        }
      });
    }
  }

  function updateLightsReadout(o) {
    const d = document.getElementById('lights-readout');
    if (d) d.textContent = `${formatShort(o.lightDistance)} after gate, offset ${formatShort(Math.abs(o.lightOffset))} ${o.lightOffset >= 0 ? 'right' : 'left'}`;
  }

  const BOX_STYLE = {
    trailer: { color: '#ffffff', fillColor: '#8d939c', fillOpacity: 0.9 },
    parking: { color: '#7fb2ff', fillColor: '#3e9bff', fillOpacity: 0.18, dashArray: '6 4' },
    grid: { color: '#f26b1d', fillColor: '#f26b1d', fillOpacity: 0.16, dashArray: '6 4' },
    restricted: { color: '#ff4d4f', fillColor: '#ff4d4f', fillOpacity: 0.35, dashArray: '8 5', className: 'zone-restricted' },
  };

  function renderBox(item) {
    const isSel = item.id === S.selectedId;
    const style = BOX_STYLE[item.type];
    const corners = boxCorners(item, item.heading, item.length, item.width);
    const poly = L.polygon(corners.map((c) => [c.lat, c.lng]), {
      ...style, weight: isSel ? 3 : 2, color: isSel ? '#f26b1d' : style.color, bubblingMouseEvents: false,
    });
    poly.on('click', (ev) => clickItem(ev, item.id));
    const boxText = item.type === 'trailer' ? trailerLabel(item) : (item.label || TYPES[item.type].label);
    poly.bindTooltip(escapeHtml(boxText), { permanent: true, direction: 'center', className: 'box-label' });
    poly.addTo(layer);

    if (!(isSel && canDrag())) {
      // Unselected boxes can still be dragged by their center in edit mode.
      if (canDrag()) {
        const mover = L.marker([item.lat, item.lng], { icon: divIcon('<div class="box-grip"></div>', 14), draggable: true, keyboard: false, zIndexOffset: 200 });
        dragMarker(mover, item, { onDrag: (p) => poly.setLatLngs(boxCorners({ lat: p.lat, lng: p.lng }, item.heading, item.length, item.width).map((c) => [c.lat, c.lng])) });
        mover.addTo(layer);
      }
      return;
    }

    // Selected in edit mode: move, rotate, and resize handles.
    const live = { ...item };
    const handles = {
      move: L.marker([0, 0], { icon: divIcon('<div class="handle-move small"><svg viewBox="0 0 24 24" width="12" height="12"><path d="M12 2l3 3h-2v6h6V9l3 3-3 3v-2h-6v6h2l-3 3-3-3h2v-6H5v2l-3-3 3-3v2h6V5H9z" fill="#fff"/></svg></div>', 22), draggable: true, zIndexOffset: 1000 }),
      rotate: L.marker([0, 0], { icon: divIcon(ROTATE_HTML, 24), draggable: true, zIndexOffset: 1000 }),
      len: L.marker([0, 0], { icon: divIcon('<div class="handle"></div>', 14), draggable: true, zIndexOffset: 1000 }),
      wid: L.marker([0, 0], { icon: divIcon('<div class="handle"></div>', 14), draggable: true, zIndexOffset: 1000 }),
    };
    function place(skip) {
      const pos = {
        move: live,
        rotate: offsetLL(live, live.heading, live.length / 2 + Math.max(4, 26 * mpp()), 0),
        len: offsetLL(live, live.heading, -live.length / 2, 0),
        wid: offsetLL(live, live.heading, 0, live.width / 2),
      };
      for (const [k, h] of Object.entries(handles)) if (k !== skip) h.setLatLng([pos[k].lat, pos[k].lng]);
    }
    const local = (p) => { const f = makeFrame(live.lat, live.lng); return f.toXY({ lat: p.lat, lng: p.lng }); };
    handles.move.on('drag', (ev) => { const p = ev.target.getLatLng(); live.lat = p.lat; live.lng = p.lng; poly.setLatLngs(boxCorners(live, live.heading, live.length, live.width).map((c) => [c.lat, c.lng])); place('move'); });
    handles.rotate.on('drag', (ev) => { live.heading = Math.round(headingOf(local(ev.target.getLatLng()))); poly.setLatLngs(boxCorners(live, live.heading, live.length, live.width).map((c) => [c.lat, c.lng])); place('rotate'); });
    handles.len.on('drag', (ev) => { const q = local(ev.target.getLatLng()); const d = dirVec(live.heading); live.length = Math.max(1, 2 * Math.abs(q.x * d.x + q.y * d.y)); poly.setLatLngs(boxCorners(live, live.heading, live.length, live.width).map((c) => [c.lat, c.lng])); place('len'); });
    handles.wid.on('drag', (ev) => { const q = local(ev.target.getLatLng()); const r = rightVec(live.heading); live.width = Math.max(1, 2 * Math.abs(q.x * r.x + q.y * r.y)); poly.setLatLngs(boxCorners(live, live.heading, live.length, live.width).map((c) => [c.lat, c.lng])); place('wid'); });
    for (const h of Object.values(handles)) {
      h.on('dragend', () => change(() => Object.assign(item, { lat: live.lat, lng: live.lng, heading: normHeading(live.heading), length: live.length, width: live.width })));
      h.addTo(layer);
    }
    place();
  }

  function renderPath(item) {
    const isSel = item.id === S.selectedId;
    const info = S.info;
    const latlngs = info?.pathLL?.length ? info.pathLL.map((p) => [p.lat, p.lng]) : item.points.map((p) => [p.lat, p.lng]);
    const line = L.polyline(latlngs, {
      color: isSel ? '#9be1ff' : '#38bdf8', weight: isSel ? 6 : 4, opacity: 0.95, bubblingMouseEvents: false, lineJoin: 'round',
    });
    line.on('click', (ev) => clickItem(ev, item.id));
    line.addTo(layer);

    // Direction chevrons every ~100 ft
    if (info?.pathXY?.length >= 2) {
      const spacing = Math.max(30, 60 * mpp());
      for (const s of samplesAlong(info.pathXY, spacing)) {
        const p = info.frame.toLL(s);
        L.marker([p.lat, p.lng], {
          icon: divIcon(`<div class="rot" style="transform:rotate(${s.heading}deg)"><svg width="14" height="14" viewBox="0 0 14 14"><path d="M3 10 L7 4 L11 10" fill="none" stroke="#0b2a3a" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M3 10 L7 4 L11 10" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></div>`, 14),
          interactive: false, keyboard: false,
        }).addTo(layer);
      }
    }

    if (!isSel || !editing()) return;
    // Vertex handles: drag to move, right-click to delete.
    item.points.forEach((pt, i) => {
      const h = L.marker([pt.lat, pt.lng], { icon: divIcon(`<div class="vertex${i === 0 ? ' first' : ''}" title="${i === 0 ? 'Path start' : 'Drag to move. Right-click to delete.'}"></div>`, 12), draggable: true, keyboard: false, zIndexOffset: 900 });
      h.on('dragend', (ev) => { const p = ev.target.getLatLng(); change(() => { item.points[i] = { lat: p.lat, lng: p.lng }; }); });
      h.on('contextmenu', (ev) => {
        L.DomEvent.preventDefault(ev.originalEvent);
        if (item.points.length <= 2) { toast('A path needs at least 2 points. Delete the whole path instead.'); return; }
        change(() => item.points.splice(i, 1));
      });
      h.on('click', (ev) => L.DomEvent.stopPropagation(ev));
      h.addTo(layer);
    });
    // Midpoint handles: drag to insert a new point.
    for (let i = 1; i < item.points.length; i++) {
      const a = item.points[i - 1];
      const b = item.points[i];
      const mid = { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 };
      const h = L.marker([mid.lat, mid.lng], { icon: divIcon('<div class="vertex mid" title="Drag to add a point"></div>', 10), draggable: true, keyboard: false, zIndexOffset: 800 });
      h.on('dragend', (ev) => { const p = ev.target.getLatLng(); change(() => item.points.splice(i, 0, { lat: p.lat, lng: p.lng })); });
      h.on('click', (ev) => L.DomEvent.stopPropagation(ev));
      h.addTo(layer);
    }
  }

  // ---------- Sidebar ----------
  function renderSidebar() {
    if (!S.active) return;
    clear(sidebar);
    const head = el('div', { class: 'side-head' },
      el('button', { class: 'link-btn', style: 'text-align:left', onclick: () => hooks.requestMode('location') }, '‹ ', S.venue.name || 'Venue'),
    );
    const sel = el('select', { 'aria-label': 'Course' });
    if (!S.courses.length) sel.append(el('option', { value: '' }, 'No courses yet'));
    for (const c of S.courses) sel.append(el('option', { value: c.id, selected: c.id === S.course?.id }, c.name + (c.published ? '' : ' (private)')));
    sel.addEventListener('change', async () => {
      const target = S.courses.find((c) => c.id === sel.value);
      if (!(await resolveUnsaved())) { sel.value = S.course?.id || ''; return; }
      openCourse(target);
    });
    head.append(el('div', { class: 'row' }, sel,
      S.editMode && canAdd() ? el('button', { class: 'btn btn-small', title: 'New course', onclick: newCourse }, '+ New') : null));
    sidebar.append(head);

    const body = el('div', { class: 'side-scroll' });
    if (!S.draft) {
      body.append(el('p', { class: 'empty' }, S.editMode && canAdd() ? 'Create a course to start laying it out.' : 'This venue has no courses to show.'));
    } else if (editing()) {
      const tools = el('div', { class: 'toolbox' });
      tools.append(el('div', { class: 'tool-row' },
        el('button', { class: 'tool' + (S.tool === 'select' ? ' active' : ''), onclick: () => setTool('select') }, toolIcon('select'), 'Select / move'),
        el('button', { class: 'icon-btn', title: 'Undo (Ctrl+Z)', disabled: !S.history.length, onclick: undo, html: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M9 14L4 9l5-5M4 9h11a5 5 0 010 10h-3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>' }),
        el('button', { class: 'icon-btn', title: 'Redo (Ctrl+Y)', disabled: !S.future.length, onclick: redo, html: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M15 14l5-5-5-5M20 9H9a5 5 0 000 10h3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>' }),
      ));
      for (const g of TOOLS) {
        tools.append(el('div', { class: 'tool-group' }, g.group));
        tools.append(el('div', { class: 'tool-grid' }, g.items.map(([type, label]) =>
          el('button', { class: 'tool' + (S.tool === type ? ' active' : ''), onclick: () => setTool(S.tool === type ? 'select' : type) }, toolIcon(type), label))));
      }
      body.append(tools);
    }
    if (S.draft) body.append(summaryBlock());
    sidebar.append(body);
  }

  function summaryBlock() {
    const info = S.info;
    const c = info.counts;
    const n = (t) => els().filter((x) => x.type === t).length;
    const rows = [
      ['Course length', info.length ? formatLength(info.length) : '-'],
      ['Cones needed', `${c.totalCones}`],
      ['  Loose cones', `${c.cones}`],
      ['  Pointers', `${c.pointers}`],
      ['  Gates', `${c.gates} (${c.gates * 2} cones)`],
      ['Start / Finish', `${n('start') ? 'Yes' : 'No'} / ${n('finish') ? 'Yes' : 'No'}`],
      ['Corner stations', `${c.stations}`],
      ['Trailers', `${n('trailer')}`],
    ];
    return el('div', { class: 'summary' },
      el('div', { class: 'tool-group' }, 'Summary'),
      el('div', { class: 'kv summary-kv' }, rows.flatMap(([k, v]) => [el('div', { class: 'k' + (k.startsWith('  ') ? ' sub' : '') }, k.trim()), el('div', {}, v)])));
  }

  function toolIcon(type) {
    const icons = {
      select: '<path d="M5 3l14 8-6 1.5L10 19z" fill="currentColor"/>',
      path: '<path d="M3 18c4 0 4-12 9-12s5 12 9 12" fill="none" stroke="#38bdf8" stroke-width="2.6" stroke-linecap="round"/>',
      cone: '<rect x="7" y="7" width="10" height="10" rx="2" fill="#f26b1d" stroke="#fff" stroke-width="1.3"/>',
      pointer: '<polygon points="12,3 17,20 7,20" fill="#f26b1d" stroke="#fff" stroke-width="1.3"/>',
      gate: '<rect x="2" y="9" width="6" height="6" rx="1" fill="#f26b1d"/><rect x="16" y="9" width="6" height="6" rx="1" fill="#f26b1d"/><line x1="8" y1="12" x2="16" y2="12" stroke="#fff" stroke-dasharray="2 2"/>',
      start: '<rect x="2" y="9" width="6" height="6" rx="1" fill="#f26b1d"/><rect x="16" y="9" width="6" height="6" rx="1" fill="#f26b1d"/><line x1="8" y1="12" x2="16" y2="12" stroke="#46a758" stroke-width="3"/>',
      finish: '<rect x="2" y="9" width="6" height="6" rx="1" fill="#f26b1d"/><rect x="16" y="9" width="6" height="6" rx="1" fill="#f26b1d"/><line x1="8" y1="12" x2="16" y2="12" stroke="#fff" stroke-width="3" stroke-dasharray="2 2"/>',
      trailer: '<rect x="2" y="7" width="17" height="10" rx="1.5" fill="#8d939c" stroke="#fff" stroke-width="1.2"/><path d="M19 12h3" stroke="#fff" stroke-width="1.5"/>',
      parking: '<rect x="3" y="5" width="18" height="14" rx="2" fill="none" stroke="#7fb2ff" stroke-width="2" stroke-dasharray="3 2"/><text x="12" y="16" font-size="10" text-anchor="middle" fill="#7fb2ff" font-weight="700">P</text>',
      grid: '<rect x="3" y="5" width="18" height="14" rx="2" fill="none" stroke="#f26b1d" stroke-width="2" stroke-dasharray="3 2"/><path d="M8 9h3M13 9h3M8 13h3M13 13h3" stroke="#f26b1d" stroke-width="2"/>',
      restricted: '<rect x="3" y="5" width="18" height="14" rx="2" fill="none" stroke="#ff4d4f" stroke-width="2"/><path d="M6 16L12 8M10 17l7-10M3 12l4-6" stroke="#ff4d4f" stroke-width="1.6"/>',
      station: '<circle cx="12" cy="12" r="8" fill="#2f3237" stroke="#f26b1d" stroke-width="2"/><text x="12" y="16" font-size="10" text-anchor="middle" fill="#fff" font-weight="700">1</text>',
      custom: '<circle cx="12" cy="12" r="6" fill="#ffd23f" stroke="#fff" stroke-width="1.5"/>',
    };
    return el('span', { class: 'tool-ico', html: `<svg viewBox="0 0 24 24" width="20" height="20">${icons[type] || ''}</svg>` });
  }

  // ---------- Panel ----------
  function renderPanel() {
    if (!S.active) return;
    clear(panel);
    panel.hidden = false;
    if (!S.draft) {
      panel.append(el('div', { class: 'panel-section' }, el('h2', { style: 'margin:0 0 8px;font-size:18px' }, 'Course Setup'),
        el('p', { class: 'muted', style: 'margin:0' }, S.editMode && canAdd() ? 'Click "+ New" in the left panel to create a course for this venue.' : (canAdd() ? 'Switch to Editing to create a course.' : 'No courses are shared for this venue yet.'))));
      return;
    }
    const sel = selected();
    if (sel) panel.append(...elementPanel(sel));
    else panel.append(...coursePanel());
  }

  function numberField(label, meters, onCommit, { min = 0, step = 0.5, hint = '' } = {}) {
    const input = el('input', { type: 'number', step, min, value: toUnit(meters, 2), disabled: !editing() });
    input.addEventListener('change', () => {
      const v = parseFloat(input.value);
      if (!Number.isFinite(v) || v < min) { input.value = toUnit(meters, 2); return; }
      onCommit(fromUnit(v));
    });
    return el('label', { class: 'field' }, el('span', {}, `${label} (${lengthUnit()})`), input, hint ? el('div', { class: 'faint', style: 'margin-top:3px' }, hint) : null);
  }

  function headingField(item) {
    const input = el('input', { type: 'number', min: 0, max: 359, step: 1, value: Math.round(item.heading), disabled: !editing() });
    input.addEventListener('change', () => {
      const v = parseFloat(input.value);
      if (!Number.isFinite(v)) { input.value = Math.round(item.heading); return; }
      change(() => { item.heading = normHeading(v); });
    });
    const align = editing() && S.info?.pathXY?.length && TYPES[item.type].kind !== 'box'
      ? el('button', { type: 'button', class: 'btn btn-small', onclick: () => {
        const pr = projectOnPolyline(S.info.pathXY, S.info.frame.toXY(item));
        change(() => { item.heading = Math.round(pr.heading * 10) / 10; });
      } }, 'Align to path') : null;
    return el('label', { class: 'field' }, el('span', {}, 'Direction (degrees, 0 = north)'), el('div', { class: 'row' }, input, align),
      editing() ? el('div', { class: 'faint', style: 'margin-top:3px' }, 'Press R / Shift+R to rotate 15°.') : null);
  }

  function textField(label, value, onCommit, maxlength = 60) {
    const input = el('input', { type: 'text', value, maxlength, disabled: !editing() });
    input.addEventListener('change', () => onCommit(input.value.trim()));
    return el('label', { class: 'field' }, el('span', {}, label), input);
  }

  function elementPanel(item) {
    const def = TYPES[item.type];
    const out = [];
    const title = item.type === 'station' ? `Corner station ${S.info.stationNumbers.get(item.id) ?? ''}` : def.label;
    out.push(el('div', { class: 'panel-section' },
      el('div', { class: 'panel-title' }, el('h2', {}, title),
        el('button', { class: 'icon-btn', title: 'Back to course', 'aria-label': 'Back to course', onclick: () => { S.selectedId = null; render(); renderPanel(); },
          html: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>' })),
      el('div', { class: 'faint', style: 'margin-top:4px' }, GROUPS[def.group])));

    const sec = el('div', { class: 'panel-section' });
    if (def.kind === 'path') {
      sec.append(
        el('div', { class: 'stat-grid' },
          el('div', { class: 'stat' }, el('div', { class: 'k' }, 'Length'), el('div', { class: 'v' }, formatLength(S.info.length))),
          el('div', { class: 'stat' }, el('div', { class: 'k' }, 'Points'), el('div', { class: 'v' }, String(item.points.length)))),
      );
      if (editing()) {
        const smooth = el('input', { type: 'checkbox', checked: item.smooth });
        smooth.addEventListener('change', () => change(() => { item.smooth = smooth.checked; }));
        sec.append(
          el('label', { class: 'switch', style: 'margin-top:14px' }, smooth, el('span', {}, 'Smooth curves')),
          el('p', { class: 'faint' }, 'Drag a point to move it, drag a small dot between points to add one, right-click a point to delete it. The first point (outlined) is where the course begins.'),
          el('div', { class: 'panel-actions' },
            el('button', { class: 'btn btn-small', onclick: () => setTool('path') }, 'Add points to end'),
            el('button', { class: 'btn btn-small', onclick: () => change(() => item.points.reverse()) }, 'Reverse direction')),
        );
      }
    }
    if (def.kind === 'gate' || item.type === 'pointer') sec.append(headingField(item));
    if (def.kind === 'gate') {
      sec.append(numberField('Gate opening', item.width, (m) => change(() => { item.width = m; }), { min: 1, hint: 'Clear space between the two cones.' }));
    }
    if (item.type === 'start' || item.type === 'finish') {
      sec.append(
        el('h3', { style: 'margin-top:8px' }, 'Timing lights'),
        el('div', { class: 'faint', id: 'lights-readout', style: 'margin-bottom:10px' },
          `${formatShort(item.lightDistance)} after gate, offset ${formatShort(Math.abs(item.lightOffset || 0))} ${item.lightOffset >= 0 ? 'right' : 'left'}`),
        numberField('Distance after gate', item.lightDistance, (m) => change(() => { item.lightDistance = m; }), { min: 0, step: 0.25 }),
        numberField('Offset (+ right, − left)', item.lightOffset || 0, (m) => change(() => { item.lightOffset = m; }), { min: -1000, step: 0.25 }),
        numberField('Light posts outside cones', item.lightSpread || 0, (m) => change(() => { item.lightSpread = m; }), { min: 0, step: 0.5 }),
        editing() ? el('p', { class: 'faint', style: 'margin:0' }, 'You can also drag the yellow light bar on the map.') : null,
      );
    }
    if (item.type === 'trailer') {
      const tick = (key, text) => {
        const cb = el('input', { type: 'checkbox', checked: !!item[key], disabled: !editing() });
        cb.addEventListener('change', () => change(() => { item[key] = cb.checked; }));
        return el('label', { class: 'check' }, cb, el('span', {}, text));
      };
      sec.append(el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Used for'),
        el('div', { class: 'row', style: 'justify-content:flex-start;gap:16px' }, tick('timing', 'Timing'), tick('registration', 'Registration'))));
    }
    if (def.kind === 'box') {
      sec.append(
        item.type !== 'trailer' ? textField('Label', item.label || '', (v) => change(() => { item.label = v; })) : null,
        numberField('Length', item.length, (m) => change(() => { item.length = m; }), { min: 1 }),
        numberField('Width', item.width, (m) => change(() => { item.width = m; }), { min: 1 }),
        headingField(item),
        editing() ? el('p', { class: 'faint', style: 'margin:0' }, 'On the map: drag the center to move, the round handle to rotate, and the square handles to resize.') : null,
      );
    }
    if (item.type === 'station') {
      sec.append(
        el('p', { class: 'muted', style: 'margin-top:0' }, S.info.pathXY.length ? 'Numbered automatically by its position along the course, starting from the start.' : 'Draw the course path to number stations along it. Until then they are numbered in the order placed.'),
        textField('Note (optional)', item.label || '', (v) => change(() => { item.label = v; })),
      );
    }
    if (item.type === 'custom') {
      const color = el('select', { disabled: !editing() }, CUSTOM_COLORS.map(([v, n]) => el('option', { value: v, selected: v === item.color }, n)));
      color.addEventListener('change', () => change(() => { item.color = color.value; }));
      sec.append(textField('Label', item.label || '', (v) => change(() => { item.label = v; })), el('label', { class: 'field' }, el('span', {}, 'Color'), color));
    }
    if (item.type === 'cone') sec.append(el('p', { class: 'muted', style: 'margin:0' }, `Cone base ${formatShort(CONE_BASE)} square, drawn to scale when zoomed in.`));
    if (sec.childNodes.length) out.push(sec);

    if (editing()) {
      out.push(el('div', { class: 'panel-section' }, el('div', { class: 'panel-actions' },
        def.kind !== 'path' && !def.single ? el('button', { class: 'btn btn-small', onclick: () => duplicate(item) }, 'Duplicate') : null,
        el('button', { class: 'btn btn-small btn-danger', onclick: removeSelected }, 'Delete'))));
    }
    return out;
  }

  function coursePanel() {
    const d = S.draft;
    const out = [];
    const head = el('div', { class: 'panel-section' });
    head.append(el('div', { class: 'panel-title' }, el('h2', {}, d.name || 'Untitled course')),
      el('div', { class: 'row', style: 'margin-top:8px;justify-content:flex-start' },
        S.course?.published ? el('span', { class: 'badge badge-ok', style: 'flex:none' }, 'Published') : el('span', { class: 'badge', style: 'flex:none' }, 'Private'),
        el('span', { class: 'faint', style: 'flex:none' }, S.venue.name),
        S.course?.ownerName ? el('span', { class: 'faint owner', style: 'flex:none' }, `By ${S.course.ownerName}`) : null));
    if (S.editMode && !canEditThis()) {
      head.append(el('div', { class: 'notice notice-muted', style: 'margin:12px 0 0' },
        'Only the person who created this course, or an admin, can edit it.',
        canAdd() ? ' Click "+ New" to make your own course here.' : ''));
      if (canDeleteThis()) head.append(el('div', { class: 'panel-actions', style: 'margin-top:10px' },
        el('button', { class: 'btn btn-small btn-danger', onclick: deleteCourse }, 'Delete course')));
    }
    out.push(head);

    const details = el('div', { class: 'panel-section' }, el('h3', {}, 'Details'));
    if (editing()) {
      const name = el('input', { type: 'text', value: d.name, maxlength: 120 });
      name.addEventListener('input', () => { d.name = name.value; markDirty(); });
      const notes = el('textarea', { rows: 4, placeholder: 'Event date, run direction, special instructions…' });
      notes.value = d.notes;
      notes.addEventListener('input', () => { d.notes = notes.value; markDirty(); });
      const pub = el('input', { type: 'checkbox', checked: d.published, disabled: !S.venue.published && !d.published });
      pub.addEventListener('change', () => { d.published = pub.checked; markDirty(); });
      details.append(
        el('label', { class: 'field' }, el('span', {}, 'Course name'), name),
        el('div', { class: 'field' }, el('span', {}, 'Event types'), eventTypeChecks({ value: d.eventTypes, onChange: (t) => { d.eventTypes = t; markDirty(); } })),
        el('label', { class: 'field' }, el('span', {}, 'Notes'), notes),
        el('label', { class: 'switch', title: S.venue.published ? '' : 'Publish the venue first' }, pub, el('span', {}, 'Published')),
        !S.venue.published ? el('p', { class: 'faint', style: 'margin:6px 0 0' }, 'Publish the venue (Location mode) before publishing courses.') : null,
      );
    } else {
      if (d.eventTypes?.length) details.append(el('div', { class: 'tags', style: 'margin-bottom:8px' }, tagPills(null, d.eventTypes)));
      details.append(d.notes ? el('div', { class: 'readonly-block' }, d.notes) : el('span', { class: 'faint' }, 'No notes.'));
    }
    out.push(details);

    if (editing()) {
      out.push(el('div', { class: 'panel-section' },
        el('div', { class: 'panel-actions' },
          el('span', { id: 'course-dirty', class: 'faint', style: 'flex-basis:100%', hidden: !S.dirty }, el('span', { class: 'dirty-dot' }), 'Unsaved changes'),
          el('button', { class: 'btn btn-primary', id: 'btn-course-save', disabled: !S.dirty, onclick: save }, 'Save course'),
          el('button', { class: 'btn', disabled: !S.dirty, id: 'btn-course-revert', onclick: async () => {
            if (await confirmDialog({ title: 'Revert changes?', message: 'All changes since the last save will be lost.', confirmText: 'Revert', danger: true })) discard();
          } }, 'Revert'),
          el('button', { class: 'btn btn-danger', style: 'margin-left:auto', onclick: deleteCourse }, 'Delete course')),
      ));
      out.push(el('div', { class: 'panel-section' }, el('h3', {}, 'Shortcuts'),
        el('div', { class: 'kv shortcuts' },
          el('div', { class: 'k' }, 'Esc'), el('div', {}, 'Stop placing / deselect'),
          el('div', { class: 'k' }, 'Delete'), el('div', {}, 'Remove selected'),
          el('div', { class: 'k' }, 'R'), el('div', {}, 'Rotate 15° (Shift+R back)'),
          el('div', { class: 'k' }, 'Ctrl+Z / Y'), el('div', {}, 'Undo / redo'),
          el('div', { class: 'k' }, 'Ctrl+S'), el('div', {}, 'Save'))));
    }
    return out;
  }

  function markDirty() {
    S.dirty = true;
    const ind = document.getElementById('course-dirty');
    if (ind) ind.hidden = false;
    ['btn-course-save', 'btn-course-revert'].forEach((id) => { const b = document.getElementById(id); if (b) b.disabled = false; });
  }

  // ---------- Element actions ----------
  function removeSelected() {
    const sel = selected();
    if (!sel) return;
    change(() => { S.draft.elements = els().filter((x) => x.id !== sel.id); }, { keepSelection: false });
  }

  function duplicate(item) {
    const copy = { ...cloneElements([item])[0], id: newId() };
    const shifted = offsetLL(item, 135, 3, 0); // 3 m to the south-east so it's visible
    copy.lat = shifted.lat;
    copy.lng = shifted.lng;
    change(() => els().push(copy));
    S.selectedId = copy.id;
    render();
    renderPanel();
  }

  // ---------- Course actions ----------
  async function newCourse() {
    if (!(await resolveUnsaved())) return;
    const name = await promptDialog({ title: 'New course', label: 'Course name', placeholder: 'e.g. Spring Points Event #1', confirmText: 'Create course' });
    if (!name) return;
    try {
      const c = await store.createCourse(S.venue.id, { name });
      S.courses.push(c);
      openCourse(c);
      setTool('path');
      toast('Course created. Start by drawing the path in driving order.');
    } catch (e) { toast(e.message, { error: true }); }
  }

  async function deleteCourse() {
    if (!S.course) return;
    const ok = await confirmDialog({ title: `Delete "${S.course.name}"?`, message: 'This permanently deletes the course layout. This cannot be undone.', confirmText: 'Delete course', danger: true });
    if (!ok) return;
    try {
      await store.deleteCourse(S.course.id);
      S.courses = S.courses.filter((c) => c.id !== S.course.id);
      S.dirty = false;
      openCourse(S.courses[0] || null);
      toast('Course deleted.');
    } catch (e) { toast(e.message, { error: true }); }
  }

  async function save() {
    if (!S.course || !S.draft) return true;
    if (!S.draft.name.trim()) { toast('Give the course a name before saving.', { error: true }); return false; }
    try {
      const saved = await store.updateCourse(S.course.id, {
        name: S.draft.name.trim(), notes: S.draft.notes, published: !!S.draft.published, eventTypes: S.draft.eventTypes || [], elements: cloneElements(els()),
      });
      S.courses = S.courses.map((c) => (c.id === saved.id ? saved : c));
      S.course = saved;
      S.dirty = false;
      renderSidebar();
      renderPanel();
      toast('Course saved.');
      return true;
    } catch (e) {
      toast(e.message, { error: true });
      return false;
    }
  }

  function discard() {
    const keepTool = S.tool;
    openCourse(S.course);
    if (keepTool !== 'select' && editing()) setTool(keepTool);
  }

  async function resolveUnsaved() {
    if (!S.dirty) return true;
    const choice = await hooks.askUnsaved(S.draft?.name || 'this course');
    if (choice === 'save') return save();
    if (choice === 'discard') { S.dirty = false; return true; }
    return false;
  }

  return {
    enter, exit, setEditMode,
    hasUnsaved: () => S.active && S.dirty,
    save, discardChanges: () => { S.dirty = false; },
    rerender: () => { if (S.active) { render(); renderSidebar(); renderPanel(); } },
    get courseId() { return S.course?.id || null; },
  };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
