// generate-seed.mjs: builds the SIMULATED demo data.
//
//   node scripts/generate-seed.mjs          -> writes supabase/seed.sql and public/demo-data.json
//   node scripts/generate-seed.mjs --snap   -> same, but first snaps routes to real roads using the
//                                              free OSRM demo server (needs internet; be polite, run rarely)
//
// What it simulates, for 5 school days:
//   - each bus drives its route; a GPS reading every 10 seconds (speed slows near traffic hotspots)
//   - hidden "true" potholes on the roads; a bus that drives over one detects it 70% of the time
// Everything it writes has is_simulated = true.

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NODES } from '../public/js/basemap.js';
import { dist, densify, lengthKm, seededRandom, toMin, distToSegment } from '../public/js/geo.js';
import { potholeSpots, congestionCells } from '../public/js/aggregate.js';
import { SCHOOLS, BUSES, HOTSPOTS, FREE_FLOW_KMH, SCHOOL_DAYS, POTHOLE_COUNT } from '../data/world.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const rand = seededRandom(2027);
const between = (a, b) => a + (b - a) * rand();

// ---- 1. Route shapes --------------------------------------------------------
async function snapToRoads(points) {
  const coords = points.map(([lat, lng]) => `${lng},${lat}`).join(';');
  const url = `https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson`;
  const res = await fetch(url, { headers: { 'User-Agent': 'roadsense-student-project' } });
  if (!res.ok) throw new Error('OSRM said ' + res.status);
  const json = await res.json();
  return json.routes[0].geometry.coordinates.map(([lng, lat]) => [lat, lng]);
}

async function routeShape(bus) {
  const school = SCHOOLS.find((s) => s.id === bus.school_id);
  const waypoints = [...bus.via.map((n) => NODES[n]), [school.lat, school.lng]];
  if (process.argv.includes('--snap')) {
    try { return await snapToRoads(waypoints); } catch (e) { console.warn(`  snap failed for ${bus.id} (${e.message}); using sketch`); }
  }
  return waypoints;
}

// ---- 2. Speed model ----------------------------------------------------------
/** Typical speed (km/h) at a point. Near a hotspot it drops towards that hotspot's minKmh. */
function speedAt(p, dayFactor = 1) {
  let v = FREE_FLOW_KMH * dayFactor;
  for (const h of HOTSPOTS) {
    const d = dist(p, NODES[h.at]);
    if (d < h.r) {
      const closeness = 1 - d / h.r; // 1 at the centre, 0 at the edge
      v = Math.min(v, FREE_FLOW_KMH - (FREE_FLOW_KMH - h.minKmh * dayFactor) * closeness);
    }
  }
  return Math.max(2, v);
}

/** Minutes after departure at every point of a path, using the typical speed. */
function timePath(points, dayFactor = 1) {
  const out = [[...points[0], 0]];
  let t = 0;
  for (let i = 1; i < points.length; i++) {
    const m = dist(points[i - 1], points[i]);
    t += (m / 1000 / speedAt(points[i], dayFactor)) * 60;
    out.push([...points[i], t]);
  }
  return out;
}

// ---- 3. Build everything -------------------------------------------------------
const routes = [];
for (const bus of BUSES) {
  const school = SCHOOLS.find((s) => s.id === bus.school_id);
  const shape = densify(await routeShape(bus), 80);
  const timed = timePath(shape);
  const minutes = timed.at(-1)[2];
  const arrive = toMin(school.start_time) - 15; // reach school 15 minutes before it starts
  const depart = Math.round(arrive - minutes);
  routes.push({
    id: 'R-' + bus.label,
    bus_id: bus.id,
    school_id: bus.school_id,
    name: `${bus.from} to ${school.name}`,
    depart_time: `${String(Math.floor(depart / 60)).padStart(2, '0')}:${String(depart % 60).padStart(2, '0')}`,
    length_km: +lengthKm(shape).toFixed(2),
    path: timed.map(([a, b, t]) => [+a.toFixed(5), +b.toFixed(5), +t.toFixed(1)]),
    is_simulated: true,
  });
}

// Hidden "true" potholes, placed on roads that buses use
const allSegments = routes.flatMap((r) => r.path.slice(1).map((p, i) => [r.path[i], p]));
const truePotholes = [];
while (truePotholes.length < POTHOLE_COUNT) {
  const [a, b] = allSegments[Math.floor(rand() * allSegments.length)];
  const f = rand();
  const p = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  if (truePotholes.some((q) => dist(q.p, p) < 60)) continue; // keep them apart
  const x = rand();
  truePotholes.push({ p, severity: x < 0.4 ? 'low' : x < 0.8 ? 'medium' : 'high' });
}
const gRange = { low: [0.5, 0.78], medium: [0.82, 1.18], high: [1.22, 1.8] };

