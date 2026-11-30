// Leaflet map: satellite imagery, venue outlines, and the editable venue rectangle.
/* global L */
import { DEFAULT_VIEW } from '../config.js?v=202611300148';
import { toLeafletBounds, fromLeafletBounds, boundsSize, normalizeBounds, boundsCenter } from '../lib/geo.js?v=202611300148';
import { getUnits, onUnitsChange, formatLength } from '../lib/units.js?v=202611300148';

const ESRI_ATTR = 'Imagery &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community';

export function createMap(container, { onVenueClick } = {}) {
  const map = L.map(container, {
    center: [DEFAULT_VIEW.lat, DEFAULT_VIEW.lng],
    zoom: DEFAULT_VIEW.zoom,
    maxZoom: 21,
    zoomControl: false,
    preferCanvas: false,
  });
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  if (DEFAULT_VIEW.bounds) {
    const b = DEFAULT_VIEW.bounds;
    map.fitBounds([[b.south, b.west], [b.north, b.east]], { animate: false });
  }

  const imagery = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxNativeZoom: 19, maxZoom: 21, attribution: ESRI_ATTR, crossOrigin: 'anonymous',
  }).addTo(map);
  const roads = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}', {
    maxNativeZoom: 19, maxZoom: 21, opacity: 0.9, crossOrigin: 'anonymous',
  });
  const labels = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
    maxNativeZoom: 19, maxZoom: 21, crossOrigin: 'anonymous',
  });

  // Labels: the button shows roads and labels at any zoom. When zoomed out past
  // venue scale, city names and state lines turn on by themselves for navigation.
  const OVERVIEW_ZOOM = 13;
  let manualLabels = false;
  const setLayer = (layer, on) => { if (on && !map.hasLayer(layer)) layer.addTo(map); else if (!on && map.hasLayer(layer)) map.removeLayer(layer); };
  function syncLabels() {
    setLayer(labels, manualLabels || map.getZoom() <= OVERVIEW_ZOOM);
    setLayer(roads, manualLabels);
  }
  map.on('zoomend', syncLabels);

  // Labels toggle control
  const LabelsControl = L.Control.extend({
    options: { position: 'topright' },
    onAdd() {
      const div = L.DomUtil.create('div', 'map-ctl');
      const btn = L.DomUtil.create('button', '', div);
      btn.type = 'button';
      btn.textContent = 'Roads & labels';
      btn.title = 'Show road names and place labels';
      L.DomEvent.disableClickPropagation(div);
      btn.addEventListener('click', () => {
        manualLabels = !manualLabels;
        syncLabels();
        btn.classList.toggle('active', manualLabels);
      });
      const gray = L.DomUtil.create('button', '', div);
      gray.type = 'button';
      gray.textContent = 'Grayscale';
      gray.title = 'Show the satellite imagery in grayscale so the course stands out';
      let grayOn = false;
      try { grayOn = localStorage.getItem('rxm.grayscale') === '1'; } catch { /* storage blocked */ }
      const applyGray = () => {
        imagery.getContainer()?.classList.toggle('grayscale', grayOn);
        gray.classList.toggle('active', grayOn);
      };
      gray.addEventListener('click', () => {
        grayOn = !grayOn;
        try { localStorage.setItem('rxm.grayscale', grayOn ? '1' : '0'); } catch { /* storage blocked */ }
        applyGray();
      });
      setTimeout(applyGray, 0);
      return div;
    },
  });
  new LabelsControl().addTo(map);
  syncLabels();

  // Scale bar follows the unit setting
  let scale = null;
  const addScale = () => {
    if (scale) scale.remove();
    const imperial = getUnits() === 'imperial';
    scale = L.control.scale({ position: 'bottomleft', imperial, metric: !imperial, maxWidth: 160 }).addTo(map);
  };
  addScale();

  // ----- Venue outlines -----
  const venueLayer = L.layerGroup().addTo(map);
  // Named pins for every venue, shown when zoomed out so all sites can be found at a glance.
  const pinLayer = L.layerGroup();
  let locationVisible = true;
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function syncPins() { setLayer(pinLayer, locationVisible && map.getZoom() <= OVERVIEW_ZOOM); }
  map.on('zoomend', syncPins);
  function showVenues(venues, selectedId) {
    venueLayer.clearLayers();
    pinLayer.clearLayers();
    for (const v of venues) {
      if (!v.bounds) continue;
      const c = boundsCenter(v.bounds);
      const sel = v.id === selectedId;
      L.marker(c, {
        icon: L.divIcon({ className: 'venue-pin-wrap', html: `<div class="venue-pin${sel ? ' sel' : ''}"><span class="dot"></span><span class="name">${esc(v.name || 'Untitled venue')}</span></div>`, iconSize: [0, 0], iconAnchor: [0, 0] }),
        zIndexOffset: sel ? 1000 : 0,
        title: v.name || 'Untitled venue',
      }).on('click', () => { onVenueClick?.(v.id); }).addTo(pinLayer);
    }
    syncPins();
    for (const v of venues) {
      if (!v.bounds || v.id === selectedId) continue;
      const rect = L.rectangle(toLeafletBounds(v.bounds), {
        color: '#c9ccd1', weight: 2, dashArray: '6 6', fillColor: '#c9ccd1', fillOpacity: 0.08,
      });
      rect.bindTooltip(v.name || 'Untitled venue', { permanent: false, direction: 'center', className: 'venue-label' });
      rect.on('click', () => onVenueClick?.(v.id));
      rect.addTo(venueLayer);
    }
  }

  // ----- Selected venue rectangle (view or edit) -----
  const selLayer = L.layerGroup().addTo(map);
  let selRect = null;
  let handles = [];
  let dimLabels = [];
  let selBounds = null;
  let selEditable = false;
  let selOnChange = null;

  function cornerIcon() {
    return L.divIcon({ className: '', html: '<div class="handle"></div>', iconSize: [14, 14], iconAnchor: [7, 7] });
  }
  function moveIcon() {
    return L.divIcon({
      className: '',
      html: '<div class="handle-move" title="Drag to move"><svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 2l3 3h-2v6h6V9l3 3-3 3v-2h-6v6h2l-3 3-3-3h2v-6H5v2l-3-3 3-3v2h6V5H9z" fill="#fff"/></svg></div>',
      iconSize: [28, 28], iconAnchor: [14, 14],
    });
  }

  function updateDims() {
    dimLabels.forEach((l) => l.remove());
    dimLabels = [];
    if (!selBounds || !selEditable) return;
    const { width, height } = boundsSize(selBounds);
    const midLat = (selBounds.north + selBounds.south) / 2;
    const midLng = (selBounds.east + selBounds.west) / 2;
    const top = L.tooltip({ permanent: true, direction: 'top', className: 'dim-label', offset: [0, -6] })
      .setLatLng([selBounds.north, midLng]).setContent(formatLength(width));
    const side = L.tooltip({ permanent: true, direction: 'right', className: 'dim-label', offset: [8, 0] })
      .setLatLng([midLat, selBounds.east]).setContent(formatLength(height));
    top.addTo(selLayer); side.addTo(selLayer);
    dimLabels = [top, side];
  }

  function positionHandles() {
    if (!selBounds || handles.length === 0) return;
    const b = selBounds;
    const pts = [[b.north, b.west], [b.north, b.east], [b.south, b.east], [b.south, b.west]];
    handles.slice(0, 4).forEach((h, i) => h.setLatLng(pts[i]));
    handles[4].setLatLng([(b.north + b.south) / 2, (b.east + b.west) / 2]);
  }

  function setSelBounds(b, notify = true) {
    selBounds = normalizeBounds(b);
    selRect.setBounds(toLeafletBounds(selBounds));
    updateDims();
    if (notify) selOnChange?.(selBounds);
  }

  function showSelected(bounds, { editable = false, onChange = null } = {}) {
    clearSelected();
    if (!bounds) return;
    selBounds = normalizeBounds(bounds);
    selEditable = editable;
    selOnChange = onChange;
    selRect = L.rectangle(toLeafletBounds(selBounds), {
      color: '#f26b1d', weight: 3, fillColor: '#f26b1d', fillOpacity: editable ? 0.12 : 0.06, interactive: false,
    }).addTo(selLayer);

    if (editable) {
      // Corners: NW, NE, SE, SW. Dragging a corner keeps the opposite corner fixed.
      const opposite = [2, 3, 0, 1];
      for (let i = 0; i < 4; i++) {
        const h = L.marker([0, 0], { icon: cornerIcon(), draggable: true, autoPan: true, zIndexOffset: 1000 });
        let anchor = null;
        h.on('dragstart', () => {
          const b = selBounds;
          const pts = [[b.north, b.west], [b.north, b.east], [b.south, b.east], [b.south, b.west]];
          anchor = pts[opposite[i]];
        });
        h.on('drag', (e) => {
          const p = e.target.getLatLng();
          setSelBounds({ north: p.lat, south: anchor[0], east: p.lng, west: anchor[1] }, false);
        });
        h.on('dragend', () => { positionHandles(); selOnChange?.(selBounds); });
        h.addTo(selLayer);
        handles.push(h);
      }
      // Center move handle
      const mover = L.marker([0, 0], { icon: moveIcon(), draggable: true, autoPan: true, zIndexOffset: 1100 });
      let start = null;
      mover.on('dragstart', (e) => { start = { p: e.target.getLatLng(), b: { ...selBounds } }; });
      mover.on('drag', (e) => {
        const p = e.target.getLatLng();
        const dLat = p.lat - start.p.lat;
        const dLng = p.lng - start.p.lng;
        setSelBounds({ north: start.b.north + dLat, south: start.b.south + dLat, east: start.b.east + dLng, west: start.b.west + dLng }, false);
        handles.slice(0, 4).forEach((h, i) => {
          const b = selBounds;
          const pts = [[b.north, b.west], [b.north, b.east], [b.south, b.east], [b.south, b.west]];
          h.setLatLng(pts[i]);
        });
      });
      mover.on('dragend', () => { positionHandles(); selOnChange?.(selBounds); });
      mover.addTo(selLayer);
      handles.push(mover);
      positionHandles();
    }
    updateDims();
  }

  function clearSelected() {
    selLayer.clearLayers();
    handles = [];
    dimLabels = [];
    selRect = null;
    selBounds = null;
    selOnChange = null;
  }

  onUnitsChange(() => { addScale(); updateDims(); });

  return {
    leaflet: map,
    /** Show or hide the Location-mode layers (venue outlines and the selected venue). */
    setLocationVisible(on) {
      for (const l of [venueLayer, selLayer]) {
        if (on && !map.hasLayer(l)) l.addTo(map);
        if (!on && map.hasLayer(l)) map.removeLayer(l);
      }
      locationVisible = on;
      syncPins();
    },
    showVenues,
    showSelected,
    clearSelected,
    /** Back to the opening overview (Topeka, Lawrence, KC). */
    home() {
      const b = DEFAULT_VIEW.bounds;
      if (b) map.flyToBounds([[b.south, b.west], [b.north, b.east]], { duration: 0.8 });
      else map.flyTo([DEFAULT_VIEW.lat, DEFAULT_VIEW.lng], DEFAULT_VIEW.zoom, { duration: 0.8 });
    },
    fitBounds(b, animate = true) {
      map.fitBounds(toLeafletBounds(b), { padding: [60, 60], maxZoom: 19, animate });
    },
    flyTo(lat, lng, zoom = 17) { map.flyTo([lat, lng], zoom, { duration: 0.8 }); },
    /** A rectangle covering the middle of the current view, for a new venue. */
    defaultNewBounds() {
      const vb = fromLeafletBounds(map.getBounds());
      const latSpan = vb.north - vb.south;
      const lngSpan = vb.east - vb.west;
      return { north: vb.north - latSpan * 0.3, south: vb.south + latSpan * 0.3, east: vb.east - lngSpan * 0.3, west: vb.west + lngSpan * 0.3 };
    },
    invalidate() { map.invalidateSize(); },
  };
}
