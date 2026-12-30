// app.js: the dashboard. Loads data, runs the analysis, draws the map and the side panel.
//
// Where the data comes from:
//   1. /api/data        when running on Vercel or `npm run dev` (Supabase, or demo mode)
//   2. demo-data.json   when there is no server at all (a static copy of the page)

import { createMap } from './map.js';
import { analyse, DEFAULTS } from './analysis.js';
import { isConfirmed } from './aggregate.js';
import { NODES, ROADS, PLACES } from './basemap.js';
import { fmtMin } from './geo.js';

{
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const num = (n) => Number(n).toLocaleString('en-IN');
  const SCHOOL_COLORS = ['#3b6fd8', '#8a5cd6', '#d0508f', '#1a9bb5', '#9a6b3f', '#5b6b7f'];
  const SEV = { high: '#9e0018', medium: '#e4002b', low: '#f08a7e' };
  const HEALTH = { good: '#2a9d5c', fair: '#e0a100', poor: '#d62828' };
  const LAYERS = [
    { id: 'potholes', name: 'Potholes', color: '#e4002b', on: true },
    { id: 'congestion', name: 'Slow traffic', color: '#f08c00', on: true },
    { id: 'shared', name: 'Shared stretches', color: '#0b5d63', on: true },
    { id: 'routes', name: 'Bus routes', color: '#3b6fd8', on: true },
    { id: 'health', name: 'Road health', color: '#2a9d5c', on: false },
    { id: 'schools', name: 'Schools', color: '#121316', on: true },
    { id: 'live', name: 'Live buses', color: '#f2b600', on: true },
  ];

  const state = { mode: 'static', data: null, result: null, opts: { ...DEFAULTS }, map: null, seen: new Set(), selected: null, schoolColor: {} };

  // ------------------------------------------------------------------ loading
  async function getJson(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) throw new Error(url + ' ' + r.status);
    return r.json();
  }

  async function start() {
    let config = { googleMapsKey: null, mode: 'static', pollSeconds: 5 };
    try { config = await getJson('api/config'); } catch { /* no server: static page */ }
    const urlKey = new URLSearchParams(location.search).get('gmaps');
    state.mode = config.mode;
    state.data = state.mode === 'static' ? await getJson('demo-data.json') : await getJson('api/data');
    state.data.recent_events.forEach((e) => state.seen.add(eventId(e)));
    try { state.opts = { ...state.opts, ...JSON.parse(localStorage.getItem('rs-opts') || '{}') }; } catch { /* storage off */ }

    state.map = await createMap($('map'), { googleKey: urlKey || config.googleMapsKey });
    state.map.onBasemapNeeded = drawBasemap;
    if (state.map.needsBasemap) drawBasemap();
    buildLayerChips();
    analyseAndRender();
    state.map.fit(state.data.routes.flatMap((r) => r.path.map(([a, b]) => [a, b])));
    if (state.mode !== 'static') setInterval(poll, (config.pollSeconds || 5) * 1000);
  }

  const eventId = (e) => `${e.bus_id}|${e.recorded_at}|${e.lat}|${e.lng}`;

  async function poll() {
    try {
      const fresh = await getJson('api/data');
      const newEvents = fresh.recent_events.filter((e) => !state.seen.has(eventId(e)));
      newEvents.forEach((e) => { state.seen.add(eventId(e)); state.map.pulse(e.lat, e.lng); });
      state.data = fresh;
      if (newEvents.length) analyseAndRender(newEvents);
      else { drawLive(); renderLive(); }
    } catch (err) { console.warn('poll failed', err.message); }
  }

  // ------------------------------------------------------------------ analysis + render
  function analyseAndRender(newEvents = []) {
    const d = state.data;
    d.schools.forEach((s, i) => { state.schoolColor[s.id] = SCHOOL_COLORS[i % SCHOOL_COLORS.length]; });
    state.result = analyse(d, state.opts);
    renderHeader();
    drawMap();
    renderShared(); renderPlan(); renderPotholes(); renderLive(newEvents);
  }

  function renderHeader() {
    const { kpis, plan, headline } = state.result;
    const anySim = state.data.schools.some((s) => s.is_simulated);
    $('simPill').hidden = !anySim;
    $('modePill').textContent = { static: 'Offline demo', demo: 'Demo server', supabase: 'Live: Supabase' }[state.mode] || state.mode;
    $('headline').textContent = headline;
    const k = [
      [kpis.potholes, 'confirmed potholes'],
      [kpis.severe, 'severe (1.2 g or 8 cm)'],
      [kpis.sharedKm + ' km', 'of road shared by 2+ schools'],
      [plan.totals.busesSaved, 'buses freed by merging'],
      ['Rs ' + (plan.totals.rupeesPerYear / 100000).toFixed(1) + ' lakh', 'diesel saved a year'],
      [plan.totals.co2TonnesPerYear + ' t', 'CO2 avoided a year'],
    ];
    $('kpis').innerHTML = k.map(([v, l]) => `<div class="kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');
  }

  // ------------------------------------------------------------------ map drawing
  function drawBasemap() {
    const m = state.map;
    m.clear('base');
    ROADS.forEach((r) => {
      const pts = r.nodes.map((n) => NODES[n]);
      m.line('base', pts, { color: '#ffffff', weight: 9, opacity: 1 });
      m.line('base', pts, { color: '#c9c6bc', weight: 5, opacity: 1 }, r.name);
    });
    Object.entries(PLACES).forEach(([id, name]) => m.label('base', NODES[id][0] + 0.0012, NODES[id][1], name));
    drawMap(); // keep the data on top of the sketch
  }

  function drawMap() {
    const m = state.map, d = state.data, res = state.result;
    if (!m || !res) return;
    const routeById = Object.fromEntries(d.routes.map((r) => [r.id, r]));
    const busById = Object.fromEntries(d.buses.map((b) => [b.id, b]));
    const schoolById = Object.fromEntries(d.schools.map((s) => [s.id, s]));
    ['routes', 'health', 'shared', 'congestion', 'potholes', 'schools', 'highlight'].forEach((l) => m.clear(l));

    d.routes.forEach((r) => {
      const b = busById[r.bus_id] || {};
      m.line('routes', r.path.map(([a, c]) => [a, c]), { color: state.schoolColor[r.school_id], weight: 3, opacity: 0.55 },
        `Bus ${esc(b.label || r.bus_id)}: ${esc(r.name)}, leaves ${esc(fmtMin(toMinSafe(r.depart_time)))}, ${esc(b.students)} students, ${esc(r.length_km)} km`);
    });
    res.health.forEach((h) => m.line('health', h.points, { color: HEALTH[h.grade], weight: 6, opacity: 0.9 },
      `Road health ${h.score}/100 · ${h.potholes} potholes · ${Math.round(h.slowShare * 100)}% of readings under 10 km/h`));
    res.stretches.forEach((s) => m.line('shared', s.points, { color: '#0b5d63', weight: 4 + s.buses * 2, opacity: 0.8, z: 5 },
      `${s.buses} buses from ${s.schools.length} schools · ${esc(s.label)} · ${s.km} km · ${esc(s.when)}`));
    (d.congestion_cells || []).filter((c) => c.slow_share >= 0.15).forEach((c) => {
      const t = Math.min(1, c.slow_share / 0.7);
      m.dot('congestion', c.lat, c.lng, { radius: 4 + t * 7, fill: t > 0.6 ? '#c2410c' : '#f08c00', fillOpacity: 0.25 + t * 0.45, color: 'transparent', stroke: 0 },
        `${Math.round(c.slow_share * 100)}% of readings under 10 km/h · average ${c.avg_speed_kmh} km/h · ${c.samples} readings`);
    });
    res.potholes.forEach((p) => {
      const confirmed = isConfirmed(p);
      m.dot('potholes', p.lat, p.lng, { radius: p.severity === 'high' ? 7 : p.severity === 'medium' ? 6 : 5, fill: SEV[p.severity], color: '#fff', stroke: 1.5, fillOpacity: confirmed ? 0.95 : 0.35, z: 20 },
        `${p.severity} pothole · hit ${p.hits} times by ${p.buses} bus${p.buses > 1 ? 'es' : ''} · peak ${p.max_g} g${p.depth_mm ? ` · ${p.depth_mm / 10} cm deep` : ''}${p.photo ? ` · photo ${p.photo}` : ''}${confirmed ? '' : ' · not confirmed yet'}`);
    });
    d.schools.forEach((s) => {
      m.dot('schools', s.lat, s.lng, { radius: 8, fill: state.schoolColor[s.id], color: '#fff', stroke: 2.5, z: 30 },
        `${esc(s.name)}, ${esc(s.area)} · starts ${esc(fmtMin(toMinSafe(s.start_time)))}${s.is_simulated ? ' · simulated' : ''}`);
      m.label('schools', s.lat - 0.0016, s.lng, s.name, 'school');
    });
    drawLive();
    LAYERS.forEach((l) => m.show(l.id, l.on));
    if (state.selected) highlight(state.selected, false);
    drawLegend();
  }

  function drawLive() {
    const m = state.map;
    m.clear('live');
    (state.data.live_buses || []).forEach((b) => m.dot('live', b.lat, b.lng, { radius: 9, fill: '#f2b600', color: '#121316', stroke: 2, z: 40 },
      `${esc(b.bus_id)} · ${b.speed_kmh} km/h · ${new Date(b.recorded_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })}`));
    const l = LAYERS.find((x) => x.id === 'live'); m.show('live', l.on);
  }

  function drawLegend() {
    const rows = [];
    const on = (id) => LAYERS.find((l) => l.id === id).on;
    if (on('potholes')) rows.push(`<div><i class="dot" style="background:${SEV.high}"></i>Pothole: severe, medium, low by shade</div>`);
    if (on('congestion')) rows.push('<div><i class="dot" style="background:#f08c00"></i>Slow traffic: bigger = slower more often</div>');
    if (on('shared')) rows.push('<div><i style="background:#0b5d63;height:8px"></i>Shared stretch: thicker = more buses</div>');
    if (on('health')) rows.push(`<div><i style="background:${HEALTH.good}"></i>Good <i style="background:${HEALTH.fair}"></i>Fair <i style="background:${HEALTH.poor}"></i>Poor</div>`);
    if (on('live')) rows.push('<div><i class="dot" style="background:#f2b600;border:2px solid #121316"></i>Bus sending data now</div>');
    $('legend').innerHTML = rows.join('');
    $('legend').hidden = !rows.length;
  }

  function buildLayerChips() {
    $('layers').innerHTML = LAYERS.map((l) => `<button class="chip" data-layer="${l.id}" aria-pressed="${l.on}"><i style="background:${l.color}"></i>${esc(l.name)}</button>`).join('');
    $('layers').addEventListener('click', (e) => {
      const b = e.target.closest('[data-layer]'); if (!b) return;
      const l = LAYERS.find((x) => x.id === b.dataset.layer);
      l.on = !l.on; b.setAttribute('aria-pressed', l.on); state.map.show(l.id, l.on); drawLegend();
    });
  }

  function highlight(points, fit = true) {
    state.selected = points;
    state.map.clear('highlight');
    state.map.line('highlight', points, { color: '#f2b600', weight: 7, opacity: 1, z: 50 });
    if (fit) state.map.fit(points);
  }

  // ------------------------------------------------------------------ panel tabs
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]'); if (!b) return;
    document.querySelectorAll('#tabs button').forEach((x) => x.setAttribute('aria-selected', x === b));
    document.querySelectorAll('.tabbody').forEach((x) => { x.hidden = x.id !== 'tab-' + b.dataset.tab; });
  });

  const schoolName = (id) => state.data.schools.find((s) => s.id === id)?.name || id;
  const busLabel = (rid) => {
    const r = state.data.routes.find((x) => x.id === rid);
    const b = r && state.data.buses.find((x) => x.id === r.bus_id);
    return b?.label || r?.bus_id || rid;
  };

  function renderShared() {
    const list = state.result.stretches;
    $('tab-shared').innerHTML = list.length ? `<p class="muted">Buses from different schools on the same road, same direction, within ${state.opts.windowMin} minutes. Click one to see it.</p>` +
      list.map((s, i) => `<button class="item" data-i="${i}">
        <div class="big">${s.buses} buses · ${s.schools.length} schools</div>
        <div>${esc(s.label)}${s.road ? ', ' + esc(s.road) : ''}</div>
        <div class="meta">${s.km} km · ${esc(s.when)} · ${s.students} students on board</div>
        <div class="tags">${s.routes.map((r) => `<span class="tag">${esc(busLabel(r))}</span>`).join('')}</div>
      </button>`).join('') : '<p class="muted">No shared stretches with these settings.</p>';
    $('tab-shared').onclick = (e) => {
      const b = e.target.closest('[data-i]'); if (!b) return;
      document.querySelectorAll('#tab-shared .item').forEach((x) => x.classList.toggle('on', x === b));
      highlight(list[+b.dataset.i].points);
    };
  }

  function renderPlan() {
    const { plan } = state.result;
    const t = plan.totals, o = state.opts;
    const card = (it, i) => `<div class="card ${it.type}" data-p="${i}" role="button" tabindex="0">${esc(it.text)}
      <div class="save">Saves ${it.kmSavedPerDay} km a day${it.busesSaved ? ' and frees 1 bus, driver and attendant' : ''}</div></div>`;
    const items = [...plan.merges, ...plan.shuttles];
    const fields = [
      ['windowMin', 'Same-time window (minutes)', 1], ['kmPerLitre', 'Bus mileage (km per litre)', 0.1], ['dieselRs', 'Diesel price (Rs per litre)', 1],
      ['schoolDays', 'School days a year', 1], ['tripsPerDay', 'Trips a day (each way = 1)', 1], ['mergeMaxSchoolKm', 'Max km between merged schools', 0.5],
    ];
    $('tab-plan').innerHTML = `
      <div class="totals">
        <div><b>${t.busesSaved}</b><span>buses freed</span></div>
        <div><b>${num(t.kmPerYear)} km</b><span>less driving a year</span></div>
        <div><b>Rs ${num(t.rupeesPerYear)}</b><span>diesel a year (${num(t.litresPerYear)} L)</span></div>
        <div><b>${t.co2TonnesPerYear} t</b><span>CO2 a year</span></div>
      </div>
      <h3>Merge half-empty buses (${plan.merges.length})</h3>
      ${plan.merges.map((m, i) => card(m, i)).join('') || '<p class="muted">No pair passes all four checks.</p>'}
      <h3>Shared shuttle on busy stretches (${plan.shuttles.length})</h3>
      ${plan.shuttles.map((m, i) => card(m, plan.merges.length + i)).join('') || '<p class="muted">No stretch has enough buses.</p>'}
      <p class="muted">Next step: a pilot with 2 to 3 schools. Sharing needs agreement on timings, attendants and child safety.</p>
      <h3>Assumptions (change them)</h3>
      <form class="form" id="optsForm">${fields.map(([k, l, step]) => `<label for="o-${k}">${esc(l)}</label><input id="o-${k}" name="${k}" type="number" step="${step}" min="0" value="${esc(o[k])}">`).join('')}</form>
      <div class="row"><button class="btn" id="optsReset" type="button">Reset</button></div>`;
    $('tab-plan').onclick = (e) => {
      const c = e.target.closest('[data-p]'); if (!c) return;
      const it = items[+c.dataset.p];
      const pts = it.routes.flatMap((rid) => state.data.routes.find((r) => r.id === rid).path.map(([a, b]) => [a, b]));
      state.map.clear('highlight');
      it.routes.forEach((rid) => state.map.line('highlight', state.data.routes.find((r) => r.id === rid).path.map(([a, b]) => [a, b]), { color: '#f2b600', weight: 6, z: 50 }));
      state.selected = null;
      state.map.fit(pts);
    };
    $('optsForm').onchange = (e) => {
      const v = parseFloat(e.target.value);
      if (!isFinite(v) || v <= 0) return;
      state.opts[e.target.name] = v; saveOpts(); rerunKeepTab();
    };
    $('optsReset').onclick = () => { state.opts = { ...DEFAULTS }; saveOpts(); rerunKeepTab(); };
  }
  function saveOpts() { try { localStorage.setItem('rs-opts', JSON.stringify(state.opts)); } catch { /* fine */ } }
  function rerunKeepTab() {
    const active = document.activeElement?.id;
    analyseAndRender();
    if (active && $(active)) $(active).focus();
  }

  function renderPotholes() {
    const list = [...state.result.potholes].sort((a, b) => (b.sure_hits || 0) - (a.sure_hits || 0) || b.hits - a.hits || b.max_g - a.max_g);
    const confirmed = list.filter(isConfirmed).length;
    $('tab-potholes').innerHTML = `<p class="muted">${confirmed} confirmed (hit 2+ times, or jolt and laser agree) of ${list.length} spots. Click a row to zoom.</p>
      <table><thead><tr><th>Severity</th><th class="n">Hits</th><th class="n">Buses</th><th class="n">Peak g</th><th class="n">Depth</th><th class="n">Last seen</th></tr></thead><tbody>
      ${list.slice(0, 40).map((p, i) => `<tr class="click" data-i="${i}"><td><span class="sev" style="background:${SEV[p.severity]}"></span>${esc(p.severity)}</td><td class="n">${p.hits}</td><td class="n">${p.buses}</td><td class="n">${p.max_g}</td><td class="n">${p.depth_mm ? p.depth_mm / 10 + ' cm' : ''}</td><td class="n">${esc(new Date(p.last_seen).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }))}</td></tr>`).join('')}
      </tbody></table>`;
    $('tab-potholes').onclick = (e) => {
      const r = e.target.closest('[data-i]'); if (!r) return;
      const p = list[+r.dataset.i];
      state.map.fit([[p.lat - 0.002, p.lng - 0.002], [p.lat + 0.002, p.lng + 0.002]]);
      state.map.pulse(p.lat, p.lng);
    };
  }

  function renderLive(newEvents = []) {
    const fresh = new Set(newEvents.map(eventId));
    const ev = state.data.recent_events || [];
    const intro = {
      static: 'This copy has no server, so nothing live arrives. Press the button to see what happens when a bus reports a pothole.',
      demo: 'Demo server: data posted to /api/ingest shows here within 5 seconds, but is kept in memory only. Connect Supabase to keep it.',
      supabase: 'Live: buses post to /api/ingest and new potholes appear here within 5 seconds.',
    }[state.mode];
    $('tab-live').innerHTML = `<p class="muted">${esc(intro)}</p>
      ${state.mode === 'static' ? '<div class="row"><button class="btn" id="testHit">Simulate a pothole hit</button></div>' : ''}
      <h3>Latest pothole reports</h3>
      <ul class="feed">${ev.map((e) => `<li class="${fresh.has(eventId(e)) ? 'new' : ''}"><b>${esc(e.bus_id)}</b> · ${e.kind === 'breaker' ? 'speed breaker · ' : ''}${esc(e.peak_g)} g${e.depth_mm ? ` · ${esc(e.depth_mm / 10)} cm deep` : ''}${e.photo ? ` · photo ${esc(e.photo)}` : ''} · ${esc(new Date(e.recorded_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }))}${e.is_simulated ? ' · simulated' : ''}</li>`).join('') || '<li class="muted">Nothing yet.</li>'}</ul>
      <h3>Buses sending data now</h3>
      <p>${(state.data.live_buses || []).map((b) => esc(b.bus_id) + ' (' + esc(b.speed_kmh) + ' km/h)').join(', ') || '<span class="muted">None in the last 10 minutes.</span>'}</p>
      <h3>Test the API from a laptop</h3>
      <pre>curl -X POST https://YOUR-APP.vercel.app/api/ingest \\
  -H "Content-Type: application/json" \\
  -H "X-Device-Key: YOUR_INGEST_KEY" \\
  -d '{"bus_id":"BUS-A1","potholes":[{"lat":12.9106,"lng":77.6958,"peak_g":1.3,"speed_kmh":18}]}'</pre>`;
    const btn = $('testHit');
    if (btn) btn.onclick = () => {
      const r = state.data.routes[Math.floor(Math.random() * state.data.routes.length)];
      const p = r.path[Math.floor(Math.random() * r.path.length)];
      const e = { bus_id: r.bus_id, recorded_at: new Date().toISOString(), lat: p[0], lng: p[1], peak_g: +(0.6 + Math.random()).toFixed(2), is_simulated: true };
      state.data.recent_events = [e, ...state.data.recent_events].slice(0, 15);
      state.data.pothole_spots = [...state.data.pothole_spots, { lat: e.lat, lng: e.lng, hits: 2, buses: 1, max_g: e.peak_g, severity: e.peak_g >= 1.2 ? 'high' : e.peak_g >= 0.8 ? 'medium' : 'low', last_seen: e.recorded_at, is_simulated: true }];
      analyseAndRender([e]);
      state.map.pulse(e.lat, e.lng);
    };
  }

  function toMinSafe(t) { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; }

  // ------------------------------------------------------------------ paste your own data
  $('pasteLoad').addEventListener('click', () => {
    try {
      const d = JSON.parse($('pasteBox').value);
      for (const k of ['schools', 'buses', 'routes']) if (!Array.isArray(d[k])) throw new Error(`"${k}" list is missing`);
      d.pothole_spots ||= []; d.congestion_cells ||= []; d.recent_events ||= []; d.live_buses ||= [];
      state.data = d; analyseAndRender();
      $('pasteMsg').textContent = `Loaded ${d.routes.length} routes from ${d.schools.length} schools.`;
    } catch (err) { $('pasteMsg').textContent = 'Could not load: ' + err.message; }
  });

  start().catch((err) => {
    $('headline').textContent = 'Could not load the data';
    $('subline').textContent = err.message;
    console.error(err);
  });
}
