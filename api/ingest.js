// POST /api/ingest  <- the ESP32 on each bus sends its data here.
//
// Headers:  Content-Type: application/json
//           X-Device-Key: <INGEST_KEY>         (same secret on Vercel and in the ESP32 sketch)
// Body:
// {
//   "bus_id": "BUS-A1",
//   "readings": [ { "recorded_at": "2026-12-10T02:05:10Z", "lat": 12.91, "lng": 77.69, "speed_kmh": 18.5, "accel_z_g": 1.02 } ],
//   "potholes": [ { "recorded_at": "2026-12-10T02:05:12Z", "lat": 12.91, "lng": 77.69, "peak_g": 0.95, "speed_kmh": 17 } ]
// }
// recorded_at is optional: if the GPS has no time yet, the server's clock is used.
import { saveFromDevice, mode } from '../lib/store.js';

const MAX_ROWS = 500; // per request

function clean(list, kind) {
  if (!Array.isArray(list)) return [];
  if (list.length > MAX_ROWS) throw new Error(`too many ${kind} (max ${MAX_ROWS} per request)`);
  const now = new Date().toISOString();
  return list.map((r, i) => {
    const lat = Number(r.lat), lng = Number(r.lng);
    // Rough box around Bengaluru: stops typos and GPS "0,0" fixes
    if (!(lat > 12.5 && lat < 13.5 && lng > 77.2 && lng < 78.0)) throw new Error(`${kind}[${i}]: lat/lng outside Bengaluru`);
    const t = r.recorded_at && !isNaN(Date.parse(r.recorded_at)) ? new Date(r.recorded_at).toISOString() : now;
    const row = { recorded_at: t, lat, lng, speed_kmh: Number(r.speed_kmh) || 0 };
    if (kind === 'readings') {
      if (r.accel_z_g !== undefined) row.accel_z_g = Number(r.accel_z_g);
    } else {
      row.peak_g = Number(r.peak_g);
      if (!(row.peak_g > 0 && row.peak_g < 8)) throw new Error(`potholes[${i}]: peak_g must be between 0 and 8`);
    }
    return row;
  });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'use POST' });

  const expected = process.env.INGEST_KEY || (mode === 'demo' ? 'roadsense-demo' : null);
  if (!expected) return res.status(500).json({ error: 'INGEST_KEY is not set on the server' });
  if (req.headers['x-device-key'] !== expected) return res.status(401).json({ error: 'wrong or missing X-Device-Key' });

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    if (!body.bus_id) throw new Error('bus_id is required');
    const saved = await saveFromDevice(String(body.bus_id), clean(body.readings, 'readings'), clean(body.potholes, 'potholes'));
    res.status(200).json({ ok: true, mode, saved });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
}