// Simulate every trip on every day
const readings = [];
const events = [];
const jitter = (p, m) => [p[0] + ((rand() - 0.5) * 2 * m) / 110540, p[1] + ((rand() - 0.5) * 2 * m) / 111320];
for (const day of SCHOOL_DAYS) {
  for (const r of routes) {
    const dayFactor = between(0.85, 1.15);
    const startMin = toMin(r.depart_time) + Math.round(between(-4, 4));
    const pts = r.path.map(([a, b]) => [a, b]);
    const timed = timePath(pts, dayFactor);
    const toIso = (min) => {
      const d = new Date(`${day}T00:00:00+05:30`);
      return new Date(d.getTime() + min * 60000).toISOString();
    };
    // a reading every 10 seconds
    const total = timed.at(-1)[2];
    let k = 1;
    for (let t = 0; t <= total; t += 10 / 60) {
      while (k < timed.length - 1 && timed[k][2] < t) k++;
      const a = timed[k - 1], b = timed[k];
      const f = b[2] > a[2] ? (t - a[2]) / (b[2] - a[2]) : 0;
      const p = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      const speed = Math.max(0, speedAt(p, dayFactor) * between(0.8, 1.2));
      const gp = jitter(p, 4); // GPS is good to about 4 m
      readings.push({ bus_id: r.bus_id, recorded_at: toIso(startMin + t), lat: +gp[0].toFixed(6), lng: +gp[1].toFixed(6), speed_kmh: +speed.toFixed(1), is_simulated: true });
    }
    // pothole detections
    for (const ph of truePotholes) {
      let hitAt = -1;
      for (let i = 1; i < timed.length; i++) {
        if (distToSegment(ph.p, timed[i - 1], timed[i]) < 4) { hitAt = i; break; }
      }
      if (hitAt < 0 || rand() > 0.7) continue; // the wheel missed it this time
      const gp = jitter(ph.p, 1.5);
      const [lo, hi] = gRange[ph.severity];
      events.push({ bus_id: r.bus_id, recorded_at: toIso(startMin + timed[hitAt][2]), lat: +gp[0].toFixed(6), lng: +gp[1].toFixed(6), peak_g: +between(lo, hi).toFixed(2), speed_kmh: +speedAt(ph.p, dayFactor).toFixed(1), is_simulated: true });
    }
  }
}
events.sort((a, b) => a.recorded_at.localeCompare(b.recorded_at));
// A simulated depth for each, in step with how hard it was hit. Every fourth one: the laser could not tell.
events.forEach((e, i) => { e.depth_mm = i % 4 === 3 ? null : Math.round(e.peak_g * 55); });

// ---- 4. Write supabase/seed.sql ------------------------------------------------
const q = (v) => (v === null || v === undefined ? 'null' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const insert = (table, cols, rows) => {
  const out = [];
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500).map((r) => '(' + cols.map((c) => q(r[c])).join(',') + ')').join(',\n');
    out.push(`insert into ${table} (${cols.join(',')}) values\n${chunk};`);
  }
  return out.join('\n');
};
const sql = [
  '-- SIMULATED demo data for RoadSense. Generated by scripts/generate-seed.mjs. Every row has is_simulated = true.',
  '-- Run AFTER the files in supabase/migrations. It deletes old simulated rows first, so it is safe to run again.',
  'begin;',
  'delete from pothole_events where is_simulated; delete from readings where is_simulated;',
  'delete from routes where is_simulated; delete from buses where is_simulated; delete from schools where is_simulated;',
  insert('schools', ['id', 'name', 'area', 'lat', 'lng', 'start_time', 'is_simulated'], SCHOOLS.map((s) => ({ ...s, is_simulated: true }))),
  insert('buses', ['id', 'school_id', 'label', 'capacity', 'students', 'is_simulated'], BUSES.map((b) => ({ ...b, is_simulated: true }))),
  insert('routes', ['id', 'bus_id', 'school_id', 'name', 'depart_time', 'length_km', 'path', 'is_simulated'], routes.map((r) => ({ ...r, path: JSON.stringify(r.path) }))),
  insert('readings', ['bus_id', 'recorded_at', 'lat', 'lng', 'speed_kmh', 'is_simulated'], readings),
  insert('pothole_events', ['bus_id', 'recorded_at', 'lat', 'lng', 'peak_g', 'speed_kmh', 'depth_mm', 'is_simulated'], events),
  'commit;',
].join('\n\n');
mkdirSync(join(root, 'supabase'), { recursive: true });
writeFileSync(join(root, 'supabase/seed.sql'), sql + '\n');

// ---- 5. Write public/demo-data.json (what the dashboard shows with no database) --
const demo = {
  mode: 'demo',
  note: 'All schools, buses, routes, readings and potholes in this file are SIMULATED for the demo.',
  generated_at: new Date().toISOString(),
  schools: SCHOOLS.map((s) => ({ ...s, is_simulated: true })),
  buses: BUSES.map(({ via, from, ...b }) => ({ ...b, is_simulated: true })),
  routes,
  pothole_spots: potholeSpots(events),
  pothole_events: events.map((e, i) => ({ id: i + 1, ...e })),
  congestion_cells: congestionCells(readings),
  recent_events: events.slice(-12).reverse(),
  live_buses: [],
};
writeFileSync(join(root, 'public/demo-data.json'), JSON.stringify(demo));

console.log(`routes ${routes.length}, readings ${readings.length}, pothole events ${events.length}, ` +
  `spots ${demo.pothole_spots.length}, congestion cells ${demo.congestion_cells.length}`);
console.log('wrote supabase/seed.sql and public/demo-data.json');
