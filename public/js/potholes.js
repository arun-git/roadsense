// potholes.js: the pothole dashboard. Asks the server for every detection every few seconds,
// turns them into potholes with a priority (spots.js), and draws the list, the map and the details.
import { createMap } from './map.js';
import { buildSpots, inBengaluru, readCard, photoNumber, LEVELS, SAME_POTHOLE_M } from './spots.js';
import { NODES, ROADS, PLACES } from './basemap.js';
import { dist } from './geo.js';

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const COLOR = { urgent: '#8f0016', high: '#d4002a', medium: '#c25b00', low: '#5b6470' };
const STATUS = { open: 'Needs fixing', back: 'Came back after repair', reported: 'Reported', fixed: 'Fixed', hidden: 'Not a pothole' };
const DEMO_KEY = 'roadsense-demo';

const memory = { // localStorage, but never crashes when the browser blocks it
  get(k, other) { try { return localStorage.getItem('rs-' + k) ?? other; } catch { return other; } },
  set(k, v) { try { localStorage.setItem('rs-' + k, v); } catch { /* not remembered, that is all */ } },
};

const state = { raw: null, text: '', spots: [], view: 'todo', selected: decodeURIComponent(location.hash.slice(1)) || null, photo: 0,
  radius: Number(memory.get('radius')) || SAME_POTHOLE_M, map: null, flash: new Set(), placing: false, adding: null, busy: false };

const when = (t) => new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const ago = (t) => {
  const min = Math.round((Date.now() - Date.parse(t)) / 60000);
  return min < 1 ? 'just now' : min < 60 ? `${min} min ago` : min < 1440 ? `${Math.round(min / 60)} h ago` : when(t);
};
const cm = (mm) => `${mm / 10} cm`;
const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const photoUrl = (p) => `api/photo?key=${encodeURIComponent(p.key)}&v=${encodeURIComponent(p.v)}`;
const find = (id) => state.spots.find((s) => String(s.id) === String(id));

const placeNames = new Map();
function placeOf(s) {
  const key = s.lat.toFixed(4) + s.lng.toFixed(4);
  if (!placeNames.has(key)) {
    const near = Object.entries(PLACES).map(([id, name]) => [dist(NODES[id], [s.lat, s.lng]), name]).sort((a, b) => a[0] - b[0])[0];
    placeNames.set(key, near[0] < 2500 ? `Near ${near[1].replace(' (approx.)', '')}` : `${s.lat.toFixed(4)}, ${s.lng.toFixed(4)}`);
  }
  return placeNames.get(key);
}

// ------------------------------------------------------------------ messages
function toast(title, text = '', onClick) {
  const b = document.createElement('button');
  b.className = 'toast';
  b.innerHTML = `<b>${esc(title)}</b>${esc(text)}`;
  b.onclick = () => { b.remove(); onClick?.(); };
  $('toasts').append(b);
  while ($('toasts').children.length > 3) $('toasts').firstChild.remove();
  setTimeout(() => b.remove(), 8000);
}
function notice(text) { $('notice').textContent = text || ''; $('notice').hidden = !text; }

// ------------------------------------------------------------------ talking to the server
function askKey() {
  return new Promise((done) => {
    const d = $('keyDialog');
    $('keyForm').reset();
    let key = null;
    $('keyForm').onsubmit = (e) => { e.preventDefault(); key = e.target.key.value.trim(); d.close(); };
    d.onclose = () => done(key);
    d.showModal();
  });
}

/** POST, and ask for the team key if the server wants another one. */
async function post(url, body, headers = { 'Content-Type': 'application/json' }) {
  for (;;) {
    let r;
    try {
      r = await fetch(url, { method: 'POST', body, headers: { ...headers, 'X-Device-Key': encodeURI(memory.get('key', DEMO_KEY)) }, signal: AbortSignal.timeout(30000) });
    } catch { throw new Error('Cannot reach the website server. Nothing was saved. Check that it is running and try again.'); }
    if (r.status === 401) {
      const key = await askKey();
      if (!key) throw new Error('Not saved: the team key is needed.');
      memory.set('key', key);
      if (memory.get('key') !== key) throw new Error('This browser does not allow saving the key.');
      continue;
    }
    const answer = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(answer.error || `The server answered ${r.status}.`);
    return answer;
  }
}
const sendEvents = (bus_id, potholes, simulated = false) => post('api/ingest', JSON.stringify({ bus_id, potholes, simulated }));

