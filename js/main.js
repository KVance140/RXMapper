// RX Mapper app controller: state, sidebar, venue panel, modes, and edit/view toggle.
import { createStore } from './store/store.js?v=202612161641';
import { createMap } from './ui/map.js?v=202612161641';
import { renderUserArea, openAuthModal } from './ui/auth.js?v=202612161641';
import { openAdminModal } from './ui/admin.js?v=202612161641';
import { el, clear, toast, confirmDialog, promptDialog, openModal } from './lib/dom.js?v=202612161641';
import { boundsSize, boundsCenter, findOverlaps } from './lib/geo.js?v=202612161641';
import { getUnits, setUnits, onUnitsChange, formatLength, formatArea } from './lib/units.js?v=202612161641';
import { createCourseMode } from './course/course-mode.js?v=202612161641';
import { createExportMode } from './export/export-mode.js?v=202612161641';
import { regionPicker, eventTypeChecks, tagPills, regionTag } from './ui/tags.js?v=202612161641';
import { REGIONS, STATES, regionsInState, regionLabel, EVENT_TYPES } from './lib/regions.js?v=202612161641';
import { createSimMode } from './sim/sim-mode.js?v=202612161641';
import { initMobileLayout } from './ui/mobile.js?v=202612161641';

const MODES = {
  location: { label: 'Location Setup', ready: true },
  course: { label: 'Course Setup', ready: true },
  export: { label: 'Export', ready: true },
  simulate: { label: 'Simulation', ready: true },
};

const state = {
  store: null,
  user: null,
  venues: [],
  selectedId: null,
  draft: null,        // editable copy of the selected venue (or a new one)
  isNew: false,
  dirty: false,
  editMode: false,
  mode: 'location',
  listTab: 'published',
  search: '',
  courses: [],
  dismissedOverlaps: new Set(),
  filterRegion: '',  // region number as string, or '' for any
  filterEvent: '',   // 'rallycross' | 'autocross' | ''
};

let map;
let courseMode;
let exportMode;
let simMode;
const $ = (id) => document.getElementById(id);

// ---------- Permissions ----------
const isApproved = () => state.user?.status === 'approved';
const isAdmin = () => isApproved() && state.user?.role === 'admin';
const canEditVenue = (v) => !!v && isApproved() && (isAdmin() || v.ownerId === state.user.uid);
// Any approved member can add their own course to a published venue (or one they own).
const canAddCourse = (v) => !!v && isApproved() && (isAdmin() || v.published || v.ownerId === state.user.uid);
const canEditCourse = (c) => !!c && isApproved() && (isAdmin() || c.ownerId === state.user.uid);
const canDeleteCourse = (c, v) => canEditCourse(c) || canEditVenue(v);
const selectedVenue = () => state.venues.find((v) => v.id === state.selectedId) || null;
const editingNow = () => state.editMode && (state.isNew || canEditVenue(selectedVenue()));

// ---------- Boot ----------
async function boot() {
  map = createMap($('map'), { onVenueClick: (id) => selectVenue(id) });
  try {
    state.store = await createStore();
  } catch (err) {
    console.error(err);
    toast('Could not connect to the database. Check js/config.js.', { error: true, ms: 8000 });
    return;
  }
  $('local-banner').hidden = state.store.mode !== 'local';
  map.invalidate();
  courseMode = createCourseMode({
    map, store: state.store, sidebar: $('sidebar'), panel: $('panel'),
    hooks: {
      requestMode: (mode, opts) => requestMode(mode, opts),
      askUnsaved,
      onCourseChange: (courseId) => setHash(state.selectedId, courseId),
      canAddCourse, canEditCourse, canDeleteCourse,
    },
  });
  exportMode = createExportMode({
    map, store: state.store, sidebar: $('sidebar'), panel: $('panel'),
    hooks: {
      requestMode: (mode, opts) => requestMode(mode, opts),
      onCourseChange: (courseId) => setHash(state.selectedId, courseId),
    },
  });

  simMode = createSimMode({
    map, store: state.store, sidebar: $('sidebar'), panel: $('panel'),
    hooks: {
      requestMode: (mode, opts) => requestMode(mode, opts),
      onCourseChange: (courseId) => setHash(state.selectedId, courseId),
    },
  });

  wireTopbar();
  initMobileLayout();
  wireSearch();
  onUnitsChange(() => { renderUnitsToggle(); renderPanel(); courseMode.rerender(); });
  renderUnitsToggle();

  state.store.onAuth(async (user) => {
    state.user = user;
    if (!isApproved() && state.editMode) state.editMode = false;
    if (state.listTab === 'mine' && !isApproved()) state.listTab = 'published';
    if (state.listTab === 'all' && !isAdmin()) state.listTab = isApproved() ? 'mine' : 'published';
    if (isApproved() && state.listTab === 'published' && !state._tabChosen) state.listTab = 'mine';
    renderUserArea($('user-area'), { store: state.store, user, onAdmin: () => openAdminModal(state.store, state.user) });
    renderEditToggle();
    await reloadVenues();
    showSelectedOnMap();
    if (state.mode === 'course' || state.mode === 'export' || state.mode === 'simulate') {
      const v = selectedVenue();
      if (!v) setMode('location');
      else if (state.mode === 'course') courseMode.setEditMode(state.editMode, canEditVenue(v));
      return;
    }
    const fromHash = venueIdFromHash();
    const courseFromHash = courseIdFromHash();
    if (fromHash && courseFromHash && !state._bootedCourse && state.venues.some((v) => v.id === fromHash)) {
      state._bootedCourse = true;
      await selectVenue(fromHash, { skipUnsavedCheck: true });
      setMode('course', { courseId: courseFromHash });
      return;
    }
    if (fromHash && state.venues.some((v) => v.id === fromHash) && state.selectedId !== fromHash) selectVenue(fromHash, { skipUnsavedCheck: true });
    else if (state.selectedId && !state.venues.some((v) => v.id === state.selectedId)) clearSelection();
    else { state.courses = []; renderPanel(); loadCourses(); }
  });

  window.addEventListener('hashchange', () => {
    const id = venueIdFromHash();
    if (state.mode === 'location' && id && id !== state.selectedId) selectVenue(id);
  });
  window.addEventListener('beforeunload', (e) => { if (state.dirty || courseMode.hasUnsaved()) { e.preventDefault(); e.returnValue = ''; } });
}

