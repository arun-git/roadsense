// analysis.js: the "brain" of RoadSense. Pure JavaScript, no libraries.
// It runs in the browser (dashboard) and in Node (scripts/test-analysis.mjs).
//
//  1. findSharedStretches  where buses from different schools drive the same road,
//                          in the same direction, at about the same time
//  2. buildSharingPlan     which buses could merge, and where a shared shuttle helps
//  3. roadHealth           a 0-100 score for each ~200 m of road (potholes + delay)
//
// Change the numbers in DEFAULTS to see how the plan changes.

import { dist, densify, cellKey, cellCenter, toMin, fmtMin, distToSegment } from './geo.js';
import { isConfirmed } from './aggregate.js';
import { NODES, PLACES, roadOf } from './basemap.js';

export const DEFAULTS = {
  windowMin: 20,         // buses within 20 minutes of each other count as "same time"
  minStretchKm: 0.5,     // ignore shared bits shorter than this
  mergeMinShare: 0.5,    // merge two buses if at least half of the shorter route is shared
  mergeMaxSchoolKm: 3,   // ...and their schools are at most 3 km apart
  mergeMaxStartGap: 25,  // ...and school start times differ by at most 25 minutes
  poolMinKm: 2,          // a shared shuttle is only worth it on a stretch of 2 km or more
  poolMinBuses: 3,       // ...used by 3 or more buses
  kmPerLitre: 4,         // diesel school bus mileage
  dieselRs: 90,          // rupees per litre
  co2KgPerLitre: 2.68,   // kg of CO2 from burning 1 litre of diesel
  tripsPerDay: 2,        // morning + afternoon
  schoolDays: 220,       // per year
};

// ---------------------------------------------------------------------------
// Step 0: turn each route into a list of grid "edges" with clock times
// ---------------------------------------------------------------------------
function prepareRoutes(data) {
  const schools = Object.fromEntries(data.schools.map((s) => [s.id, s]));
  const buses = Object.fromEntries(data.buses.map((b) => [b.id, b]));
  return data.routes.map((r) => {
    const start = toMin(r.depart_time);
    const pts = densify(r.path.map(([lat, lng, t]) => [lat, lng, t ?? 0]), 40);
    const edges = [];
    let prev = null;
    for (const p of pts) {
      const key = cellKey(p);
      if (prev && key !== prev.key) {
        edges.push({ id: prev.key + '>' + key, t: start + p[2], a: [prev.p[0], prev.p[1]], b: [p[0], p[1]] });
      }
      if (!prev || key !== prev.key) prev = { key, p };
    }
    const bus = buses[r.bus_id] || { capacity: 40, students: 0 };
    return { ...r, start, edges, bus, school: schools[r.school_id], pts };
  });
}

/** Name of the nearest labelled place to a point. */
function placeName(p) {
  let best = null, bestD = Infinity;
  for (const [id, name] of Object.entries(PLACES)) {
    const d = dist(p, NODES[id]);
    if (d < bestD) { bestD = d; best = id; }
  }
  return { id: best, name: PLACES[best], near: bestD > 400 };
}

