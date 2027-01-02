// potholes.js: what the pothole dashboard (public/potholes.html) reads and writes.
import { supabase, mode, demoData } from './store.js';
import { local, saveLocal, saveLocalPhoto, readLocalPhoto } from './local.js';

const COLUMNS = 'id,bus_id,recorded_at,lat,lng,speed_kmh,peak_g,sure,depth_mm,photo,is_simulated';
const MAX_EVENTS = 20000;
export const STATUSES = ['open', 'reported', 'fixed', 'hidden'];

const isMissingTable = (e) => ['42P01', 'PGRST205'].includes(e.code);
const SETUP = 'Photos and repair status are off: run supabase/migrations/003_photos_and_status.sql in the Supabase SQL editor.';

/** Supabase hands out at most 1000 rows at a time, so ask page by page. */
async function allRows(ask, max) {
  const rows = [];
  while (rows.length < max) {
    const { data, error } = await ask(rows.length, rows.length + 999);
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return rows;
}

/** Every detection (oldest first), which photos we have, and what was done about each pothole. */
export async function loadPotholes() {
  if (!supabase) {
    const d = demoData();
    return {
      mode, saved: local.saving, buses: d.buses.map((b) => b.id),
      events: [...d.pothole_events, ...local.events.filter((e) => e.kind !== 'breaker')],
      photos: local.photos, status: local.status,
    };
  }
  const buses = await allRows((a, b) => supabase.from('buses').select('id').order('id').range(a, b), 1000);
  const events = await allRows((a, b) => supabase.from('pothole_events').select(COLUMNS).eq('kind', 'pothole').order('id', { ascending: false }).range(a, b), MAX_EVENTS);
  const out = { mode, saved: true, buses: buses.map((b) => b.id), events: events.reverse(), photos: {}, status: {} };
  try {
    const photos = await allRows((a, b) => supabase.from('pothole_photos').select('key,uploaded_at').order('key').range(a, b), MAX_EVENTS);
    const status = await allRows((a, b) => supabase.from('pothole_status').select('event_id,status,changed_at').order('event_id').range(a, b), MAX_EVENTS);
    for (const p of photos) out.photos[p.key] = String(Date.parse(p.uploaded_at));
    for (const s of status) out.status[s.event_id] = { status: s.status, at: s.changed_at };
  } catch (e) {
    if (!isMissingTable(e)) throw e;
    out.setup = SETUP;
  }
  return out;
}

const check = ({ data, error, status }) => {
  if (error) throw new Error(isMissingTable(error) || status === 404 ? SETUP : error.message || `the database answered ${status}`);
  return data;
};

export async function setStatus(eventId, status) {
  const at = new Date().toISOString();
  if (!supabase) {
    if (![...demoData().pothole_events, ...local.events].some((e) => String(e.id) === String(eventId))) throw new Error('that pothole does not exist');
    local.status[eventId] = { status, at };
    return saveLocal();
  }
  check(await supabase.from('pothole_status').upsert({ event_id: eventId, status, changed_at: at }));
}

export async function savePhoto(key, jpeg) {
  if (!supabase) return saveLocalPhoto(key, jpeg);
  check(await supabase.from('pothole_photos').upsert({ key, jpeg: jpeg.toString('base64'), uploaded_at: new Date().toISOString() }));
}

export async function readPhoto(key) {
  if (!supabase) return readLocalPhoto(key);
  const row = check(await supabase.from('pothole_photos').select('jpeg').eq('key', key).maybeSingle());
  return row && Buffer.from(row.jpeg, 'base64');
}