function venueIdFromHash() {
  const m = location.hash.match(/venue=([\w-]+)/);
  return m ? m[1] : null;
}
function courseIdFromHash() {
  const m = location.hash.match(/course=([\w-]+)/);
  return m ? m[1] : null;
}
function setHash(id, courseId = null) {
  const next = id ? `#venue=${id}${courseId ? `&course=${courseId}` : ''}` : '';
  if (location.hash !== next) history.replaceState(null, '', next || location.pathname + location.search);
}

async function reloadVenues() {
  try {
    state.venues = await state.store.listVenues();
  } catch (err) {
    toast(err.message, { error: true });
    state.venues = [];
  }
  renderSidebar();
  map.showVenues(state.venues, state.selectedId);
}

// ---------- Unsaved changes ----------
/** Returns true if it's OK to leave the current venue (saved, discarded, or nothing to lose). */
function askUnsaved(name) {
  return openModal((close) => el('div', {},
    el('div', { class: 'modal-head' }, el('h2', {}, 'Unsaved changes')),
    el('div', { class: 'modal-body' }, el('p', { class: 'muted', style: 'margin:0' }, `You have unsaved changes to "${name}".`)),
    el('div', { class: 'modal-foot' },
      el('button', { class: 'btn', onclick: () => close('cancel') }, 'Keep editing'),
      el('button', { class: 'btn btn-danger', onclick: () => close('discard') }, 'Discard'),
      el('button', { class: 'btn btn-primary', onclick: () => close('save') }, 'Save changes'),
    ),
  ));
}

async function resolveUnsaved() {
  if (state.mode === 'course' && courseMode.hasUnsaved()) {
    const choice = await askUnsaved('this course');
    if (choice === 'save') return courseMode.save();
    if (choice === 'discard') { courseMode.discardChanges(); return true; }
    return false;
  }
  if (!state.dirty) return true;
  const choice = await askUnsaved(state.draft?.name || 'this venue');
  if (choice === 'save') return saveDraft();
  if (choice === 'discard') { discardDraft(); return true; }
  return false;
}

function discardDraft() {
  state.dirty = false;
  if (state.isNew) { state.isNew = false; state.draft = null; map.clearSelected(); setHash(null); renderPanel(); renderSidebar(); return; }
  loadDraftFromSelected();
  showSelectedOnMap();
  renderPanel();
}

// ---------- Top bar ----------
function wireTopbar() {
  const brand = document.querySelector('.brand');
  brand.setAttribute('role', 'button');
  brand.setAttribute('tabindex', '0');
  brand.title = 'Back to the start';
  brand.addEventListener('click', goHome);
  brand.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goHome(); } });
  $('mode-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mode]');
    if (btn) requestMode(btn.dataset.mode);
  });

  $('edit-toggle').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-edit]');
    if (!btn || btn.disabled) return;
    const wantEdit = btn.dataset.edit === '1';
    if (wantEdit === state.editMode) return;
    if (!wantEdit && !(await resolveUnsaved())) return;
    state.editMode = wantEdit;
    renderEditToggle();
    if (state.mode === 'course') { courseMode.setEditMode(wantEdit, canEditVenue(selectedVenue())); return; }
    if (state.mode !== 'location') return;
    showSelectedOnMap();
    renderSidebar();
    renderPanel();
  });

  $('units-toggle').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-units]');
    if (btn) setUnits(btn.dataset.units);
  });

  $('btn-toggle-sidebar').addEventListener('click', () => $('sidebar').classList.toggle('open'));
}

/** Switch modes after the user confirms (and resolves unsaved changes). */
// Logo click: back to the opening overview with nothing selected.
async function goHome() {
  const ok = await confirmDialog({
    title: 'Go back to the start?',
    message: `You're leaving ${state.mode === 'location' && state.draft ? (state.draft.name || 'this venue') : MODES[state.mode].label}. The map returns to the overview with no venue selected.`,
    confirmText: 'Go to start',
  });
  if (!ok) return;
  if (!(await resolveUnsaved())) return;
  if (state.mode !== 'location') setMode('location');
  state.search = '';
  clearSelection();
  $('sidebar').classList.remove('open');
  map.home();
}

