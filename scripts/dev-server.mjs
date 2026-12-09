// dev-server.mjs: run the whole app on your laptop, no Vercel account needed.
//   npm install
//   npm run dev            -> open http://localhost:3000
// It serves public/ and runs the files in api/ the same way Vercel does.
// Put secrets in a file called .env.local (see .env.example); it is read automatically.

import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
if (existsSync(join(root, '.env.local'))) {
  for (const line of readFileSync(join(root, '.env.local'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const port = Number(process.env.PORT) || 3000;

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  // Vercel-style helpers
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (obj) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); };

  if (url.pathname.startsWith('/api/')) {
    const file = join(root, 'api', url.pathname.slice(5).replace(/[^a-z0-9-]/gi, '') + '.js');
    if (!existsSync(file)) return res.status(404).json({ error: 'no such API' });
    let body = '';
    for await (const chunk of req) body += chunk;
    try { req.body = body ? JSON.parse(body) : {}; } catch { req.body = body; }
    req.query = Object.fromEntries(url.searchParams);
    const { default: handler } = await import(pathToFileURL(file).href);
    try { await handler(req, res); } catch (e) { res.status(500).json({ error: e.message }); }
    console.log(req.method, url.pathname, res.statusCode);
    return;
  }

  let file = normalize(join(root, 'public', url.pathname));
  if (!file.startsWith(join(root, 'public'))) return res.status(403).end();
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) return res.status(404).end('not found');
  res.setHeader('Content-Type', types[extname(file)] || 'application/octet-stream');
  res.end(readFileSync(file));
}).listen(port, () => console.log(`RoadSense running at http://localhost:${port}`));