async function load() {
  let text;
  try {
    const r = await fetch('api/potholes', { cache: 'no-store', signal: AbortSignal.timeout(20000) });
    text = await r.text();
    if (!r.ok) throw new Error(JSON.parse(text).error);
    if (!Array.isArray(JSON.parse(text).events)) throw new Error('unexpected answer');
  } catch (e) {
    $('live').className = 'pill bad';
    $('live').textContent = state.raw ? 'Connection lost, trying again' : 'No connection, trying again';
    if (!state.raw) {
      notice('The potholes could not be loaded. On a laptop: open a terminal in the roadsense folder, run "npm run dev", and open http://localhost:3000/potholes');
      console.warn(e.message);
    }
    return false;
  }
  $('live').className = 'pill ok';
  if (text !== state.text) {
    const first = !state.raw;
    state.text = text;
    state.raw = JSON.parse(text);
    fillBuses();
    notice(state.raw.setup || (state.raw.saved ? '' : 'Nothing is saved for good on this website yet: connect Supabase first (see README).'));
    rebuild(!first);
  }
  $('live').textContent = state.raw.mode === 'supabase' ? 'Live' : 'Live, saved on this computer';
  return true;
}

let loading = null;
const reload = async () => { await loading; loading = load().finally(() => { loading = null; }); return loading; };

/** Detections to potholes again. Tells people what changed. */
function rebuild(announce) {
  const before = new Map(state.spots.map((s) => [String(s.id), s]));
  state.spots = buildSpots(state.raw, state.radius);
  if (announce) {
    const changed = state.spots.filter((s) => s.hits > (before.get(String(s.id))?.hits || 0) && s.status !== 'hidden');
    state.flash = new Set(changed.map((s) => String(s.id)));
    for (const s of changed.slice(0, 3)) {
      const old = before.get(String(s.id));
      const title = s.status === 'back' && old?.status !== 'back' ? 'A fixed pothole came back' : old ? `Detected again, now ${times(s.hits)}` : 'New pothole';
      toast(title, old ? `${placeOf(s)}. Priority went from ${old.priority.points} to ${s.priority.points}.` : `${placeOf(s)}. Priority ${s.priority.points}.`, () => select(s.id));
      state.map?.pulse(s.lat, s.lng);
    }
    if (changed.length > 3) toast(`${changed.length} potholes changed`);
  }
  // A pothole can get another id when the distance setting changes: follow it by its detections.
  if (state.selected && !find(state.selected)) {
    const s = state.spots.find((x) => x.events.some((e) => String(e.id) === String(state.selected)));
    state.selected = s ? String(s.id) : null;
  }
  render();
  state.flash = new Set();
}

// ------------------------------------------------------------------ what is shown
const VIEWS = [
  ['todo', 'to fix', (s) => s.status === 'open' || s.status === 'back'],
  ['urgent', 'urgent', (s) => (s.status === 'open' || s.status === 'back') && s.priority.level.id === 'urgent'],
  ['again', 'detected more than once', (s) => s.status !== 'hidden' && s.hits > 1],
  ['reported', 'reported', (s) => s.status === 'reported'],
  ['fixed', 'fixed', (s) => s.status === 'fixed'],
  ['hidden', 'not potholes', (s) => s.status === 'hidden'],
];
const SORT = {
  priority: () => 0, // already in this order
  hits: (a, b) => b.hits - a.hits,
  depth: (a, b) => (b.depth_mm || 0) - (a.depth_mm || 0),
  new: (a, b) => Date.parse(b.last_seen) - Date.parse(a.last_seen),
};
function visible() {
  const words = $('search').value.trim().toLowerCase();
  const base = state.spots.filter((s) => ($('showSim').checked || !s.is_simulated)
    && (!words || `${placeOf(s)} ${s.history.map((h) => h.bus_id).join(' ')}`.toLowerCase().includes(words)));
  return { base, list: base.filter(VIEWS.find((v) => v[0] === state.view)[2]).sort(SORT[$('sort').value]) };
}

