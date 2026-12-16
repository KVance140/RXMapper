// Small-screen layout helpers (phones and narrow tablets).
// - The right-hand panel becomes a bottom sheet with a grab handle. Tap the handle to step
//   between Peek, Half and Full, or drag it to any height (it snaps to the nearest step).
// - The left sidebar becomes a slide-out drawer with a dimmed backdrop. Its button says what
//   is inside for the current mode (Venues, Tools, Options, Setup).
// - Picking a placing tool in Course Setup closes the drawer so the map is free to tap.
// - The sheet's height is published as --sheet-h so map controls and hints sit above it.
// Nothing here runs on wide screens: it only reacts while the narrow media query matches.

const NARROW = window.matchMedia('(max-width: 960px)');
const PEEK_PX = 128;
const STEPS = ['peek', 'half', 'full'];
const DRAWER_LABELS = { location: 'Venues', course: 'Tools', export: 'Options', simulate: 'Setup' };

export function initMobileLayout() {
  const panel = document.getElementById('panel');
  const sidebar = document.getElementById('sidebar');
  const layout = panel.parentElement;
  const toggle = document.getElementById('btn-toggle-sidebar');
  const toggleLabel = document.getElementById('sidebar-toggle-label');
  const modeTabs = document.getElementById('mode-tabs');
  const root = document.documentElement;

  let sheet = 'peek';
  let lastVisible = !panel.hidden;

  // ---------- Bottom sheet ----------
  const handle = document.createElement('button');
  handle.type = 'button';
  handle.className = 'sheet-handle';
  handle.setAttribute('aria-label', 'Resize details panel');
  handle.innerHTML = '<span class="grip"></span><span class="sheet-hint"></span>';
  const hint = handle.querySelector('.sheet-hint');

  const currentMode = () => modeTabs.querySelector('.mode-tab.active')?.dataset.mode || 'location';
  const layoutH = () => layout.clientHeight || window.innerHeight;
  const heightFor = (step) => {
    const H = layoutH();
    if (step === 'full') return H - 8;
    if (step === 'half') return Math.round(H * 0.5);
    return Math.min(PEEK_PX, Math.round(H * 0.4));
  };

  function publishHeight() {
    const h = NARROW.matches && !panel.hidden ? panel.offsetHeight : 0;
    root.style.setProperty('--sheet-h', `${h}px`);
  }

  function setSheet(step, { animate = true } = {}) {
    sheet = step;
    if (!NARROW.matches) { panel.style.height = ''; panel.removeAttribute('data-sheet'); publishHeight(); return; }
    panel.classList.toggle('no-anim', !animate);
    panel.dataset.sheet = step;
    panel.style.height = `${heightFor(step)}px`;
    if (step === 'peek') panel.scrollTop = 0;
    updateHint();
    handle.setAttribute('aria-expanded', step === 'peek' ? 'false' : 'true');
    publishHeight();
  }

  // The handle's caption also warns about unsaved edits, since Save sits lower in the panel.
  function updateHint() {
    const dirty = [...panel.querySelectorAll('#dirty-ind, #course-dirty')].some((n) => !n.hidden);
    const text = dirty ? 'Unsaved changes: open to save' : sheet === 'full' ? 'Show map' : 'Show more';
    if (hint.textContent !== text) hint.textContent = text; // only write on change: the observer below watches this subtree
    handle.classList.toggle('dirty', dirty);
  }
  new MutationObserver(updateHint).observe(panel, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });

  // Keep the handle as the panel's first child: the modes clear and rebuild the panel often.
  const ensureHandle = () => { if (panel.firstChild !== handle) panel.prepend(handle); };
  new MutationObserver(() => {
    ensureHandle();
    const visible = !panel.hidden;
    if (visible && !lastVisible) {
      // A panel that just opened starts small so the map stays visible. Export's preview
      // is the point of that panel, so it opens half way.
      setSheet(currentMode() === 'export' ? 'half' : 'peek', { animate: false });
    }
    lastVisible = visible;
    publishHeight();
  }).observe(panel, { childList: true, attributes: true, attributeFilter: ['hidden'] });
  ensureHandle();

  // Tap steps up (peek -> half -> full -> peek). Drag sets any height and snaps on release.
  let drag = null;
  handle.addEventListener('pointerdown', (e) => {
    if (!NARROW.matches) return;
    drag = { y: e.clientY, h: panel.offsetHeight, moved: false };
    handle.setPointerCapture(e.pointerId);
    panel.classList.add('no-anim');
  });
  handle.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dy = e.clientY - drag.y;
    if (Math.abs(dy) > 6) drag.moved = true;
    if (!drag.moved) return;
    const h = Math.max(heightFor('peek') - 40, Math.min(heightFor('full'), drag.h - dy));
    panel.style.height = `${h}px`;
    publishHeight();
  });
  const endDrag = () => {
    if (!drag) return;
    const { moved } = drag;
    drag = null;
    panel.classList.remove('no-anim');
    if (!moved) { setSheet(STEPS[(STEPS.indexOf(sheet) + 1) % STEPS.length]); return; }
    const h = panel.offsetHeight;
    const nearest = STEPS.reduce((best, s) => (Math.abs(heightFor(s) - h) < Math.abs(heightFor(best) - h) ? s : best), 'peek');
    setSheet(nearest);
  };
  handle.addEventListener('pointerup', endDrag);
  handle.addEventListener('pointercancel', endDrag);
  handle.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp') { e.preventDefault(); setSheet(STEPS[Math.min(2, STEPS.indexOf(sheet) + 1)]); }
    if (e.key === 'ArrowDown') { e.preventDefault(); setSheet(STEPS[Math.max(0, STEPS.indexOf(sheet) - 1)]); }
  });
  // Keyboard "click" (Enter/Space) arrives without pointer events.
  handle.addEventListener('click', (e) => { if (e.detail === 0) setSheet(STEPS[(STEPS.indexOf(sheet) + 1) % STEPS.length]); });

  new ResizeObserver(publishHeight).observe(panel);

  // ---------- Drawer ----------
  const scrim = document.createElement('div');
  scrim.className = 'drawer-scrim';
  layout.append(scrim);
  const closeDrawer = () => sidebar.classList.remove('open');
  scrim.addEventListener('click', closeDrawer);
  new MutationObserver(() => {
    const open = sidebar.classList.contains('open');
    scrim.classList.toggle('show', open && NARROW.matches);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  }).observe(sidebar, { attributes: true, attributeFilter: ['class'] });

  // Choosing a placing tool closes the drawer, so the next tap lands on the map.
  sidebar.addEventListener('click', (e) => {
    if (!NARROW.matches) return;
    const tool = e.target.closest('.tool');
    if (tool && !/select/i.test(tool.textContent)) setTimeout(closeDrawer, 120);
  }, true);

  const updateLabel = () => {
    const label = DRAWER_LABELS[currentMode()] || 'Menu';
    if (toggleLabel) toggleLabel.textContent = label;
    toggle.title = label;
    toggle.setAttribute('aria-label', `Show ${label.toLowerCase()}`);
  };
  // A new mode starts its sheet at that mode's default height.
  let lastMode = currentMode();
  new MutationObserver(() => {
    updateLabel();
    const mode = currentMode();
    if (mode === lastMode) return;
    lastMode = mode;
    if (!panel.hidden) setSheet(mode === 'export' ? 'half' : 'peek');
  }).observe(modeTabs, { subtree: true, attributes: true, attributeFilter: ['class'] });
  updateLabel();

  // ---------- Screen size changes ----------
  const refit = () => { setSheet(sheet, { animate: false }); if (!NARROW.matches) closeDrawer(); };
  NARROW.addEventListener('change', refit);
  window.addEventListener('resize', () => { if (NARROW.matches && !drag) refit(); });
  refit();
}
