// GET  /api/potholes  -> every pothole detection, for the pothole dashboard
// POST /api/potholes  {"event_id": 12, "status": "fixed"}  -> open, reported, fixed or hidden (needs X-Device-Key)
import { loadPotholes, setStatus, STATUSES } from '../lib/potholes.js';
import { keyIsRight } from '../lib/key.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') {
    try { return res.status(200).json(await loadPotholes()); } catch (e) { return res.status(500).json({ error: e.message }); }
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'use GET or POST' });
  if (!keyIsRight(req, res)) return;
  try {
    const { event_id, status } = req.body || {};
    if (!/^\d{1,15}$/.test(String(event_id))) throw new Error('event_id must be a number');
    if (!STATUSES.includes(status)) throw new Error('status must be one of ' + STATUSES.join(', '));
    await setStatus(event_id, status);
    res.status(200).json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
}