async function requestMode(target, opts = {}) {
  if (target === state.mode) return;
  const ok = await confirmDialog({
    title: `Switch to ${MODES[target].label}?`,
    message: `You're leaving ${MODES[state.mode].label}.`,
    confirmText: 'Switch mode',
  });
  if (!ok) return;
  if (!(await resolveUnsaved())) return;
  setMode(target, opts);
}

function setMode(mode, { courseId = null } = {}) {
  const prev = state.mode;
  // Carry the open course across Course and Export modes.
  const carryCourse = courseId
    || (prev === 'course' ? courseMode.courseId : prev === 'export' ? exportMode.courseId : prev === 'simulate' ? simMode.courseId : courseIdFromHash());
  state.mode = mode;
  document.querySelectorAll('.mode-tab').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  const ph = $('mode-placeholder');
  ph.hidden = true;
  // Editing only applies to Location and Course modes.
  $('edit-toggle').hidden = !(mode === 'location' || mode === 'course');
  if (prev === 'course' && mode !== 'course') courseMode.exit();
  if (prev === 'export' && mode !== 'export') exportMode.exit();
  if (prev === 'simulate' && mode !== 'simulate') simMode.exit();

  if (mode === 'location') {
    map.setLocationVisible(true);
    setHash(state.selectedId);
    renderSidebar();
    showSelectedOnMap();
    renderPanel();
    return;
  }
  map.setLocationVisible(false);
  if (mode === 'course' || mode === 'export' || mode === 'simulate') {
    const venue = selectedVenue();
    if (!venue || state.isNew) {
      clear($('panel')).hidden = true;
      clear($('sidebar'));
      showPlaceholder('Pick a venue first', `${MODES[mode].label} works inside a venue. Select or create a venue in Location Setup, then come back here.`, 'Pick a venue');
      return;
    }
    if (mode === 'course') courseMode.enter(venue, { courseId: carryCourse, canEdit: canEditVenue(venue), editMode: state.editMode });
    else if (mode === 'export') exportMode.enter(venue, { courseId: carryCourse });
    else simMode.enter(venue, { courseId: carryCourse });
    return;
  }
  const info = MODES[mode];
  clear(ph).append(el('div', { class: 'card' },
    el('span', { class: 'badge badge-accent' }, 'Coming soon'),
    el('h2', { style: 'margin-top:10px' }, info.label),
    el('p', { class: 'muted' }, info.note),
    el('button', { class: 'btn', onclick: () => requestMode('location') }, 'Back to Location Setup'),
  ));
  ph.hidden = false;
}

function showPlaceholder(title, text, buttonText) {
  const ph = $('mode-placeholder');
  clear(ph).append(el('div', { class: 'card' },
    el('h2', {}, title),
    el('p', { class: 'muted' }, text),
    el('button', { class: 'btn btn-primary', onclick: () => setMode('location') }, buttonText),
  ));
  ph.hidden = false;
}

function renderEditToggle() {
  const allowed = isApproved();
  $('edit-toggle').querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', (b.dataset.edit === '1') === state.editMode);
    if (b.dataset.edit === '1') {
      b.disabled = !allowed;
      b.title = allowed ? 'Turn on editing' : (state.user ? 'Your account is waiting for admin approval' : 'Sign in to edit');
    }
  });
  document.body.classList.toggle('is-editing', state.editMode);
}

function renderUnitsToggle() {
  $('units-toggle').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.units === getUnits()));
}

// ---------- Place search ----------
function parseCoords(text) {
  // Google Maps URL: .../@38.92,-95.67,1853m/...
  let m = text.match(/@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/);
  if (!m) m = text.trim().match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = parseFloat(m[1]);
  const lng = parseFloat(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

function wireSearch() {
  const form = $('map-search');
  const input = $('map-search-input');
  const results = $('search-results');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = input.value.trim();
    results.hidden = true;
    if (!q) return;
    const coords = parseCoords(q);
    if (coords) { map.flyTo(coords.lat, coords.lng, 17); return; }
    try {
      const data = await searchPlaces(q);
      clear(results);
      if (!data.length) { results.append(el('div', { class: 'faint', style: 'padding:8px 10px' }, 'No places found.')); }
      for (const r of data) {
        results.append(el('button', { type: 'button', onclick: () => { results.hidden = true; map.flyTo(r.lat, r.lng, r.zoom); } }, r.label));
      }
      results.hidden = false;
    } catch {
      toast('Place search is unavailable right now.', { error: true });
    }
  });
  document.addEventListener('click', (e) => { if (!form.contains(e.target)) results.hidden = true; });
}

