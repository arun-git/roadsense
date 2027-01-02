// map.js: one small set of drawing functions that works on Google Maps OR Leaflet.
// The rest of the app only calls these, so it never cares which map is underneath.
//
//   const map = await createMap(element, { googleKey })
//   map.line('routes', points, { color, weight, opacity }, 'tooltip text')
//   map.dot('potholes', lat, lng, { color, radius, fill }, 'tooltip text')
//   map.label('places', lat, lng, 'Gunjur')
//   map.pin('spots', lat, lng, { color, size, text, selected, dashed }, onClick, 'tooltip text')
//   map.views = [{ id, name }];  map.setView(id, say, near)   e.g. 'places' = with shops. say(text) gets messages to show
//   map.onClick((lat, lng) => ...);  map.resize() when its box changed size;  map.goTo(lat, lng);  map.center()
//   map.clear('potholes');  map.show('potholes', false);  map.fit(points);  map.pulse(lat, lng)

import { loadPlaces } from './places.js';

const CENTER = [12.915, 77.72];
const ZOOM = 13;

function loadScript(src) {
  return new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = src; s.async = true; s.onload = ok; s.onerror = () => fail(new Error('could not load ' + src));
    document.head.appendChild(s);
  });
}
function loadCss(href) {
  const l = document.createElement('link');
  l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l);
}

export async function createMap(el, { googleKey } = {}) {
  if (googleKey) {
    try { return await googleMap(el, googleKey); } catch (e) { console.warn('Google Maps failed, using Leaflet:', e.message); }
  }
  return leafletMap(el);
}

// ---------------------------------------------------------------- Google Maps
async function googleMap(el, key) {
  await new Promise((ok, fail) => {
    window.__rsMapsReady = ok;
    window.gm_authFailure = () => fail(new Error('Google rejected the API key'));
    loadScript(`https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&callback=__rsMapsReady&loading=async`).catch(fail);
    setTimeout(() => fail(new Error('Google Maps timed out')), 10000);
  });
  const g = window.google.maps;
  const quiet = [{ featureType: 'poi', stylers: [{ visibility: 'off' }] }, { featureType: 'transit', stylers: [{ visibility: 'off' }] }];
  const gmap = new g.Map(el, {
    center: { lat: CENTER[0], lng: CENTER[1] }, zoom: ZOOM, mapTypeControl: false, streetViewControl: false, styles: quiet,
  });
  let clickFn = null;
  const layers = {}, hidden = new Set();
  const info = new g.InfoWindow();
  const add = (name, obj, tip) => {
    (layers[name] ||= []).push(obj);
    if (hidden.has(name)) obj.setMap(null);
    if (tip) obj.addListener('click', (ev) => { info.setContent(tip); info.setPosition(ev.latLng); info.open(gmap); });
    return obj;
  };
  const ll = ([lat, lng]) => ({ lat, lng });
  gmap.addListener('click', (ev) => { // true = this click was used, so Google should not open the shop under it
    if (clickFn?.(ev.latLng.lat(), ev.latLng.lng()) && ev.placeId) ev.stop();
  });
  return {
    kind: 'google',
    views: [{ id: 'roads', name: 'Roads' }, { id: 'places', name: 'Shops and places' }, { id: 'satellite', name: 'Satellite' }],
    setView(id, say, near) {
      gmap.setMapTypeId(id === 'satellite' ? 'hybrid' : 'roadmap');
      gmap.setOptions({ styles: id === 'roads' ? quiet : [] });
      if (id !== 'roads' && gmap.getZoom() < 17) { if (near) gmap.setCenter(ll(near)); gmap.setZoom(17); }
      say(id === 'places' ? 'Click a shop or place for its details' : '');
    },
    line(name, pts, s = {}, tip) {
      return add(name, new g.Polyline({ map: gmap, path: pts.map(ll), strokeColor: s.color || '#333', strokeWeight: s.weight || 3, strokeOpacity: s.opacity ?? 1, zIndex: s.z || 1 }), tip);
    },
    dot(name, lat, lng, s = {}, tip) {
      return add(name, new g.Marker({ map: gmap, position: { lat, lng }, zIndex: s.z || 10, icon: {
        path: g.SymbolPath.CIRCLE, scale: s.radius || 5, fillColor: s.fill || s.color || '#333', fillOpacity: s.fillOpacity ?? 0.9,
        strokeColor: s.color || '#fff', strokeWeight: s.stroke ?? 1.5 } }), tip);
    },
    label(name, lat, lng, text, cls) {
      return add(name, new g.Marker({ map: gmap, position: { lat, lng }, icon: { path: g.SymbolPath.CIRCLE, scale: 0 },
        label: { text, fontSize: cls === 'school' ? '12px' : '11px', fontWeight: cls === 'school' ? '700' : '500', color: '#222' } }));
    },
    pin(name, lat, lng, s, onClick, tip) {
      const m = add(name, new g.Marker({ map: gmap, position: { lat, lng }, title: tip, zIndex: s.z || 10,
        label: { text: s.text, color: '#fff', fontSize: '12px', fontWeight: '800' },
        icon: { path: g.SymbolPath.CIRCLE, scale: s.size / 2, fillColor: s.color, fillOpacity: s.faded ? 0.55 : 1, strokeColor: s.selected ? '#f2b600' : '#fff', strokeWeight: s.selected ? 5 : 2 } }));
      m.addListener('click', onClick);
      return m;
    },
    onClick(fn) { clickFn = fn; },

    goTo(lat, lng) { gmap.panTo({ lat, lng }); if (gmap.getZoom() < 16) gmap.setZoom(16); },
    center() { const c = gmap.getCenter(); return [c.lat(), c.lng()]; },
    clear(name) { (layers[name] || []).forEach((o) => o.setMap(null)); layers[name] = []; },
    show(name, on) { on ? hidden.delete(name) : hidden.add(name); (layers[name] || []).forEach((o) => o.setMap(on ? gmap : null)); },
    fit(pts) { const b = new g.LatLngBounds(); pts.forEach((p) => b.extend(ll(p))); gmap.fitBounds(b, 40); },
    pulse(lat, lng) {
      const c = new g.Circle({ map: gmap, center: { lat, lng }, radius: 40, strokeColor: '#e4002b', strokeWeight: 3, fillOpacity: 0 });
      let r = 40; const t = setInterval(() => { r += 25; c.setRadius(r); if (r > 300) { clearInterval(t); c.setMap(null); } }, 60);
    },
    needsBasemap: false,
  };
}

