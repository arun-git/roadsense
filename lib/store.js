// store.js: where data lives.
//  - If SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set (Vercel env vars), use Supabase.
//  - Otherwise use DEMO MODE: the simulated public/demo-data.json plus anything posted
//    since the server started (kept in memory only, so it vanishes on restart).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { potholeSpots } from '../public/js/aggregate.js';

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
export const supabase = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null;
export const mode = supabase ? 'supabase' : 'demo';

// ---- demo mode memory ----
let demo = null;
const memory = { events: [], latest: new Map() };
function demoData() {
  if (!demo) demo = JSON.parse(readFileSync(join(process.cwd(), 'public', 'demo-data.json'), 'utf8'));
  return demo;
}

/** Everything the dashboard needs. */
export async function loadDashboardData() {
  if (!supabase) {
    const d = demoData();
    // live events are added on top of the simulated spots
    return {
      ...d,
      mode: 'demo',
      pothole_spots: [...d.pothole_spots, ...potholeSpots(memory.events)],
      recent_events: [...memory.events].reverse().concat(d.recent_events).slice(0, 15),
      live_buses: [...memory.latest.values()],
    };
  }
  const ask = async (q) => {
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return data;
  };
  const tenMinAgo = new Date(Date.now() - 10 * 60000).toISOString();
  const [schools, buses, routes, spots, cells, recent, fresh] = await Promise.all([
    ask(supabase.from('schools').select('*')),
    ask(supabase.from('buses').select('*')),
    ask(supabase.from('routes').select('*')),
    ask(supabase.from('pothole_spots').select('*').limit(5000)),
    ask(supabase.from('congestion_cells').select('*').limit(20000)),
    ask(supabase.from('pothole_events').select('*').order('recorded_at', { ascending: false }).limit(15)),
    ask(supabase.from('readings').select('bus_id,recorded_at,lat,lng,speed_kmh').gte('recorded_at', tenMinAgo).order('recorded_at', { ascending: false }).limit(500)),
  ]);
  // newest reading per bus = where each bus is right now
  const live = new Map();
  for (const r of fresh) if (!live.has(r.bus_id)) live.set(r.bus_id, r);
  return {
    mode: 'supabase', generated_at: new Date().toISOString(),
    schools, buses, routes, pothole_spots: spots, congestion_cells: cells,
    recent_events: recent, live_buses: [...live.values()],
  };
}

/** Save what a bus sent. Returns how many rows were saved. */
export async function saveFromDevice(busId, readings, potholes) {
  if (!supabase) {
    const d = demoData();
    if (!d.buses.some((b) => b.id === busId)) throw new Error(`unknown bus_id "${busId}"`);
    const seen = new Set(memory.events.map((e) => e.bus_id + e.recorded_at));
    memory.events.push(...potholes.filter((p) => !seen.has(busId + p.recorded_at)).map((p) => ({ ...p, bus_id: busId, is_simulated: false })));
    const last = readings.at(-1);
    if (last) memory.latest.set(busId, { ...last, bus_id: busId });
    return { readings: readings.length, potholes: potholes.length };
  }
  // A bus that lost Wi-Fi halfway sends the same rows again: the database keeps only the first copy.
  const once = { onConflict: 'bus_id,recorded_at', ignoreDuplicates: true };
  const tag = (rows) => rows.map((r) => ({ ...r, bus_id: busId, is_simulated: false }));
  if (readings.length) {
    const { error } = await supabase.from('readings').upsert(tag(readings), once);
    if (error) throw new Error(error.message);
  }
  if (potholes.length) {
    const { error } = await supabase.from('pothole_events').upsert(tag(potholes), once);
    if (error) throw new Error(error.message);
  }
  return { readings: readings.length, potholes: potholes.length };
}