// Place search, US only. Esri's geocoder knows rural house numbers on highways
// (for example "35900 MO-10") that OpenStreetMap often lacks; OpenStreetMap is the fallback.
const AREA_TYPES = new Set(['Locality', 'Postal', 'PostalExt', 'Subregion', 'Region', 'Zone', 'Neighborhood', 'District']);
async function searchPlaces(q) {
  try {
    const url = `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?f=json&countryCode=USA&maxLocations=5&outFields=Addr_type&singleLine=${encodeURIComponent(q)}`;
    const j = await (await fetch(url)).json();
    const hits = (j.candidates || []).filter((c) => c.score >= 80).map((c) => ({
      label: c.address, lat: c.location.y, lng: c.location.x,
      zoom: AREA_TYPES.has(c.attributes?.Addr_type) ? 13 : 17,
    }));
    const seen = new Set();
    const unique = hits.filter((h) => !seen.has(h.label) && seen.add(h.label));
    if (unique.length) return unique;
  } catch { /* fall back to OpenStreetMap */ }
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&countrycodes=us&q=${encodeURIComponent(q)}`;
  const data = await (await fetch(url, { headers: { Accept: 'application/json' } })).json();
  return data.map((r) => ({ label: r.display_name, lat: +r.lat, lng: +r.lon, zoom: 17 }));
}

async function reverseGeocode({ lat, lng }) {
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&lat=${lat}&lon=${lng}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  const r = await res.json();
  const a = r.address || {};
  const street = [a.house_number, a.road].filter(Boolean).join(' ');
  const city = a.city || a.town || a.village || a.hamlet || a.county || '';
  const stateZip = [a.state, a.postcode].filter(Boolean).join(' ');
  const parts = [street, city, stateZip].filter(Boolean);
  return parts.length ? parts.join(', ') : (r.display_name || '');
}

// ---------- Sidebar ----------
function visibleVenues() {
  let list = state.venues;
  if (state.listTab === 'mine') list = list.filter((v) => v.ownerId === state.user?.uid);
  else if (state.listTab === 'published') list = list.filter((v) => v.published);
  const q = state.search.trim().toLowerCase();
  if (q) list = list.filter((v) => `${v.name} ${v.address || ''} ${v.ownerName || ''}`.toLowerCase().includes(q));
  if (state.filterRegion) list = list.filter((v) => String(v.region ?? '') === state.filterRegion);
  if (state.filterEvent) list = list.filter((v) => (v.eventTypes || []).includes(state.filterEvent));
  return list;
}

function renderSidebar() {
  if (state.mode !== 'location') return;
  const side = clear($('sidebar'));
  const tabsDef = [];
  if (isApproved()) tabsDef.push(['mine', 'Mine']);
  tabsDef.push(['published', 'Published']);
  if (isAdmin()) tabsDef.push(['all', 'All']);

  const newBtn = state.editMode && isApproved()
    ? el('button', { class: 'btn btn-primary btn-small', onclick: startNewVenue }, '+ New venue')
    : null;

  const search = el('input', { type: 'search', placeholder: 'Filter venues', value: state.search, 'aria-label': 'Filter venues' });
  search.addEventListener('input', () => { state.search = search.value; renderVenueList(list); });

  // Tag filters: region (only regions used by venues you can see) and event type.
  const used = [...new Set(state.venues.map((v) => v.region).filter((r) => r != null && REGIONS[r]))]
    .sort((a, b) => regionLabel(a).localeCompare(regionLabel(b)));
  const regionFilter = el('select', { 'aria-label': 'Filter by SCCA region' },
    el('option', { value: '' }, 'Any region'),
    used.map((r) => el('option', { value: String(r), selected: String(r) === state.filterRegion }, regionLabel(r))));
  regionFilter.addEventListener('change', () => { state.filterRegion = regionFilter.value; renderVenueList(list); renderCourses(); });
  const eventFilter = el('select', { 'aria-label': 'Filter by event type' },
    el('option', { value: '' }, 'Any event'),
    EVENT_TYPES.map(([k, label]) => el('option', { value: k, selected: k === state.filterEvent }, label)));
  eventFilter.addEventListener('change', () => { state.filterEvent = eventFilter.value; renderVenueList(list); renderCourses(); });

  side.append(el('div', { class: 'side-head' },
    el('h2', {}, 'Venues', newBtn),
    tabsDef.length > 1 ? el('div', { class: 'tabs' }, tabsDef.map(([key, label]) =>
      el('button', { class: state.listTab === key ? 'active' : '', onclick: () => { state.listTab = key; state._tabChosen = true; renderSidebar(); } }, label))) : null,
    search,
    el('div', { class: 'filter-row' }, regionFilter, eventFilter),
  ));

  const list = el('ul', { class: 'venue-list' });
  side.append(list);
  renderVenueList(list);

  const foot = el('div', { class: 'side-foot' });
  if (!state.user) {
    foot.append(el('p', { class: 'faint', style: 'margin:0 0 8px' }, 'You are viewing published venues. Sign in to create your own.'),
      el('button', { class: 'btn btn-block', onclick: () => openAuthModal(state.store, 'signup') }, 'Create an account'));
  } else if (state.user.status === 'pending') {
    foot.append(el('div', { class: 'notice notice-muted', style: 'margin:0' }, 'Your account is waiting for admin approval. You can view published venues until then.'),
      el('button', { class: 'btn btn-small btn-ghost', style: 'margin-top:6px', onclick: async () => { await state.store.refreshUser(); } }, 'Check again'));
  } else if (state.user.status === 'denied') {
    foot.append(el('div', { class: 'notice notice-muted', style: 'margin:0' }, 'Your account was not approved. Contact an admin if this is a mistake.'));
  } else if (!state.editMode) {
    foot.append(el('p', { class: 'faint', style: 'margin:0' }, 'Switch to Editing in the top bar to add or change venues.'));
  } else {
    foot.hidden = true;
  }
  side.append(foot);
}

function renderVenueList(list) {
  clear(list);
  const items = visibleVenues();
  if (!items.length) {
    const msg = state.listTab === 'mine' ? (state.editMode ? 'No venues yet. Click "+ New venue" to draw one.' : 'You have no venues yet.') : 'No venues to show.';
    list.append(el('li', { class: 'empty' }, msg));
    return;
  }
  for (const v of items) {
    const { area } = v.bounds ? boundsSize(v.bounds) : { area: NaN };
    list.append(el('li', {
      class: 'venue-item' + (v.id === state.selectedId ? ' active' : ''),
      onclick: () => { selectVenue(v.id); $('sidebar').classList.remove('open'); },
    },
    el('div', { class: 'name' }, el('span', {}, v.name || 'Untitled venue'),
      v.published ? el('span', { class: 'badge badge-ok' }, 'Published') : el('span', { class: 'badge' }, 'Private')),
    el('div', { class: 'meta' }, [v.address, formatArea(area)].filter(Boolean).join(' · ')),
    (v.region != null || v.eventTypes?.length) ? el('div', { class: 'tags' }, tagPills(v.region, v.eventTypes)) : null,
    state.listTab !== 'mine' && v.ownerName ? el('div', { class: 'meta owner' }, `By ${v.ownerName}`, regionTag(v.ownerRegion)) : null,
    ));
  }
}

// ---------- Selection ----------
async function selectVenue(id, { skipUnsavedCheck = false } = {}) {
  if (id === state.selectedId && !state.isNew) {
    // Already open: just bring it back into view (for example from a zoomed-out pin).
    const open = selectedVenue();
    if (open?.bounds) map.fitBounds(open.bounds);
    return;
  }
  if (!skipUnsavedCheck && !(await resolveUnsaved())) return;
  let venue = state.venues.find((v) => v.id === id);
  if (!venue) {
    venue = await state.store.getVenue(id).catch(() => null);
    if (!venue) { toast('That venue is private or no longer exists.', { error: true }); return; }
    state.venues.push(venue);
  }
  state.isNew = false;
  state.selectedId = id;
  $('panel').scrollTop = 0;
  loadDraftFromSelected();
  setHash(id);
  map.showVenues(state.venues, id);
  showSelectedOnMap();
  map.fitBounds(venue.bounds);
  renderSidebar();
  renderPanel();
  loadCourses();
}

function clearSelection() {
  state.selectedId = null;
  state.draft = null;
  state.isNew = false;
  state.dirty = false;
  state.courses = [];
  setHash(null);
  map.clearSelected();
  map.showVenues(state.venues, null);
  renderSidebar();
  renderPanel();
}

function loadDraftFromSelected() {
  const v = selectedVenue();
  state.draft = v ? structuredClone({
    name: v.name || '', address: v.address || '', notes: v.notes || '', published: !!v.published,
    contact: { name: v.contact?.name || '', phone: v.contact?.phone || '', email: v.contact?.email || '' },
    bounds: v.bounds, region: v.region ?? null, eventTypes: v.eventTypes || [],
  }) : null;
  state.dirty = false;
}

function showSelectedOnMap() {
  if (!state.draft?.bounds) { map.clearSelected(); return; }
  map.showSelected(state.draft.bounds, {
    editable: editingNow(),
    onChange: (b) => { state.draft.bounds = b; markDirty(); updateStats(); updateOverlapNotice(); },
  });
}

async function startNewVenue() {
  if (!(await resolveUnsaved())) return;
  state.selectedId = null;
  state.isNew = true;
  state.courses = [];
  state.dismissedOverlaps = new Set();
  state.draft = {
    name: '', address: '', notes: '', published: false, contact: { name: '', phone: '', email: '' }, bounds: map.defaultNewBounds(),
    region: state.user?.region ?? null, eventTypes: ['rallycross'],
  };
  state.dirty = true;
  $('panel').scrollTop = 0;
  setHash(null);
  map.showVenues(state.venues, null);
  showSelectedOnMap();
  renderSidebar();
  renderPanel();
  toast('Drag the corners to fit the venue. Drag the center to move it.');
}

async function loadCourses() {
  const id = state.selectedId;
  if (!id) return;
  try {
    const courses = await state.store.listCourses(id);
    if (state.selectedId === id) { state.courses = courses; renderCourses(); }
  } catch (err) {
    toast(err.message, { error: true });
  }
}

// ---------- Saving ----------
function markDirty() {
  state.dirty = true;
  const save = document.getElementById('btn-save');
  if (save) save.disabled = false;
  const ind = document.getElementById('dirty-ind');
  if (ind) ind.hidden = false;
}

async function saveDraft() {
  const d = state.draft;
  if (!d) return true;
  if (!d.name.trim()) {
    toast('Give the venue a name before saving.', { error: true });
    document.getElementById('f-name')?.focus();
    return false;
  }
  const payload = {
    name: d.name.trim(), address: d.address.trim(), notes: d.notes,
    contact: { name: d.contact.name.trim(), phone: d.contact.phone.trim(), email: d.contact.email.trim() },
    bounds: d.bounds, published: !!d.published,
    region: d.region ?? null, eventTypes: d.eventTypes || [],
  };
  try {
    let saved;
    if (state.isNew) {
      saved = await state.store.createVenue(payload);
      state.venues.push(saved);
      state.isNew = false;
      state.selectedId = saved.id;
      setHash(saved.id);
    } else {
      saved = await state.store.updateVenue(state.selectedId, payload);
      state.venues = state.venues.map((v) => (v.id === saved.id ? saved : v));
    }
    state.venues.sort((a, b) => a.name.localeCompare(b.name));
    loadDraftFromSelected();
    map.showVenues(state.venues, state.selectedId);
    showSelectedOnMap();
    renderSidebar();
    renderPanel();
    loadCourses();
    toast('Venue saved.');
    return true;
  } catch (err) {
    toast(err.message, { error: true });
    return false;
  }
}

async function deleteSelected() {
  const v = selectedVenue();
  if (!v) return;
  const ok = await confirmDialog({
    title: `Delete "${v.name}"?`,
    message: 'This permanently deletes the venue and all of its courses. This cannot be undone.',
    confirmText: 'Delete venue', danger: true,
  });
  if (!ok) return;
  try {
    await state.store.deleteVenue(v.id);
    state.venues = state.venues.filter((x) => x.id !== v.id);
    state.dirty = false;
    clearSelection();
    toast('Venue deleted.');
  } catch (err) {
    toast(err.message, { error: true });
  }
}

// ---------- Panel ----------
function renderPanel() {
  if (state.mode !== 'location') return;
  const panel = $('panel');
  if (!state.draft) { panel.hidden = true; map.invalidate(); return; }
  const wasHidden = panel.hidden;
  panel.hidden = false;
  if (wasHidden) setTimeout(() => map.invalidate(), 0);
  clear(panel);

  const venue = selectedVenue();
  const editing = editingNow();
  const d = state.draft;

  // Header
  const head = el('div', { class: 'panel-section' });
  const title = el('div', { class: 'panel-title' },
    el('h2', {}, state.isNew ? 'New venue' : (venue?.name || 'Untitled venue')),
    el('button', { class: 'icon-btn', title: 'Close', 'aria-label': 'Close', onclick: async () => { if (await resolveUnsaved()) clearSelection(); } },
      el('span', { html: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>' })));
  head.append(title);
  const badges = el('div', { class: 'row', style: 'margin-top:8px; flex-wrap:wrap; justify-content:flex-start' });
  if (!state.isNew) {
    badges.append(venue?.published ? el('span', { class: 'badge badge-ok', style: 'flex:none' }, 'Published') : el('span', { class: 'badge', style: 'flex:none' }, 'Private'));
    if (venue?.ownerName) badges.append(el('span', { class: 'faint owner', style: 'flex:none' }, `Owner: ${venue.ownerName}`, regionTag(venue.ownerRegion)));
  }
  head.append(badges);
  if (state.editMode && !state.isNew && venue && !canEditVenue(venue)) {
    head.append(el('div', { class: 'notice notice-muted', style: 'margin:12px 0 0' }, 'Only the owner or an admin can edit this venue.'));
  }
  panel.append(head);

  // Overlap suggestions (new venues)
  panel.append(el('div', { id: 'overlap-slot' }));

  // Size
  panel.append(el('div', { class: 'panel-section' },
    el('h3', {}, 'Venue area'),
    el('div', { class: 'stat-grid', id: 'stats' }),
    editing ? el('p', { class: 'faint', style: 'margin:10px 0 0' }, 'Drag the orange corners on the map to resize. Drag the center circle to move.') : null,
  ));

  // Details
  const details = el('div', { class: 'panel-section' }, el('h3', {}, 'Details'));
  if (editing) {
    const bind = (input, setter) => { input.addEventListener('input', () => { setter(input.value); markDirty(); }); return input; };
    const nameIn = bind(el('input', { type: 'text', id: 'f-name', value: d.name, maxlength: 120, placeholder: 'e.g. Heartland Park North Lot' }), (v) => { d.name = v; });
    const addrIn = bind(el('input', { type: 'text', value: d.address, maxlength: 200 }), (v) => { d.address = v; });
    const fillBtn = el('button', {
      type: 'button', class: 'btn btn-small', title: 'Look up the address at the center of the venue',
      onclick: async () => {
        fillBtn.disabled = true;
        try {
          const a = await reverseGeocode(boundsCenter(d.bounds));
          if (a) { addrIn.value = a; d.address = a; markDirty(); } else toast('No address found here.', { error: true });
        } catch { toast('Address lookup is unavailable right now.', { error: true }); }
        fillBtn.disabled = false;
      },
    }, 'From map');
    details.append(
      el('label', { class: 'field' }, el('span', {}, 'Venue name *'), nameIn),
      el('label', { class: 'field' }, el('span', {}, 'Address'), el('div', { class: 'row' }, addrIn, fillBtn)),
      el('div', { class: 'field' }, el('span', {}, 'SCCA region'), regionPicker({ value: d.region, onChange: (r) => { d.region = r; markDirty(); } })),
      el('div', { class: 'field' }, el('span', {}, 'Event types'), eventTypeChecks({ value: d.eventTypes, onChange: (t) => { d.eventTypes = t; markDirty(); } })),
    );
  } else {
    details.append(el('div', { class: 'kv' },
      el('div', { class: 'k' }, 'Address'), el('div', {}, d.address || el('span', { class: 'faint' }, 'Not set')),
      el('div', { class: 'k' }, 'Region'), el('div', {}, d.region != null && REGIONS[d.region] ? regionLabel(d.region) : el('span', { class: 'faint' }, 'Not set')),
      el('div', { class: 'k' }, 'Events'), el('div', {}, d.eventTypes?.length ? el('span', { class: 'tags' }, tagPills(null, d.eventTypes)) : el('span', { class: 'faint' }, 'Not set')),
    ));
  }
  const c = boundsCenter(d.bounds);
  details.append(el('div', { class: 'faint', style: 'margin-top:8px' },
    `${c.lat.toFixed(6)}, ${c.lng.toFixed(6)} · `,
    el('a', { href: `https://www.google.com/maps/dir/?api=1&destination=${c.lat},${c.lng}`, target: '_blank', rel: 'noopener' }, 'Directions')));
  panel.append(details);

  // Contact
  const contact = el('div', { class: 'panel-section' }, el('h3', {}, 'Contact'));
  if (editing) {
    const f = (label, key, type) => {
      const input = el('input', { type, value: d.contact[key], maxlength: 120 });
      input.addEventListener('input', () => { d.contact[key] = input.value; markDirty(); });
      return el('label', { class: 'field' }, el('span', {}, label), input);
    };
    contact.append(f('Name', 'name', 'text'), f('Phone', 'phone', 'tel'), f('Email', 'email', 'email'));
  } else if (d.contact.name || d.contact.phone || d.contact.email) {
    contact.append(el('div', { class: 'kv' },
      d.contact.name ? [el('div', { class: 'k' }, 'Name'), el('div', {}, d.contact.name)] : null,
      d.contact.phone ? [el('div', { class: 'k' }, 'Phone'), el('div', {}, el('a', { href: `tel:${d.contact.phone}` }, d.contact.phone))] : null,
      d.contact.email ? [el('div', { class: 'k' }, 'Email'), el('div', {}, el('a', { href: `mailto:${d.contact.email}` }, d.contact.email))] : null,
    ));
  } else {
    contact.append(el('span', { class: 'faint' }, 'No contact info.'));
  }
  panel.append(contact);

  // Notes
  const notes = el('div', { class: 'panel-section' }, el('h3', {}, 'Notes'));
  if (editing) {
    const ta = el('textarea', { rows: 5, placeholder: 'Gate codes, surface, restrooms, power, rules…' });
    ta.value = d.notes;
    ta.addEventListener('input', () => { d.notes = ta.value; markDirty(); });
    notes.append(ta);
  } else {
    notes.append(d.notes ? el('div', { class: 'readonly-block' }, d.notes) : el('span', { class: 'faint' }, 'No notes.'));
  }
  panel.append(notes);

  // Sharing + actions
  if (editing) {
    const pub = el('input', { type: 'checkbox', checked: d.published });
    pub.addEventListener('change', () => { d.published = pub.checked; markDirty(); });
    const saveBtn = el('button', { class: 'btn btn-primary', id: 'btn-save', disabled: !state.dirty, onclick: () => saveDraft() }, state.isNew ? 'Create venue' : 'Save changes');
    const cancelBtn = el('button', { class: 'btn', onclick: async () => {
      if (state.dirty && !(await confirmDialog({ title: 'Discard changes?', message: 'Your unsaved changes will be lost.', confirmText: 'Discard', danger: true }))) return;
      discardDraft();
    } }, state.isNew ? 'Cancel' : 'Revert');
    panel.append(el('div', { class: 'panel-section' },
      el('h3', {}, 'Sharing'),
      el('label', { class: 'switch' }, pub, el('span', {}, 'Published')),
      el('p', { class: 'faint', style: 'margin:6px 0 14px' }, 'Published venues can be viewed by anyone with the link. Private venues are only visible to you and admins.'),
      el('div', { class: 'panel-actions' },
        el('span', { id: 'dirty-ind', class: 'faint', style: 'flex-basis:100%', hidden: !state.dirty }, el('span', { class: 'dirty-dot' }), 'Unsaved changes'),
        saveBtn, cancelBtn,
        !state.isNew ? el('button', { class: 'btn btn-danger', style: 'margin-left:auto', onclick: deleteSelected }, 'Delete') : null),
    ));
  } else if (venue?.published) {
    panel.append(el('div', { class: 'panel-section' },
      el('h3', {}, 'Share'),
      el('button', { class: 'btn btn-small', onclick: () => copyLink(venue.id) }, 'Copy link to this venue')));
  }

  // Courses
  if (!state.isNew) panel.append(el('div', { class: 'panel-section', id: 'courses-section' }));

  updateStats();
  updateOverlapNotice();
  renderCourses();
}

