// aggregate.js: the same grouping the Supabase views do (see 001_schema.sql),
// written in JavaScript so the demo works with no database at all.

const r4 = (x) => Math.round(x * 1e4) / 1e4; // about 11 m
const r3 = (x) => Math.round(x * 1e3) / 1e3; // about 110 m

/** Believed when it was hit twice, or when the jolt and the laser agreed. */
export const isConfirmed = (spot) => spot.hits >= 2 || spot.sure_hits > 0;

/** Many jolts at the same ~11 m spot become one pothole spot (like the pothole_spots view). */
export function potholeSpots(events) {
  const groups = new Map();
  for (const e of events) {
    if (e.kind === 'breaker') continue; // speed breakers are saved, but they are not potholes
    const key = r4(e.lat) + ',' + r4(e.lng);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  return [...groups.values()].map((g) => {
    const maxG = Math.max(...g.map((e) => e.peak_g));
    const depth = Math.max(0, ...g.map((e) => e.depth_mm || 0));
    return {
      lat: +(g.reduce((s, e) => s + e.lat, 0) / g.length).toFixed(6),
      lng: +(g.reduce((s, e) => s + e.lng, 0) / g.length).toFixed(6),
      hits: g.length,
      buses: new Set(g.map((e) => e.bus_id)).size,
      max_g: +maxG.toFixed(2),
      severity: maxG >= 1.2 || depth >= 80 ? 'high' : maxG >= 0.8 || depth >= 50 ? 'medium' : 'low',
      last_seen: g.map((e) => e.recorded_at).sort().at(-1),
      is_simulated: g.every((e) => e.is_simulated),
      depth_mm: depth || null,
      sure_hits: g.filter((e) => e.sure).length,
      photo: g.filter((e) => e.photo).sort((a, b) => a.recorded_at < b.recorded_at ? -1 : 1).at(-1)?.photo ?? null,
    };
  });
}

/** Readings grouped into ~110 m squares during the morning rush (like the congestion_cells view). */
export function congestionCells(readings) {
  const groups = new Map();
  for (const r of readings) {
    // India is UTC+5:30, so 6:00 to 9:30 IST is 0:30 to 4:00 UTC
    const d = new Date(r.recorded_at);
    const istMin = (d.getUTCHours() * 60 + d.getUTCMinutes() + 330) % 1440;
    if (istMin < 360 || istMin > 570) continue;
    const key = r3(r.lat) + ',' + r3(r.lng);
    if (!groups.has(key)) groups.set(key, { lat: r3(r.lat), lng: r3(r.lng), n: 0, sum: 0, slow: 0, sim: true });
    const c = groups.get(key);
    c.n++; c.sum += r.speed_kmh; if (r.speed_kmh < 10) c.slow++; if (!r.is_simulated) c.sim = false;
  }
  return [...groups.values()].filter((c) => c.n >= 3).map((c) => ({
    lat: c.lat,
    lng: c.lng,
    samples: c.n,
    avg_speed_kmh: +(c.sum / c.n).toFixed(1),
    slow_share: +(c.slow / c.n).toFixed(2),
    is_simulated: c.sim,
  }));
}
