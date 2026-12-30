// POST /api/ingest  <- the ESP32 on each bus sends its data here.
//
// Headers:  Content-Type: application/json
//           X-Device-Key: <INGEST_KEY>         (same secret on Vercel and in the ESP32 sketch)
// Body:
// {
//   "bus_id": "BUS-A1",
//   "readings": [ { "recorded_at": "2026-12-10T02:05:10Z", "lat": 12.91, "lng": 77.69, "speed_kmh": 18.5, "accel_z_g": 1.02 } ],
//   "potholes": [ { "recorded_at": "2026-12-10T02:05:12Z", "lat": 12.91, "lng": 77.69, "peak_g": 0.95, "speed_kmh": 17,
//                   "kind": "pothole", "sure": true, "depth_mm": 80, "photo": 57 } ]
// }
// kind, sure, depth_mm and photo are optional. photo 57 means 57.jpg on the camera's memory card.
// Rows that make no sense are left out and counted in "skipped". Sending the same row twice is harmless.
// recorded_at is optional: if the GPS has no time yet, the server's clock is used.
import { saveFromDevice, mode } from '../lib/store.js';

const MAX_ROWS = 500; // per request

const BENGALURU = (lat, lng) => lat > 12.5 && lat < 13.5 && lng > 77.2 && lng < 78.0; // stops GPS "0,0" fixes
const between = (x, min, max) => Number.isFinite(x) && x >= min && x <= max;

/** Keeps the good rows. One bad row must not block the rest, or the bus would resend the same batch forever. */
function clean(list, kind) {
  if (!Array.isArray(list)) return [];
  if (list.length > MAX_ROWS) throw new Error(`too many ${kind} (max ${MAX_ROWS} per request)`);
  const now = Date.now(), good = [];
  for (const r of list) {
    if (!r || typeof r !== 'object') continue;
    const lat = Number(r.lat), lng = Number(r.lng);
    if (!BENGALURU(lat, lng)) continue;
    const sent = Date.parse(r.recorded_at);
    if (sent > now + 86400000) continue; // a clock that is a day ahead is broken
    const row = { recorded_at: new Date(sent || now).toISOString(), lat, lng, speed_kmh: Number(r.speed_kmh) || 0 };
    if (kind === 'readings') {
      if (between(r.accel_z_g, -16, 16)) row.accel_z_g = r.accel_z_g;
    } else {
      row.peak_g = Number(r.peak_g ?? NaN);
      if (!between(row.peak_g, 0, 16)) continue;
      row.kind = r.kind === 'breaker' ? 'breaker' : 'pothole';
      row.sure = r.sure === true;
      if (between(r.depth_mm, 0, 1000)) row.depth_mm = Math.round(r.depth_mm);
      if (between(r.photo, 1, 2 ** 31 - 1)) row.photo = Math.round(r.photo);
    }
    good.push(row);
  }
  return good;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'use POST' });

  const expected = process.env.INGEST_KEY || (mode === 'demo' ? 'roadsense-demo' : null);
  if (!expected) return res.status(500).json({ error: 'INGEST_KEY is not set on the server' });
  if (req.headers['x-device-key'] !== expected) return res.status(401).json({ error: 'wrong or missing X-Device-Key' });

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    if (!body.bus_id) throw new Error('bus_id is required');
    const readings = clean(body.readings, 'readings'), potholes = clean(body.potholes, 'potholes');
    const skipped = (body.readings?.length || 0) + (body.potholes?.length || 0) - readings.length - potholes.length;
    const saved = await saveFromDevice(String(body.bus_id), readings, potholes);
    res.status(200).json({ ok: true, mode, saved, skipped });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
}
