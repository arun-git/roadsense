// GET /api/config -> settings the browser needs.
// GOOGLE_MAPS_API_KEY is a *browser* key: restrict it to your Vercel domain in Google Cloud Console.
import { mode } from '../lib/store.js';

export default function handler(req, res) {
  res.status(200).json({
    googleMapsKey: process.env.GOOGLE_MAPS_API_KEY || null,
    mode,
    pollSeconds: 5,
  });
}