function render() {
  if (!state.raw) return;
  const { base, list } = visible();
  $('counts').innerHTML = VIEWS.map(([id, name, test]) => `<button data-view="${id}" aria-pressed="${id === state.view}"><b>${base.filter(test).length}</b><span>${name}</span></button>`).join('');
  const scroll = $('list').scrollTop;
  $('list').innerHTML = list.slice(0, 300).map((s) => `<li><button data-id="${esc(s.id)}" aria-current="${String(s.id) === state.selected}" class="${state.flash.has(String(s.id)) ? 'flash' : ''}">
      <span class="score" style="--c:${COLOR[s.priority.level.id]}" title="Priority points">${s.priority.points}</span>
      <span><span class="t">${esc(placeOf(s))}</span><br><span class="m">${esc(s.priority.level.name)} · detected ${times(s.hits)}${s.depth_mm ? ` · ${cm(s.depth_mm)}` : ''}${s.status === 'back' ? ' · came back' : ''}<br>${esc(ago(s.last_seen))}${s.is_simulated ? ' · simulated' : ''}</span></span>
      ${s.photos.length ? `<img src="${esc(photoUrl(s.photos[0]))}" alt="" loading="lazy">` : ''}
    </button></li>`).join('') || `<li class="empty">${state.spots.length ? 'No potholes match. Clear the search, or choose another number above.' : 'No potholes yet. They appear here by themselves when the box finds one.'}</li>`;
  $('list').scrollTop = scroll;
  drawPins(list);
  renderDetail();
}

function drawPins(list) {
  const m = state.map;
  if (!m) return;
  m.clear('spots');
  const sel = find(state.selected);
  const shown = sel && !list.includes(sel) ? [...list, sel] : list;
  shown.slice(0, 1000).forEach((s) => m.pin('spots', s.lat, s.lng, {
    color: COLOR[s.priority.level.id], text: String(s.hits), size: Math.min(46, 22 + s.priority.points / 8),
    selected: s === sel, faded: !s.confirmed, z: s === sel ? 9999 : s.priority.points,
  }, () => { if (!state.placing) select(s.id, false); }, `${placeOf(s)}: ${s.priority.level.name}, priority ${s.priority.points}, detected ${times(s.hits)}`));
  $('legend').innerHTML = LEVELS.map((l) => `<div><i class="dot" style="background:${COLOR[l.id]}"></i>${l.name}</div>`).join('') + '<div>Number = times detected</div><div>Faint = felt once, not confirmed</div>';
}

function select(id, move = true) {
  state.selected = id === null ? null : String(id);
  state.photo = 0;
  history.replaceState(null, '', state.selected ? '#' + encodeURIComponent(state.selected) : location.pathname + location.search);
  render();
  const s = find(id);
  $('detail').scrollTop = 0;
  state.map?.resize?.();
  if (s && move) state.map?.goTo(s.lat, s.lng);
  if (s) $('detail').querySelector('.x').focus({ preventScroll: true });
}

/** A slice through the road, drawn to scale. */
function slice(mm) {
  const d = Math.min(mm, 250) * 0.5, H = 26 + Math.max(d, 50) + 26;
  return `<svg class="cut" viewBox="0 0 340 ${H}" role="img" aria-label="${esc(cm(mm))} deep">
    <path d="M0 26H90C112 26 112 ${26 + d} 138 ${26 + d}H192C218 ${26 + d} 218 26 240 26H340V${H}H0Z" fill="light-dark(#8b8f96,#4b4f56)"/>
    <path d="M90 26H240" stroke="currentColor" stroke-dasharray="4 4"/>
    <path d="M165 29V${23 + d}" stroke="#e4002b" stroke-width="3"/>
    <text x="165" y="18" text-anchor="middle" font-size="16" font-weight="800" fill="currentColor">${esc(cm(mm))} deep</text>
    <path d="M300 26v50M294 26h12M294 76h12" stroke="#fff" stroke-width="2"/><text x="290" y="56" text-anchor="end" font-size="13" font-weight="600" fill="#fff">10 cm</text></svg>`;
}

