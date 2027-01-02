// The pictures of the potholes. key says which one:
//   BUS-A1/57   photo 57 from the camera in box BUS-A1
//   event/12    a photo someone added by hand to detection 12
// GET  /api/photo?key=BUS-A1/57  -> the JPEG
// POST /api/photo?key=BUS-A1/57  -> body = the JPEG itself, Content-Type: application/octet-stream, X-Device-Key
import { readPhoto, savePhoto } from '../lib/potholes.js';
import { keyIsRight } from '../lib/key.js';

const MAX_BYTES = 3 * 1024 * 1024;

export default async function handler(req, res) {
  const key = String(req.query.key || '');
  if (!/^[A-Za-z0-9-]{1,40}\/\d{1,15}$/.test(key)) return res.status(400).json({ error: 'key must look like BUS-A1/57' });
  try {
    if (req.method === 'GET') {
      const jpeg = await readPhoto(key);
      if (!jpeg) return res.status(404).json({ error: 'no such photo' });
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=86400'); // the page adds &v=, so a new photo shows at once
      return res.status(200).end(jpeg);
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'use GET or POST' });
    if (!keyIsRight(req, res)) return;
    const b = req.body;
    if (!Buffer.isBuffer(b) || b.length < 100) throw new Error('send the JPEG itself as the body, with Content-Type: application/octet-stream');
    if (b.length > MAX_BYTES) throw new Error('the photo is bigger than 3 MB');
    if (b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) throw new Error('that is not a JPEG photo');
    await savePhoto(key, b);
    res.status(200).json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
}