function copyLink(id) {
  const url = `${location.origin}${location.pathname}#venue=${id}`;
  navigator.clipboard?.writeText(url).then(() => toast('Link copied.'), () => toast(url));
}

function updateStats() {
  const slot = document.getElementById('stats');
  if (!slot || !state.draft?.bounds) return;
  const { width, height, area } = boundsSize(state.draft.bounds);
  clear(slot).append(
    el('div', { class: 'stat' }, el('div', { class: 'k' }, 'Width (E–W)'), el('div', { class: 'v' }, formatLength(width))),
    el('div', { class: 'stat' }, el('div', { class: 'k' }, 'Depth (N–S)'), el('div', { class: 'v' }, formatLength(height))),
    el('div', { class: 'stat', style: 'grid-column: span 2' }, el('div', { class: 'k' }, 'Area'), el('div', { class: 'v' }, formatArea(area))),
  );
}

function updateOverlapNotice() {
  const slot = document.getElementById('overlap-slot');
  if (!slot) return;
  clear(slot);
  if (!state.isNew || !state.draft?.bounds) return;
  const overlaps = findOverlaps(state.draft.bounds, state.venues).filter((o) => !state.dismissedOverlaps.has(o.venue.id));
  if (!overlaps.length) return;
  const top = overlaps[0];
  const pct = Math.round(Math.max(top.overlapOfNew, top.overlapOfExisting) * 100);
  slot.append(el('div', { class: 'panel-section' },
    el('div', { class: 'notice notice-accent', style: 'margin:0' },
      el('div', {}, el('strong', {}, 'This looks like an existing venue. '),
        `It overlaps "${top.venue.name}"${top.venue.ownerName ? ` by ${top.venue.ownerName}` : ''} (${pct}% overlap).`),
      overlaps.length > 1 ? el('div', { class: 'faint', style: 'margin-top:4px' }, `${overlaps.length - 1} other venue(s) also overlap.`) : null,
      el('div', { class: 'actions' },
        el('button', { class: 'btn btn-primary btn-small', onclick: async () => {
          state.dirty = false; state.isNew = false; state.draft = null;
          await selectVenue(top.venue.id, { skipUnsavedCheck: true });
        } }, `Open "${top.venue.name}"`),
        el('button', { class: 'btn btn-small', onclick: () => { state.dismissedOverlaps.add(top.venue.id); updateOverlapNotice(); } }, 'Keep creating mine'),
      ),
    ),
  ));
}