function renderDetail() {
  const s = find(state.selected), box = $('detail');
  $('desk').classList.toggle('open', Boolean(s));
  box.hidden = !s;
  if (!s) { box.innerHTML = ''; return; }
  const p = s.photos[Math.min(state.photo, s.photos.length - 1)];
  const miss = s.missing_photos.at(-1);
  const scroll = box.scrollTop;
  const shownState = s.status === 'back' ? 'open' : s.status;
  box.innerHTML = `
    <div class="head"><span class="score" style="--c:${COLOR[s.priority.level.id]}">${s.priority.points}</span>
      <h2>${esc(placeOf(s))}<small>${esc(s.priority.level.name)} priority · ${esc(STATUS[s.status])}${s.is_simulated ? ' · simulated' : ''}</small></h2>
      <button class="x" data-do="close" aria-label="Close details">×</button></div>
    ${p ? `<button class="shot" data-do="zoom" aria-label="Show the photo bigger"><img src="${esc(photoUrl(p))}" alt="Photo of this pothole, ${esc(when(p.at))}"></button>
      ${s.photos.length > 1 ? `<div class="thumbs">${s.photos.map((x, i) => `<button data-photo="${i}" aria-pressed="${x === p}" aria-label="Photo ${i + 1}"><img src="${esc(photoUrl(x))}" alt="" loading="lazy"></button>`).join('')}</div>` : ''}`
      : `<div class="noshot"><p>${miss ? `Photo ${esc(miss.number)} has not arrived yet. It is on the camera's memory card (${esc(miss.bus_id)}).` : 'No photo yet.'}</p></div>`}
    <div class="row"><button class="btn small ghost" data-do="photo">Add a photo</button></div>
    <h3>Depth</h3>
    ${s.depth_mm ? slice(s.depth_mm) : '<p class="muted">The laser has not measured this one yet.</p>'}
    <h3>What to do with it</h3>
    <div class="states">${['open', 'reported', 'fixed', 'hidden'].map((k) => `<button data-status="${k}" aria-pressed="${k === shownState}">${STATUS[k]}</button>`).join('')}</div>
    ${s.is_simulated ? '<div class="row"><button class="btn small ghost" data-do="again">Pretend a bus hits it again</button></div>' : ''}
    <h3>Why this priority</h3>
    <table class="why"><tbody>${s.priority.why.map((w) => `<tr><td>${esc(w.label)}<small>${esc(w.rule)}</small></td><td>+${w.points}</td></tr>`).join('')}</tbody>
      <tfoot><tr><td>${esc(s.priority.level.name)}</td><td>${s.priority.points}</td></tr></tfoot></table>
    <h3>Location and times</h3>
    <dl class="facts"><dt>Location</dt><dd>${s.lat.toFixed(6)}, ${s.lng.toFixed(6)}<br><a href="https://www.google.com/maps/search/?api=1&query=${s.lat},${s.lng}" target="_blank" rel="noopener">Open in Google Maps</a><br><a href="https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${s.lat},${s.lng}" target="_blank" rel="noopener">Look around in Street View</a></dd>
      <dt>First seen</dt><dd>${esc(when(s.first_seen))}</dd><dt>Last seen</dt><dd>${esc(when(s.last_seen))}</dd>
      <dt>Checked by</dt><dd>${s.events.some((e) => e.sure && e.peak_g) ? 'Jolt and laser agree' : s.sure ? 'Added by a person' : s.hits > 1 ? 'Felt more than once' : 'Felt once, not confirmed yet'}</dd></dl>
    <h3>Every detection (${s.hits})</h3>
    <ol class="hist">${s.history.slice(0, 50).map((h) => `<li><b>${esc(when(h.at))}</b>${esc(h.bus_id)}${h.peak_g ? ` · jolt ${h.peak_g.toFixed(2)} g · ${Math.round(h.speed_kmh || 0)} km/h` : ' · added by hand'}${h.depth_mm ? ` · ${cm(h.depth_mm)}` : ''}${h.photo ? ` · photo ${h.photo}` : ''}</li>`).join('')}</ol>
    ${s.history.length > 50 ? `<p class="muted">The newest 50 of ${s.history.length}.</p>` : ''}`;
  box.scrollTop = scroll;
  box.querySelectorAll('img').forEach((img) => { img.onerror = () => { img.alt = 'This photo could not be loaded'; }; });
}

/** Runs a change, blocks double clicks, and always says what went wrong. */
async function change(job) {
  if (state.busy) return;
  state.busy = true;
  document.body.setAttribute('aria-busy', 'true');
  try { await job(); } catch (e) { toast('That did not work', e.message); } finally { state.busy = false; document.body.removeAttribute('aria-busy'); }
}