// ---------------------------------------------------------------- Leaflet + OpenStreetMap
async function leafletMap(el) {
  if (!window.L) {
    loadCss('vendor/leaflet/leaflet.css'); // our own copy, so the map works without internet too
    await loadScript('vendor/leaflet/leaflet.js');
  }
  const L = window.L;
  const lmap = L.map(el, { zoomControl: true, preferCanvas: true, zoomSnap: 0.25 }).setView(CENTER, ZOOM);
  const groups = {};
  const group = (name) => (groups[name] ||= L.layerGroup().addTo(lmap));
  const api = {
    kind: 'leaflet',
    needsBasemap: false,
    onBasemapNeeded: null,
    line(name, pts, s = {}, tip) {
      const o = L.polyline(pts, { color: s.color || '#333', weight: s.weight || 3, opacity: s.opacity ?? 1, lineCap: 'round' }).addTo(group(name));
      if (tip) o.bindTooltip(tip, { sticky: true });
      return o;
    },
    dot(name, lat, lng, s = {}, tip) {
      const o = L.circleMarker([lat, lng], { radius: s.radius || 5, color: s.color || '#fff', weight: s.stroke ?? 1.5,
        fillColor: s.fill || s.color || '#333', fillOpacity: s.fillOpacity ?? 0.9 }).addTo(group(name));
      if (tip) o.bindTooltip(tip);
      return o;
    },
    label(name, lat, lng, text, cls = 'place') {
      const span = document.createElement('span'); span.textContent = text; // text, never HTML
      return L.marker([lat, lng], { interactive: false, icon: L.divIcon({ className: 'map-label ' + cls, html: span.outerHTML, iconSize: null }) }).addTo(group(name));
    },
    pin(name, lat, lng, s, onClick, tip) {
      const dot = document.createElement('span');
      dot.className = `pin${s.selected ? ' selected' : ''}${s.faded ? ' faded' : ''}`;
      dot.textContent = s.text;
      const o = L.marker([lat, lng], { title: tip, alt: tip, zIndexOffset: (s.z || 0) * 10,
        icon: L.divIcon({ className: '', html: dot.outerHTML, iconSize: [s.size, s.size] }) }).addTo(group(name));
      o.getElement()?.firstChild.style.setProperty('--c', s.color);
      return o.on('click', onClick);
    },
    views: [{ id: 'roads', name: 'Roads' }, { id: 'places', name: 'Shops and places' }],
    setView(id, say, near) { showPlaces(id === 'places', say, near); },
    onClick(fn) { lmap.on('click', (ev) => fn(ev.latlng.lat, ev.latlng.lng)); },
    resize() { lmap.invalidateSize({ pan: false }); },
    goTo(lat, lng) { lmap.setView([lat, lng], Math.max(16, lmap.getZoom())); },
    center() { const c = lmap.getCenter(); return [c.lat, c.lng]; },
    clear(name) { group(name).clearLayers(); },
    show(name, on) { on ? group(name).addTo(lmap) : group(name).remove(); },
    fit(pts) { lmap.fitBounds(L.latLngBounds(pts), { padding: [30, 30] }); },
    pulse(lat, lng) {
      const c = L.circle([lat, lng], { radius: 40, color: '#e4002b', weight: 3, fill: false }).addTo(lmap);
      let r = 40; const t = setInterval(() => { r += 25; c.setRadius(r); if (r > 300) { clearInterval(t); c.remove(); } }, 60);
    },
  };

  // ----- shops and places -----
  let say = () => {}, placesOn = false, area = null, asking = null, timer = 0;
  const layer = L.layerGroup();
  function card(p) {                                  // textContent everywhere: these texts come from strangers
    const box = document.createElement('div');
    const line = (tag, text) => { if (text) box.append(Object.assign(document.createElement(tag), { textContent: text })); };
    line('b', p.name); line('div', p.type); line('div', p.address);
    line('div', p.hours && 'Open: ' + p.hours); line('div', p.phone && 'Phone: ' + p.phone);
    box.append(Object.assign(document.createElement('a'), { textContent: 'See it on Google Maps', target: '_blank', rel: 'noopener',
      href: `https://www.google.com/maps/search/${encodeURIComponent(p.name)}/@${p.lat},${p.lng},18z` }));
    return box;
  }
  async function refresh() {
    if (!placesOn) return;
    if (lmap.getZoom() < 16) { layer.remove(); return say('Zoom in to see the shops and places'); }
    layer.addTo(lmap);
    if (area?.contains(lmap.getBounds())) return say(layer.getLayers().length ? 'Click a shop or place for its details' : 'OpenStreetMap knows no shops here');
    asking?.abort();
    const mine = asking = new AbortController();
    const b = lmap.getBounds().pad(0.4);
    say('Loading shops and places…');
    try {
      const list = await loadPlaces([b.getSouth(), b.getWest(), b.getNorth(), b.getEast()], mine.signal);
      if (mine.signal.aborted || !placesOn) return;
      layer.clearLayers();
      for (const p of list) {
        const el = document.createElement('span');
        el.append(Object.assign(document.createElement('i'), { textContent: p.icon }), Object.assign(document.createElement('em'), { textContent: p.name }));
        L.marker([p.lat, p.lng], { title: `${p.name}, ${p.type}`, alt: p.name, zIndexOffset: -5000, icon: L.divIcon({ className: 'shop', html: el.innerHTML, iconSize: [24, 24] }) })
          .bindPopup(() => card(p)).addTo(layer);
      }
      area = b;
      say(list.length ? 'Click a shop or place for its details' : 'OpenStreetMap knows no shops here');
    } catch { if (!mine.signal.aborted && placesOn) { area = null; say('The shops could not be loaded. Move the map to try again.'); } }
  }
  lmap.on('popupopen popupclose', (ev) => el.classList.toggle('hasPopup', ev.type === 'popupopen')); // the legend makes room
  const names = () => el.classList.toggle('shopNames', lmap.getZoom() >= 18);
  lmap.on('moveend', () => { names(); clearTimeout(timer); if (placesOn) timer = setTimeout(refresh, 600); });
  function showPlaces(on, sayFn, near) {
    say = sayFn; placesOn = on;
    if (!on) { asking?.abort(); layer.remove(); return say(''); }
    if (lmap.getZoom() < 17) lmap.setView(near || lmap.getCenter(), 17);
    names(); refresh();
  }

  // OpenStreetMap tiles. If they cannot load (offline, or a strict web page),
  // the app draws its own simple road sketch instead (see basemap.js).
  let loaded = false;
  const needBase = () => { if (!loaded && !api.needsBasemap) { api.needsBasemap = true; api.onBasemapNeeded?.(); } };
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; OpenStreetMap contributors',
  }).on('tileload', () => { loaded = true; }).on('tileerror', needBase).addTo(lmap);
  setTimeout(needBase, 4000);
  return api;
}
