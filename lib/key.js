// key.js: only people and boxes that know the team key (INGEST_KEY) may change data.
import { mode } from './store.js';

/** True when the key is right. Otherwise it has already answered the request. */
export function keyIsRight(req, res) {
  const expected = process.env.INGEST_KEY || (mode === 'demo' ? 'roadsense-demo' : null);
  if (!expected) { res.status(500).json({ error: 'INGEST_KEY is not set on the server' }); return false; }
  if (req.headers['x-device-key'] !== expected) { res.status(401).json({ error: 'wrong or missing X-Device-Key' }); return false; }
  return true;
}