// ---------------------------------------------------------------------------
// Step 1: shared stretches
// ---------------------------------------------------------------------------
export function findSharedStretches(data, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const routes = prepareRoutes(data);

  // Which routes use each edge? An edge id includes its direction (cell A > cell B),
  // so buses going opposite ways never count as sharing.
  const byEdge = new Map();
  routes.forEach((r) => r.edges.forEach((e) => {
    if (!byEdge.has(e.id)) byEdge.set(e.id, []);
    byEdge.get(e.id).push({ route: r, t: e.t });
  }));

  // On each edge, split the buses into time groups: a gap bigger than the window starts a new group.
  const groupOf = new Map(); // "edgeId|routeId" -> sorted list of route ids in its time group
  for (const [edgeId, list] of byEdge) {
    list.sort((x, y) => x.t - y.t);
    let group = [];
    const flush = () => {
      const ids = group.map((g) => g.route.id).sort();
      group.forEach((g) => groupOf.set(edgeId + '|' + g.route.id, ids));
    };
    list.forEach((item, i) => {
      if (i > 0 && item.t - list[i - 1].t > o.windowMin) { flush(); group = []; }
      group.push(item);
    });
    flush();
  }

  // Walk each route; consecutive edges with the same group of buses form one stretch.
  const routeById = Object.fromEntries(routes.map((r) => [r.id, r]));
  const stretches = new Map();
  for (const r of routes) {
    let cur = null;
    const close = () => {
      if (!cur) return;
      const ids = cur.ids;
      const schoolsIn = new Set(ids.map((id) => routeById[id].school_id));
      const km = cur.m / 1000;
      const key = ids.join(',') + '@' + cur.first;
      if (schoolsIn.size >= 2 && km >= o.minStretchKm && !stretches.has(key)) {
        const times = ids.map((id) => {
          const e = routeById[id].edges.find((x) => x.id === cur.first);
          return e ? e.t : NaN;
        }).filter((t) => !isNaN(t));
        const from = placeName(cur.points[0]);
        const to = placeName(cur.points.at(-1));
        stretches.set(key, {
          id: 'S' + (stretches.size + 1),
          routes: ids,
          schools: [...schoolsIn].sort(),
          buses: ids.length,
          students: ids.reduce((s, id) => s + (routeById[id].bus.students || 0), 0),
          km: +km.toFixed(2),
          points: cur.points,
          from: from.name, to: to.name,
          road: roadOf(from.id, to.id) || '',
          tFirst: Math.min(...times), tLast: Math.max(...times),
        });
      }
      cur = null;
    };
    for (const e of r.edges) {
      const ids = groupOf.get(e.id + '|' + r.id);
      const sig = ids.join(',');
      if (cur && cur.sig === sig) {
        cur.points.push(e.b); cur.m += dist(e.a, e.b);
      } else {
        close();
        cur = { sig, ids, first: e.id, points: [e.a, e.b], m: dist(e.a, e.b) };
      }
    }
    close();
  }
  // Most buses first, then the longest
  return [...stretches.values()].sort((a, b) => b.buses - a.buses || b.km - a.km)
    .map((s, i) => ({ ...s, id: 'S' + (i + 1), label: `${s.from} to ${s.to}`,
      when: s.tLast - s.tFirst < 1 ? fmtMin(s.tFirst) : `${fmtMin(s.tFirst).replace(/ [ap]m$/, '')} to ${fmtMin(s.tLast)}` }));
}

