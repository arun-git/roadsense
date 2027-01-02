// spots.js: many detections -> one pothole, and how urgent it is.
// Used by the pothole dashboard (potholes.js) and by `npm test`.
import { dist } from './geo.js';

export const SAME_POTHOLE_M = 15;  // GPS is only good to a few metres, so detections this close are the same pothole
const SAME_PASS_MS = 5000;         // front and back wheel of one bus: one detection, not two

export const LEVELS = [            // the first one that fits
  { id: 'urgent', name: 'Urgent', from: 100 },
  { id: 'high', name: 'High', from: 60 },
  { id: 'medium', name: 'Medium', from: 35 },
  { id: 'low', name: 'Low', from: 0 },
];

/** Priority points, with the reasons, so anyone can check the sum. */
export function priority(spot) {
  const why = [{ label: spot.hits === 1 ? 'Detected once' : `Detected ${spot.hits} times`, rule: '10 each time', points: spot.hits * 10 }];
  if (spot.buses > 1) why.push({ label: `Felt by ${spot.buses} different buses`, rule: '5 for each extra bus', points: (spot.buses - 1) * 5 });
  if (spot.depth_mm) why.push({ label: `${spot.depth_mm / 10} cm deep`, rule: '3 for each cm, up to 30', points: Math.min(30, Math.round(spot.depth_mm * 0.3)) });
  if (spot.max_g) why.push({ label: `Jolt of ${spot.max_g} g`, rule: '10 for each g, up to 20', points: Math.min(20, Math.round(spot.max_g * 10)) });
  if (spot.status === 'back') why.push({ label: 'Came back after it was fixed', rule: '25 extra', points: 25 });
  const points = why.reduce((sum, w) => sum + w.points, 0);
  return { points, why, level: LEVELS.find((l) => points >= l.from) };
}

/** The photo that belongs to each detection: {eventId: key}. Number 57 used twice by one box? It goes to the newest. */
function matchPhotos(events, photos) {
  const owner = new Map();
  for (const e of events) if (e.photo) owner.set(`${e.bus_id}/${e.photo}`, e.id);
  const out = new Map();
  for (const e of events) {
    const keys = [`event/${e.id}`, e.photo && owner.get(`${e.bus_id}/${e.photo}`) === e.id && `${e.bus_id}/${e.photo}`];
    const found = keys.filter((k) => k && photos[k]);
    if (found.length) out.set(e.id, found);
  }
  return out;
}

/**
 * events must be in the order they were saved: a pothole keeps its id (its first detection) as more arrive.
 * Simulated and real detections never join the same pothole.
 */