$('detail').addEventListener('click', (e) => {
  const b = e.target.closest('button'), s = find(state.selected);
  if (!b || !s) return;
  if (b.dataset.photo) { state.photo = Number(b.dataset.photo); renderDetail(); }
  if (b.dataset.status) change(async () => {
    const old = s.status === 'back' ? 'open' : s.status, next = b.dataset.status;
    if (next === s.status) return;
    // Write it on the newest detection, so it is found again whatever the distance setting is.
    const save = (status) => post('api/potholes', JSON.stringify({ event_id: s.events.at(-1).id, status }));
    await save(next);
    await reload();
    toast(`Marked as: ${STATUS[next]}`, 'Click here to undo.', () => change(async () => { await save(old); await reload(); }));
  });
  if (b.dataset.do === 'close') select(null);
  if (b.dataset.do === 'photo') $('onePhoto').click();
  if (b.dataset.do === 'zoom') { $('bigPhoto').src = photoUrl(s.photos[Math.min(state.photo, s.photos.length - 1)]); $('bigPhoto').alt = 'Photo of the pothole'; $('photoDialog').showModal(); }
  if (b.dataset.do === 'again') change(() => pretend(s.lat, s.lng, s.depth_mm));
});

// ------------------------------------------------------------------ photos
/** Any picture the browser can open -> a JPEG that is not too big. Camera photos pass through untouched. */
async function toJpeg(file) {
  if (!file.size) throw new Error(`${file.name} is empty.`);
  const start = new Uint8Array(await file.slice(0, 3).arrayBuffer());
  const isJpeg = start[0] === 0xff && start[1] === 0xd8 && start[2] === 0xff;
  let bitmap;
  try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { throw new Error(`${file.name} is damaged or not a photo this browser can open. Use a JPG or PNG.`); }
  if (isJpeg && file.size < 400000) { bitmap.close(); return file; }
  const k = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const c = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(bitmap.width * k)), height: Math.max(1, Math.round(bitmap.height * k)) });
  c.getContext('2d').drawImage(bitmap, 0, 0, c.width, c.height);
  bitmap.close();
  const out = await new Promise((done) => c.toBlob(done, 'image/jpeg', 0.85));
  if (!out) throw new Error(`${file.name} could not be read.`);
  return out;
}
async function sendPhoto(key, file) {
  await post(`api/photo?key=${encodeURIComponent(key)}`, await toJpeg(file), { 'Content-Type': 'application/octet-stream' });
}
$('onePhoto').addEventListener('change', (e) => {
  const file = e.target.files[0], s = find(state.selected);
  e.target.value = '';
  if (file && s) change(async () => { await sendPhoto(`event/${s.events.at(-1).id}`, file); state.photo = 0; await reload(); toast('Photo added'); });
});