// ---------------------------------------------------------------------------
// Step 2: bus sharing plan
// ---------------------------------------------------------------------------
export function buildSharingPlan(data, stretches, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const routes = Object.fromEntries(data.routes.map((r) => [r.id, r]));
  const buses = Object.fromEntries(data.buses.map((b) => [b.id, b]));
  const schools = Object.fromEntries(data.schools.map((s) => [s.id, s]));
  const info = (rid) => {
    const r = routes[rid], b = buses[r.bus_id] || {};
    return { r, b, s: schools[r.school_id], km: r.length_km, students: b.students || 0, cap: b.capacity || 40 };
  };

  // How many km does each pair of routes share?
  const pairKm = new Map();
  for (const s of stretches) {
    for (let i = 0; i < s.routes.length; i++) for (let j = i + 1; j < s.routes.length; j++) {
      const a = s.routes[i], b = s.routes[j];
      if (routes[a].school_id === routes[b].school_id) continue;
      const k = a + '|' + b;
      pairKm.set(k, (pairKm.get(k) || 0) + s.km);
    }
  }

  // --- 2a. Merges: two half-empty buses become one -----------------------
  const merges = [];
  const used = new Set();
  const candidates = [...pairKm.entries()].map(([k, km]) => ({ ids: k.split('|'), km })).sort((x, y) => y.km - x.km);
  for (const c of candidates) {
    const [A, B] = c.ids.map(info);
    if (used.has(A.r.id) || used.has(B.r.id)) continue;
    const shorter = Math.min(A.km, B.km);
    const schoolGapKm = (dist([A.s.lat, A.s.lng], [B.s.lat, B.s.lng]) * 1.4) / 1000; // x1.4: roads are not straight
    const startGap = Math.abs(toMin(A.s.start_time) - toMin(B.s.start_time));
    const keep = A.cap >= B.cap ? A : B; // keep the bigger bus
    const checks = {
      shared: c.km / shorter >= o.mergeMinShare,
      close: schoolGapKm <= o.mergeMaxSchoolKm,
      timing: startGap <= o.mergeMaxStartGap,
      seats: A.students + B.students <= keep.cap,
    };
    if (!Object.values(checks).every(Boolean)) continue;
    used.add(A.r.id); used.add(B.r.id);
    const kmSavedPerTrip = Math.max(0, c.km - schoolGapKm);
    const first = toMin(A.s.start_time) <= toMin(B.s.start_time) ? A : B;
    merges.push({
      type: 'merge',
      routes: [A.r.id, B.r.id],
      keepBus: keep.b.id, freeBus: (keep === A ? B : A).b.id,
      schools: [A.s.id, B.s.id],
      sharedKm: +c.km.toFixed(1),
      detourKm: +schoolGapKm.toFixed(1),
      students: A.students + B.students, seats: keep.cap,
      busesSaved: 1,
      kmSavedPerDay: +(kmSavedPerTrip * o.tripsPerDay).toFixed(1),
      text: `Merge ${A.b.label || A.b.id} (${A.s.name}) and ${B.b.label || B.b.id} (${B.s.name}). One ${keep.cap}-seat bus carries ${A.students + B.students} students, drops at ${first.s.name} first, then drives ${schoolGapKm.toFixed(1)} km to ${(first === A ? B : A).s.name}.`,
    });
  }

  // --- 2b. Shared shuttle (trunk) on busy stretches -------------------------
  // Feeder buses bring students to the start of the stretch, one big shuttle
  // drives the stretch, then students walk or take a short hop to school.
  const shuttles = [];
  const mergedInto = new Map(); // a merged pair counts as one bus
  merges.forEach((m) => m.routes.forEach((r) => mergedInto.set(r, m.routes.join('+'))));
  for (const s of stretches) {
    if (s.km < o.poolMinKm) continue;
    const units = new Map();
    for (const rid of s.routes) {
      const u = mergedInto.get(rid) || rid;
      const { students, cap } = info(rid);
      const cur = units.get(u) || { students: 0, cap: 0 };
      units.set(u, { students: cur.students + students, cap: Math.max(cur.cap, cap) });
    }
    const n = units.size;
    if (n < o.poolMinBuses) continue;
    const students = [...units.values()].reduce((a, u) => a + u.students, 0);
    const cap = Math.max(...[...units.values()].map((u) => u.cap));
    const needed = Math.ceil(students / cap);
    if (needed >= n) continue;
    shuttles.push({
      type: 'shuttle',
      stretch: s.id,
      routes: s.routes,
      schools: s.schools,
      sharedKm: s.km,
      buses: n, busesNeeded: needed, students, seats: cap,
      kmSavedPerDay: +((n - needed) * s.km * o.tripsPerDay).toFixed(1),
      busesSaved: 0, // buses still needed for the feeder legs
      text: `Shared shuttle on ${s.road || 'the stretch'} from ${s.from} to ${s.to} (${s.km} km, ${s.when}): ${n} buses carry ${students} students; ${needed} ${needed === 1 ? 'bus is' : 'buses are'} enough, with a transfer stop at ${s.from}.`,
    });
  }

  // --- 2c. Add it all up ------------------------------------------------------
  const items = [...merges, ...shuttles];
  const kmDay = items.reduce((a, i) => a + i.kmSavedPerDay, 0);
  const litresYear = (kmDay * o.schoolDays) / o.kmPerLitre;
  const totals = {
    busesSaved: merges.length,
    kmPerDay: +kmDay.toFixed(1),
    kmPerYear: Math.round(kmDay * o.schoolDays),
    litresPerYear: Math.round(litresYear),
    rupeesPerYear: Math.round(litresYear * o.dieselRs),
    co2TonnesPerYear: +((litresYear * o.co2KgPerLitre) / 1000).toFixed(1),
  };
  return { merges, shuttles, totals, assumptions: o };
}