export function buildSpots({ events, photos = {}, status = {} }, radius = SAME_POTHOLE_M) {
  const spots = [];
  const grid = new Map();                                    // squares a bit bigger than the radius, to search only nearby
  const size = Math.max(radius, 1) / 100000;
  const cell = (lat, lng) => [Math.floor(lat / size), Math.floor(lng / size)];
  for (const e of events) {
    const [a, b] = cell(e.lat, e.lng);
    let best = null, bestM = radius;
    for (let i = a - 2; i <= a + 2; i++) for (let j = b - 2; j <= b + 2; j++) {
      for (const s of grid.get(`${i},${j}`) || []) {
        if (s.is_simulated !== Boolean(e.is_simulated)) continue;
        const m = dist([s.lat, s.lng], [e.lat, e.lng]);
        if (m <= bestM) { best = s; bestM = m; }
      }
    }
    if (!best) {
      best = { id: e.id, lat: e.lat, lng: e.lng, is_simulated: Boolean(e.is_simulated), events: [] };
      spots.push(best);
      const key = `${a},${b}`;                               // stays in the square of its first detection
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(best);
    }
    best.events.push(e);
  }

  const pictures = matchPhotos(events, photos);
  for (const s of spots) {
    const list = [...s.events].sort((x, y) => Date.parse(x.recorded_at) - Date.parse(y.recorded_at));
    const mean = (k) => +(list.reduce((sum, e) => sum + e[k], 0) / list.length).toFixed(6);
    const passes = [];
    for (const e of list) {
      const last = passes.findLast((p) => p.bus_id === e.bus_id);
      const t = Date.parse(e.recorded_at);
      if (last && t - last.end <= SAME_PASS_MS) { last.end = t; last.events.push(e); } else passes.push({ bus_id: e.bus_id, end: t, events: [e] });
    }
    const marks = s.events.map((e) => status[e.id]).filter(Boolean).sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
    const mark = marks.at(-1);
    const fixedAndHitAgain = mark?.status === 'fixed' && Date.parse(list.at(-1).recorded_at) > Date.parse(mark.at);
    Object.assign(s, {
      lat: mean('lat'), lng: mean('lng'),
      hits: passes.length,
      buses: new Set(list.map((e) => e.bus_id)).size,
      depth_mm: Math.max(0, ...list.map((e) => e.depth_mm || 0)) || null,
      max_g: +Math.max(0, ...list.map((e) => e.peak_g || 0)).toFixed(2),
      sure: list.some((e) => e.sure),
      first_seen: list[0].recorded_at,
      last_seen: list.at(-1).recorded_at,
      status: fixedAndHitAgain ? 'back' : mark?.status || 'open',
      status_at: mark?.at,
      history: passes.reverse().map((p) => ({
        bus_id: p.bus_id, at: p.events[0].recorded_at, speed_kmh: p.events[0].speed_kmh,
        peak_g: Math.max(...p.events.map((e) => e.peak_g || 0)),
        depth_mm: Math.max(0, ...p.events.map((e) => e.depth_mm || 0)) || null,
        photo: p.events.find((e) => e.photo)?.photo || null,
        sure: p.events.some((e) => e.sure),
      })),
      photos: [...list].reverse().flatMap((e) => (pictures.get(e.id) || []).map((key) => ({ key, v: photos[key], at: e.recorded_at }))),
      missing_photos: list.filter((e) => e.photo && !pictures.has(e.id)).map((e) => ({ bus_id: e.bus_id, number: e.photo })),
    });
    s.confirmed = s.hits >= 2 || s.sure;
    s.priority = priority(s);
  }
  return spots.sort((a, b) => b.priority.points - a.priority.points || Date.parse(b.last_seen) - Date.parse(a.last_seen));
}

const BENGALURU = (lat, lng) => lat > 12.5 && lat < 13.5 && lng > 77.2 && lng < 78.0; // same box as api/ingest.js
export const inBengaluru = BENGALURU;

/** Reads a file from the box's memory card (rides/*.csv). See firmware/roadsense_esp32/log.h for the lines. */
export function readCard(text) {
  const out = { potholes: [], breakers: 0, noClock: 0, outside: 0, broken: 0, lines: 0 };
  for (const line of String(text).split(/\r?\n/)) {
    if (!line) continue;
    out.lines++;
    if (!line.startsWith('E,')) { if (!/^[RN],/.test(line)) out.broken++; continue; }
    const f = line.split(',');
    const [t, lat, lng, speed, g] = f.slice(1, 6).map(Number);
    const [sure, depth, photo] = f.slice(7, 10).map(Number);
    const bad = f.length !== 10 || f.slice(1).some((x) => x.trim() === '') || ![t, lat, lng, speed, g, sure, depth, photo].every(Number.isFinite);
    if (bad || !['pothole', 'breaker'].includes(f[6]) || g < 0 || g > 16 || t < 0 || t > 4102444800000) { out.broken++; continue; }
    if (t < 1767225600000) { out.noClock++; continue; }        // the GPS had no time yet
    if (!BENGALURU(lat, lng)) { out.outside++; continue; }
    if (f[6] === 'breaker') out.breakers++;
    out.potholes.push({ recorded_at: new Date(t).toISOString(), lat, lng, speed_kmh: speed, peak_g: g, kind: f[6], sure: sure === 1,
      ...(depth >= 0 && depth <= 1000 ? { depth_mm: depth } : {}), ...(photo > 0 ? { photo } : {}) });
  }
  return out;
}

/** "57.jpg" -> 57, "57_2.jpg" -> 57, anything else -> null */
export function photoNumber(name) {
  const m = String(name).match(/^(\d{1,9})(?:_\d+)?\.jpe?g$/i);
  return m && Number(m[1]) > 0 ? Number(m[1]) : null;
}