// ------------------------------------------------------------------ add a pothole by hand
function setPlacing(on) {
  state.placing = on;
  $('placing').hidden = !on;
  document.body.classList.toggle('isPlacing', on);
  if (on) $('map').scrollIntoView({ block: 'nearest' });
}
function askDetails(lat, lng) {
  if (!inBengaluru(lat, lng)) return toast('That place is outside Bengaluru', 'Only potholes in and around Bengaluru can be saved.');
  setPlacing(false);
  state.adding = { lat, lng };
  const same = state.spots.find((s) => !s.is_simulated && s.status !== 'hidden' && dist([s.lat, s.lng], [lat, lng]) <= state.radius);
  $('addWhere').textContent = `At ${lat.toFixed(5)}, ${lng.toFixed(5)}.${same ? ` There is already a pothole here, so this counts as detection ${same.hits + 1} of it.` : ''}`;
  $('addForm').depth.value = ''; $('addForm').photo.value = '';
  $('addForm').querySelector('.err').textContent = '';
  $('addDialog').showModal();
}
$('addBtn').onclick = () => { if (matchMedia('(max-width:900px)').matches) select(null); setPlacing(true); };
$('placeCancel').onclick = () => setPlacing(false);
$('hereBtn').onclick = () => {
  if (!navigator.geolocation || !isSecureContext) return toast('This browser cannot share the location here', 'Tap the map instead.');
  $('hereBtn').disabled = true;
  const end = () => { $('hereBtn').disabled = false; };
  navigator.geolocation.getCurrentPosition((p) => { end(); askDetails(p.coords.latitude, p.coords.longitude); },
    () => { end(); toast('Your location could not be found', 'Tap the map instead.'); }, { enableHighAccuracy: true, timeout: 10000 });
};
$('addForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, err = f.querySelector('.err'), button = f.querySelector('[type=submit]');
  const depth = f.depth.value.trim() === '' ? null : Number(f.depth.value);
  if (f.depth.validity.badInput || (depth !== null && !(depth >= 0.5 && depth <= 100))) { err.textContent = 'Depth must be a number from 0.5 to 100 cm, or empty.'; return f.depth.focus(); }
  err.textContent = '';
  button.disabled = true;
  let saved = false;
  try {
    const file = f.photo.files[0];
    const jpeg = file && await toJpeg(file); // a bad photo is found before anything is saved
    const at = new Date().toISOString(), { lat, lng } = state.adding, bus = f.bus.value;
    const answer = await sendEvents(bus, [{ recorded_at: at, lat, lng, peak_g: 0, sure: true, ...(depth ? { depth_mm: Math.round(depth * 10) } : {}) }]);
    if (answer.skipped) throw new Error('The server did not accept this pothole.');
    saved = true;
    await reload();
    const event = state.raw.events.findLast((x) => x.bus_id === bus && Date.parse(x.recorded_at) === Date.parse(at));
    if (jpeg) { if (!event) throw new Error('please open the pothole and add it again'); await sendPhoto(`event/${event.id}`, jpeg); await reload(); }
    $('addDialog').close();
    const s = event && state.spots.find((x) => x.events.includes(event) || x.events.some((y) => y.id === event.id));
    if (s) { state.view = 'todo'; select(s.id); }
  } catch (x) {
    if (saved) { $('addDialog').close(); toast('The pothole is saved, but not its photo', x.message); } else err.textContent = x.message;
  } finally { button.disabled = false; }
});

// ------------------------------------------------------------------ pretend potholes
async function pretend(lat, lng, depth) {
  const jump = () => (Math.random() - 0.5) * 0.00002; // about 1 m
  const bus = state.raw.buses[Math.floor(Math.random() * state.raw.buses.length)];
  const mm = Math.max(20, Math.round((depth || 40 + Math.random() * 40) * (0.9 + Math.random() * 0.15)));
  await sendEvents(bus, [{ recorded_at: new Date().toISOString(), lat: lat + jump(), lng: lng + jump(), peak_g: +(0.6 + Math.random() * 0.7).toFixed(2), speed_kmh: 15, sure: true, depth_mm: mm }], true);
  await reload();
}
$('tryBtn').onclick = () => change(async () => {
  if (!state.raw?.buses.length) throw new Error('There is no bus to pretend with yet.');
  const [lat, lng] = state.map?.center() || [12.9135, 77.72];
  if (!inBengaluru(lat, lng)) throw new Error('Move the map back to Bengaluru first.');
  $('showSim').checked = true;
  state.view = 'todo';
  const known = new Set(state.raw.events.map((e) => String(e.id)));
  await pretend(lat, lng);
  const s = state.spots.find((x) => x.events.some((e) => e.is_simulated && !known.has(String(e.id))));
  if (s) { select(s.id); $('detail').querySelector('[data-do=again]')?.scrollIntoView({ block: 'center' }); }
});

// ------------------------------------------------------------------ memory card and photos
function fillBuses() {
  const buses = state.raw.buses, saved = memory.get('bus', 'BUS-A1');
  const html = buses.map((b) => `<option>${esc(b)}</option>`).join('');
  document.querySelectorAll('.busSelect').forEach((el) => {
    if (el.dataset.html === html) return;
    el.dataset.html = html;
    el.innerHTML = html;
    if (buses.includes(saved)) el.value = saved;
    el.onchange = () => { memory.set('bus', el.value); document.querySelectorAll('.busSelect').forEach((o) => { o.value = el.value; }); };
  });
}
$('importBtn').onclick = () => { $('importLog').innerHTML = ''; $('importDialog').showModal(); };