// ---------------------------------------------------------------------------
// Step 3: road health score for each ~200 m piece of every bus route
// ---------------------------------------------------------------------------
export function roadHealth(data, segmentM = 200) {
  const spots = data.pothole_spots || [];
  const cells = new Map((data.congestion_cells || []).map((c) => [c.lat.toFixed(3) + ',' + c.lng.toFixed(3), c]));
  const seen = new Set();
  const out = [];
  for (const r of data.routes) {
    const pts = densify(r.path.map(([a, b]) => [a, b]), 20);
    let piece = [pts[0]], m = 0;
    for (let i = 1; i < pts.length; i++) {
      piece.push(pts[i]); m += dist(pts[i - 1], pts[i]);
      if (m < segmentM && i < pts.length - 1) continue;
      const mid = piece[Math.floor(piece.length / 2)];
      const dir = Math.round(((Math.atan2(piece.at(-1)[1] - piece[0][1], piece.at(-1)[0] - piece[0][0]) * 180) / Math.PI + 360) / 90) % 4;
      const key = cellKey(mid, 0.0012) + '/' + dir;
      if (!seen.has(key) && m > 30) {
        seen.add(key);
        let potholes = 0;
        for (const s of spots) {
          if (!isConfirmed(s)) continue; // only confirmed potholes
          for (let k = 1; k < piece.length; k++) {
            if (distToSegment([s.lat, s.lng], piece[k - 1], piece[k]) < 25) { potholes++; break; }
          }
        }
        // slow share: average over the ~110 m cells this piece passes through
        const slow = [];
        const done = new Set();
        for (const p of piece) {
          const k = p[0].toFixed(3) + ',' + p[1].toFixed(3);
          if (done.has(k)) continue; done.add(k);
          if (cells.has(k)) slow.push(cells.get(k).slow_share);
        }
        const slowShare = slow.length ? slow.reduce((a, b) => a + b, 0) / slow.length : 0;
        const perKm = potholes / (m / 1000);
        const score = Math.round(100 - Math.min(50, perKm * 10) - Math.min(50, slowShare * 100));
        out.push({ points: piece, km: +(m / 1000).toFixed(2), potholes, slowShare: +slowShare.toFixed(2), score,
          grade: score >= 70 ? 'good' : score >= 40 ? 'fair' : 'poor' });
      }
      piece = [pts[i]]; m = 0;
    }
  }
  return out;
}

/**
 * GPS is never perfect, so one pothole can show up as two spots a few metres apart.
 * Spots closer than 15 m are treated as the same pothole.
 */
const LEVELS = ['low', 'medium', 'high'];
export function mergeNearbySpots(spots, metres = 15) {
  const out = [];
  for (const s of [...spots].sort((a, b) => b.hits - a.hits)) {
    const twin = out.find((o) => dist([o.lat, o.lng], [s.lat, s.lng]) < metres);
    if (!twin) { out.push({ ...s }); continue; }
    twin.hits += s.hits;
    twin.buses = Math.max(twin.buses, s.buses);
    twin.max_g = Math.max(twin.max_g, s.max_g);
    if (LEVELS.indexOf(s.severity) > LEVELS.indexOf(twin.severity)) twin.severity = s.severity;
    twin.depth_mm = Math.max(twin.depth_mm || 0, s.depth_mm || 0) || null;
    twin.sure_hits = (twin.sure_hits || 0) + (s.sure_hits || 0);
    twin.photo = (s.last_seen > twin.last_seen && s.photo) || twin.photo || s.photo;
    if (s.last_seen > twin.last_seen) twin.last_seen = s.last_seen;
    twin.is_simulated = twin.is_simulated && s.is_simulated;
  }
  return out;
}

/** Everything the dashboard needs, in one call. */
export function analyse(input, opts = {}) {
  const data = { ...input, pothole_spots: mergeNearbySpots(input.pothole_spots || []) };
  const stretches = findSharedStretches(data, opts);
  const plan = buildSharingPlan(data, stretches, opts);
  const health = roadHealth(data);
  const confirmed = (data.pothole_spots || []).filter(isConfirmed);
  const top = stretches[0];
  const schoolName = Object.fromEntries(data.schools.map((s) => [s.id, s.name]));
  return {
    stretches, plan, health, potholes: data.pothole_spots,
    kpis: {
      potholes: confirmed.length,
      severe: confirmed.filter((s) => s.severity === 'high').length,
      slowCells: (data.congestion_cells || []).filter((c) => c.slow_share >= 0.4).length,
      sharedKm: +stretches.reduce((a, s) => a + s.km, 0).toFixed(1),
      poorKm: +health.filter((h) => h.grade === 'poor').reduce((a, h) => a + h.km, 0).toFixed(1),
    },
    headline: top
      ? `${top.buses} buses from ${top.schools.length} schools share ${top.road || 'the road'} from ${top.from} to ${top.to}, ${top.when}`
      : 'No shared stretches found yet',
    headlineSchools: top ? top.schools.map((id) => schoolName[id]) : [],
  };
}
