// Shared UI for SCCA region and event-type tags.
import { el } from '../lib/dom.js?v=202611300116';
import { STATES, REGIONS, regionsInState, statesOfRegion, regionShort, regionLabel, EVENT_TYPES, eventLabel } from '../lib/regions.js?v=202611300116';

/**
 * Two dropdowns: state, then the SCCA regions in that state.
 * value: region number or null. onChange(regionNumberOrNull).
 */
export function regionPicker({ value = null, onChange, noneLabel = 'No region' }) {
  const startState = value != null ? (statesOfRegion(value)[0] || '') : '';
  const stateSel = el('select', { 'aria-label': 'State' },
    el('option', { value: '' }, 'State…'),
    STATES.filter(([code]) => regionsInState(code).length).map(([code, name]) => el('option', { value: code, selected: code === startState }, name)));
  const regionSel = el('select', { 'aria-label': 'SCCA region' });
  const fillRegions = (keep) => {
    regionSel.replaceChildren(el('option', { value: '' }, stateSel.value ? noneLabel : 'Pick a state first'));
    for (const id of regionsInState(stateSel.value)) {
      regionSel.append(el('option', { value: String(id), selected: keep != null && id === keep }, regionLabel(id)));
    }
    regionSel.disabled = !stateSel.value;
  };
  fillRegions(value);
  stateSel.addEventListener('change', () => { fillRegions(null); onChange?.(null); });
  regionSel.addEventListener('change', () => onChange?.(regionSel.value ? Number(regionSel.value) : null));
  return el('div', { class: 'region-picker' }, stateSel, regionSel);
}

/** Tick boxes for event types. value: array of keys. onChange(newArray). */
export function eventTypeChecks({ value = [], onChange }) {
  const cur = new Set(value);
  return el('div', { class: 'row event-checks', style: 'justify-content:flex-start; gap:16px' },
    EVENT_TYPES.map(([key, label]) => {
      const box = el('input', { type: 'checkbox', checked: cur.has(key) });
      box.addEventListener('change', () => {
        if (box.checked) cur.add(key); else cur.delete(key);
        onChange?.(EVENT_TYPES.map(([k]) => k).filter((k) => cur.has(k)));
      });
      return el('label', { class: 'check' }, box, ` ${label}`);
    }));
}

/** Small pills for a region and event types. */
export function tagPills(regionId, eventTypes = []) {
  const pills = [];
  if (regionId != null && REGIONS[regionId]) pills.push(el('span', { class: 'tag tag-region', title: regionLabel(regionId) }, regionShort(regionId)));
  for (const k of eventTypes || []) pills.push(el('span', { class: `tag tag-${k}` }, eventLabel(k)));
  return pills;
}

/** Region tag shown next to a person's name. */
export function regionTag(regionId) {
  return regionId != null && REGIONS[regionId] ? el('span', { class: 'tag tag-region', title: regionLabel(regionId) }, regionShort(regionId)) : null;
}
