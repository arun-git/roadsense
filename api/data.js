// GET /api/data -> everything the dashboard draws (schools, routes, potholes, congestion, live buses)
import { loadDashboardData } from '../lib/store.js';

export default async function handler(req, res) {
  try {
    const data = await loadDashboardData();
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