async function importFiles(files) {
  if (!files.length) return;
  await change(async () => {
    const log = $('importLog'), bus = $('importBus').value, problems = [];
    if (!bus) throw new Error('No box to choose yet. Wait until the potholes have loaded.');
    const say = (t) => { log.innerHTML = `<p>${esc(t)}</p>`; };
    const before = state.raw.events.length;
    let read = 0, breakers = 0, photos = 0, waiting = 0, cards = 0;
    const numbers = [];
    files = files.filter((f) => !f.name.startsWith('.') && f.name.toLowerCase() !== 'start.jpg'); // hidden files, and the camera's own test photo
    // Newest copy last: 57.jpg, then 57_2.jpg
    files.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
    for (const [i, f] of files.entries()) {
      say(`Loading ${i + 1} of ${files.length}: ${f.name}`);
      try {
        const number = photoNumber(f.name);
        if (number) {
          await sendPhoto(`${bus}/${number}`, f);
          photos++; numbers.push(number);
        } else if (/\.(csv|txt)$/i.test(f.name)) {
          if (f.size > 50e6) throw new Error('is too big to be a ride file');
          const card = readCard(await f.text());
          if (!card.lines || card.broken === card.lines) throw new Error('is not a ride file from the box');
          for (let k = 0; k < card.potholes.length; k += 200) await sendEvents(bus, card.potholes.slice(k, k + 200));
          cards++; read += card.potholes.length - card.breakers; breakers += card.breakers;
          if (card.noClock) problems.push(`${f.name}: ${card.noClock} left out, the GPS had no time yet`);
          if (card.outside) problems.push(`${f.name}: ${card.outside} left out, not in Bengaluru`);
          if (card.broken) problems.push(`${f.name}: ${card.broken} damaged lines left out`);
        } else if (/\.(jpe?g|png|heic|webp)$/i.test(f.name)) problems.push(`${f.name}: the name has no pothole number. Open the pothole and use "Add a photo".`);
        else problems.push(`${f.name}: not a ride or photo, left out`);
      } catch (e) {
        problems.push(`${f.name}: ${e.message}`);
        if (/reach the website|team key/.test(e.message)) break; // the rest would fail too
      }
    }
    await reload();
    const known = new Set(state.raw.events.filter((e) => e.bus_id === bus).map((e) => e.photo));
    waiting = numbers.filter((n) => !known.has(n)).length;
    const lines = [];
    if (cards) lines.push(`${read} pothole detections read, ${Math.max(0, state.raw.events.length - before)} of them new.${breakers ? ` ${breakers} speed breakers were saved too, but are not shown here.` : ''}`);
    if (photos) lines.push(`${photos} photos saved.${waiting ? ` ${waiting} have no pothole with that number from ${bus} yet. They show up when it arrives. If that is wrong, check the box you chose.` : ''}`);
    if (!cards && !photos) lines.push('Nothing was loaded.');
    log.innerHTML = lines.map((l) => `<p><b>${esc(l)}</b></p>`).join('') + problems.slice(0, 10).map((l) => `<p class="err">${esc(l)}</p>`).join('') + (problems.length > 10 ? `<p class="err">and ${problems.length - 10} more</p>` : '');
  });
}
for (const id of ['files', 'folder']) $(id).addEventListener('change', (e) => { const f = [...e.target.files]; e.target.value = ''; importFiles(f); });

/** Files out of a drop, also from inside folders. */
async function dropped(dt) {
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dt.files];
  const out = [];
  const walk = async (entry) => {
    if (entry.isFile) return out.push(await new Promise((ok, no) => entry.file(ok, no)));
    const reader = entry.createReader();
    for (;;) {
      const part = await new Promise((ok, no) => reader.readEntries(ok, no));
      if (!part.length) return;
      for (const x of part) await walk(x);
    }
  };
  for (const x of entries) await walk(x);
  return out;
}
// Files may be dropped anywhere on the page. Without this the browser would leave the page and open the file.
addEventListener('dragover', (e) => { e.preventDefault(); $('drop').classList.add('over'); });
addEventListener('dragleave', () => $('drop').classList.remove('over'));
addEventListener('drop', async (e) => {
  e.preventDefault();
  $('drop').classList.remove('over');
  if (!e.dataTransfer.types.includes('Files')) return;
  const reading = dropped(e.dataTransfer);
  if (!$('importDialog').open) { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); $('importLog').innerHTML = ''; $('importDialog').showModal(); }
  reading.then(importFiles, () => toast('Those files could not be read'));
});

