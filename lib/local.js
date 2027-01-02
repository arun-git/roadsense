// local.js: where things are kept when there is no Supabase.
// On a laptop: in the folder local-data/ (so a restart loses nothing). On Vercel: only in memory.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.VERCEL ? null : process.env.LOCAL_DATA_DIR || join(process.cwd(), 'local-data');
const file = dir && join(dir, 'events.json');
const photoDir = dir && join(dir, 'photos');
const photoFile = (key) => join(photoDir, key.replace('/', '__') + '.jpg');

export const local = { events: [], status: {}, photos: {}, latest: new Map(), saving: Boolean(dir) };
const pictures = new Map(); // only used when there is no folder

if (dir) {
  try {
    mkdirSync(photoDir, { recursive: true });
    if (existsSync(file)) {
      const old = JSON.parse(readFileSync(file, 'utf8'));
      if (!Array.isArray(old.events)) throw new Error('no events list');
      Object.assign(local, { events: old.events, status: old.status || {} });
    }
  } catch (e) {
    console.warn(`Could not read ${file} (${e.message}). Starting empty; the old file is kept as events.broken-*.json`);
    try { renameSync(file, join(dir, `events.broken-${Date.now()}.json`)); } catch { /* nothing to keep */ }
  }
  try {
    for (const f of readdirSync(photoDir)) {
      const m = f.match(/^(.+)__(\d+)\.jpg$/);
      if (m) local.photos[`${m[1]}/${m[2]}`] = '1';
    }
  } catch { local.saving = false; }
}

// Write a new file first and then swap it in, so a power cut cannot leave half a file.
function replaceFile(path, data) {
  mkdirSync(photoDir, { recursive: true }); // someone may have deleted the folder while we run
  writeFileSync(path + '.new', data);
  renameSync(path + '.new', path);
}
export function saveLocal() {
  if (!local.saving) return;
  replaceFile(file, JSON.stringify({ events: local.events, status: local.status }));
}
export function saveLocalPhoto(key, jpeg) {
  if (local.saving) replaceFile(photoFile(key), jpeg);
  else pictures.set(key, jpeg);
  local.photos[key] = String(Date.now());
}
export function readLocalPhoto(key) {
  if (!local.photos[key]) return null;
  return local.saving ? readFileSync(photoFile(key)) : pictures.get(key);
}