function renderCourses() {
  const sec = document.getElementById('courses-section');
  if (!sec) return;
  const venue = selectedVenue();
  const canAdd = state.editMode && !state.isNew && canAddCourse(venue);
  clear(sec);
  sec.append(el('h3', {}, `Courses (${state.courses.length})`,
    canAdd ? el('button', { class: 'btn btn-small', onclick: addCourse }, '+ Add course') : null));
  if (!state.courses.length) {
    sec.append(el('p', { class: 'faint', style: 'margin:0' }, canAdd ? 'No courses yet. A venue can hold as many course layouts as you like.' : 'No courses to show.'));
    return;
  }
  const list = el('ul', { class: 'course-list' });
  const courseEvents = (c) => (c.eventTypes?.length ? c.eventTypes : (venue?.eventTypes || []));
  const shown = state.filterEvent ? state.courses.filter((c) => courseEvents(c).includes(state.filterEvent)) : state.courses;
  if (!shown.length) sec.append(el('p', { class: 'faint', style: 'margin:0' }, 'No courses match the event filter.'));
  for (const c of shown) {
    const open = el('button', { class: 'btn btn-small', title: 'Open in Course Setup', onclick: () => requestMode('course', { courseId: c.id }) }, 'Open');
    const item = el('li', { class: 'course-item' }, el('span', { class: 'cname', title: c.name }, c.name,
      c.ownerName && c.ownerId !== venue?.ownerId ? el('span', { class: 'faint owner' }, ` by ${c.ownerName}`) : null,
      c.eventTypes?.length ? el('span', { class: 'tags' }, tagPills(null, c.eventTypes)) : null));
    const editing = state.editMode && canEditCourse(c);
    if (editing) {
      const pub = el('input', { type: 'checkbox', checked: !!c.published, disabled: !venue?.published && !c.published });
      pub.title = venue?.published ? 'Publish this course' : 'Publish the venue first';
      pub.addEventListener('change', async () => {
        try {
          const saved = await state.store.updateCourse(c.id, { published: pub.checked });
          state.courses = state.courses.map((x) => (x.id === c.id ? saved : x));
          toast(pub.checked ? 'Course published.' : 'Course is now private.');
        } catch (e) { pub.checked = !pub.checked; toast(e.message, { error: true }); }
      });
      item.append(
        el('label', { class: 'switch', title: pub.title }, pub, el('span', { class: 'faint' }, 'Pub')),
        open,
        el('button', { class: 'btn btn-small btn-danger', title: 'Delete', onclick: () => deleteCourse(c) }, 'Delete'),
      );
    } else {
      item.append(c.published ? el('span', { class: 'badge badge-ok' }, 'Published') : el('span', { class: 'badge' }, 'Private'), open);
      if (state.editMode && canDeleteCourse(c, venue)) item.append(el('button', { class: 'btn btn-small btn-danger', title: 'Delete', onclick: () => deleteCourse(c) }, 'Delete'));
    }
    list.append(item);
  }
  sec.append(list);
  if (state.editMode && canEditVenue(venue) && !venue?.published) sec.append(el('p', { class: 'faint', style: 'margin:8px 0 0' }, 'Publish the venue before publishing its courses.'));
}

async function addCourse() {
  const name = await promptDialog({ title: 'New course', label: 'Course name', placeholder: 'e.g. Spring Points Event #1', confirmText: 'Add course' });
  if (!name) return;
  try {
    const c = await state.store.createCourse(state.selectedId, { name, eventTypes: [...(selectedVenue()?.eventTypes || [])] });
    state.courses.push(c);
    renderCourses();
    toast('Course added. Click "Open" to lay it out in Course Setup.');
  } catch (e) { toast(e.message, { error: true }); }
}

async function deleteCourse(c) {
  const ok = await confirmDialog({ title: `Delete "${c.name}"?`, message: 'This permanently deletes the course layout.', confirmText: 'Delete course', danger: true });
  if (!ok) return;
  try {
    await state.store.deleteCourse(c.id);
    state.courses = state.courses.filter((x) => x.id !== c.id);
    renderCourses();
    toast('Course deleted.');
  } catch (e) { toast(e.message, { error: true }); }
}

boot();