// ------------------------------------------------------------------ table download
$('exportBtn').onclick = () => {
  if (!state.raw) return;
  const rows = [['priority', 'level', 'status', 'place', 'lat', 'lng', 'times_detected', 'buses', 'depth_cm', 'max_jolt_g', 'first_seen', 'last_seen', 'photos', 'simulated']];
  for (const s of visible().list) rows.push([s.priority.points, s.priority.level.name, STATUS[s.status], placeOf(s), s.lat, s.lng, s.hits, s.buses, s.depth_mm ? s.depth_mm / 10 : '', s.max_g, s.first_seen, s.last_seen, s.photos.length, s.is_simulated ? 'yes' : 'no']);
  const text = '\ufeff' + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })), download: 'potholes.csv' });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

// ------------------------------------------------------------------ buttons and filters
$('list').addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (b) select(b.dataset.id); });
$('counts').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) { state.view = b.dataset.view; render(); } });
$('search').addEventListener('input', render);
$('sort').addEventListener('change', render);
$('showSim').checked = memory.get('sim', '1') === '1';
$('showSim').addEventListener('change', () => { memory.set('sim', $('showSim').checked ? '1' : '0'); render(); });
document.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => b.closest('dialog').close(); });
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
  if (state.placing) setPlacing(false); else if (state.selected) select(null);
});
const showRadius = () => { $('radiusText').textContent = `${$('radius').value} metres`; };
$('radius').value = state.radius;
showRadius();
$('radius').addEventListener('input', () => { state.radius = Number($('radius').value); memory.set('radius', state.radius); showRadius(); if (state.raw) rebuild(false); });

// ------------------------------------------------------------------ start
function drawBasemap() { // no internet for the real map: a sketch of the main roads
  const m = state.map;
  m.clear('base');
  ROADS.forEach((r) => { const pts = r.nodes.map((n) => NODES[n]); m.line('base', pts, { color: '#c9c6bc', weight: 7 }, r.name); });
  Object.entries(PLACES).forEach(([id, name]) => m.label('base', NODES[id][0] + 0.0012, NODES[id][1], name));
  render();
}
async function startMap(config) {
  state.map = await createMap($('map'), { googleKey: new URLSearchParams(location.search).get('gmaps') || config.googleMapsKey });
  state.map.onBasemapNeeded = drawBasemap;
  if (state.map.needsBasemap) drawBasemap();
  state.map.onClick((lat, lng) => { if (!state.placing) return false; askDetails(lat, lng); return true; });
  const views = state.map.views, old = memory.get('view');
  const show = (id) => {
    memory.set('view', id);
    $('views').innerHTML = views.map((v) => `<button data-v="${v.id}" aria-pressed="${v.id === id}">${v.name}</button>`).join('');
    const s = find(state.selected) || visible().list[0]; // look around the chosen pothole, or the most urgent one
    state.map.setView(id, (text) => { $('mapSay').textContent = text; $('mapSay').hidden = !text; }, s && [s.lat, s.lng]);
  };
  $('views').onclick = (e) => { const b = e.target.closest('[data-v]'); if (b) show(b.dataset.v); };
  render();
  const s = find(state.selected);
  if (s) state.map.goTo(s.lat, s.lng);
  else if (state.spots.length) state.map.fit(visible().list.length ? visible().list.map((x) => [x.lat, x.lng]) : state.spots.map((x) => [x.lat, x.lng]));
  show(s && views.some((v) => v.id === old) ? old : 'roads'); // without a chosen pothole, start with the whole map
}
const config = await fetch('api/config').then((r) => r.json()).catch(() => ({}));
await reload();
startMap(config).catch((e) => { $('map').innerHTML = '<p style="padding:20px">The map could not start. The list still works.</p>'; console.error(e); });
// Ask again a few seconds after each answer. Never two at once, and not while nobody is looking.
(async function keepAsking() {
  for (;;) {
    await new Promise((done) => setTimeout(done, (config.pollSeconds || 5) * 1000));
    if (!document.hidden) await reload().catch(console.error);
  }
})();
