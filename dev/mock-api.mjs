// Fake Workshop API for trying the site locally. Not deployed (only dist/ is published).
//
//   bun dev/mock-api.mjs [--port 8787] [--cold 8] [--proxy-cold 8] [--empty]     (node works too)
//
// Same routes and answers as the real API (README.md), with CORS like production, so the site runs on
// its own origin (astro dev on :4321, astro preview on :4321) and calls this one, as it calls Railway:
//   PUBLIC_API_BASE=http://localhost:8787 bun run dev      (see the dev:mock script in package.json)
//
// --cold N        the API answers 503 for the first N seconds, like Railway's API while it starts.
// --proxy-cold N  the same, but without CORS headers, like Railway's proxy while the API sleeps: the
//                 browser sees a network error (the site must treat it as "still waking up" too).
// --empty         start with no published scenes.
// Admin: user "admin", password "admin". Everything lives in memory and resets on restart.

import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const PORT = Number(option('port', 8787));
const COLD_MS = Number(option('cold', 0)) * 1000;
const PROXY_COLD_MS = Number(option('proxy-cold', 0)) * 1000;
const EMPTY = args.includes('--empty');
const started = Date.now();

// The real API allows only the site's origin; any origin is fine for a local mock (no cookies are used).
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Expose-Headers': 'Retry-After',
  'Access-Control-Max-Age': '600',
};

// ---- Fake data ------------------------------------------------------------------------------------

const TITLES = [
  'Islas al atardecer', 'Neon rain', 'Quiet library', 'Bosque de luciérnagas', 'Aurora over the lake',
  'Underwater office', 'Cozy cabin', 'Café de noche', 'Rooftop garden', 'Snowy observatory',
  'Desert night', 'Lighthouse', 'Space station', 'Jardín japonés', 'Rainy window', 'Retro arcade',
  'Floating market', 'Mountain hut', 'Coral reef', 'Studio loft', 'Autumn park', 'Night train',
  'Greenhouse', 'Ice cave', 'Sunset pier', 'Pixel meadow', 'Paper lanterns',
  '<img src=x onerror=alert(1)> escaping test', 'A very long title that keeps going to test wrapping ok',
];
const AUTHORS = ['Aleix', 'Marta', 'kenji', 'Lucía P.', null, 'night_owl', 'Bea'];

let published = EMPTY ? [] : TITLES.map((title, i) => ({
  id: randomUUID(),
  title,
  description: i % 3 === 0 ? `Two islands and a waterfall.\nSecond line of the description for "${title}".` : '',
  authorName: AUTHORS[i % AUTHORS.length],
  version: 1 + (i % 3),
  remixable: i % 4 !== 0,
  remixOf: null,
  catalog: 3,
  minApp: '2.1.0',
  size: 40_000 + i * 6_131,
  publishedAt: new Date(Date.UTC(2026, 11, 19) - i * 86_400_000).toISOString(),
}));
if (published.length > 3) published[2].remixOf = published[0].id;

let pending = [
  { title: 'Sunrise desk', ok: true, messages: [] },
  { title: 'Broken scene', ok: false, messages: ['scene.json: unknown piece "islas/isla-gigante" in catalog 3', 'thumbnail.png: 1920x1080, maximum 480x270'] },
  { title: 'Isla v2', ok: true, messages: ['Update of a published scene'], version: 2 },
].map((p, i) => ({
  id: randomUUID(),
  title: p.title,
  description: i === 0 ? 'Morning light over a wooden desk.' : '',
  authorName: AUTHORS[i],
  version: p.version ?? 1,
  remixable: true,
  remixOf: null,
  catalog: 3,
  minApp: '2.1.0',
  size: 52_000 + i * 9_000,
  uploadedAt: new Date(Date.now() - i * 3_600_000).toISOString(),
  validation: { ok: p.ok, messages: p.messages },
}));

let reports = published.slice(0, 2).map((scene, i) => ({
  id: randomUUID(),
  sceneId: scene.id,
  sceneTitle: scene.title,
  reason: i === 0 ? 'Offensive text in the scene title' : '',
  createdAt: new Date(Date.now() - i * 7_200_000).toISOString(),
}));

const sessions = new Map(); // token -> expiresAt
let failures = 0;
let lockedUntil = 0;

// ---- HTTP -----------------------------------------------------------------------------------------

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const elapsed = Date.now() - started;
  try {
    if (elapsed < PROXY_COLD_MS) {
      res.writeHead(503, { 'Content-Type': 'text/plain' }); // no CORS headers, like Railway's proxy
      return res.end('Application is waking up');
    }
    for (const [name, value] of Object.entries(CORS)) res.setHeader(name, value);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }
    if (elapsed < COLD_MS) return send(res, 503, 'waking up', 'text/plain');
    await delay(150 + Math.random() * 250);
    return await api(req, res, url);
  } catch (error) {
    console.error(error);
    return json(res, 500, { error: 'internal' });
  }
}).listen(PORT, () => {
  console.log(`Fake Workshop API on http://localhost:${PORT}/ (admin: admin / admin)`);
  if (COLD_MS) console.log(`It answers 503 for the first ${COLD_MS / 1000} s`);
  if (PROXY_COLD_MS) console.log(`It answers 503 without CORS for the first ${PROXY_COLD_MS / 1000} s`);
});

async function api(req, res, url) {
  const method = req.method;
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);

  // Public
  if (method === 'GET' && parts[0] === 'scenes') {
    if (parts.length === 1) return json(res, 200, page(published, url.searchParams));
    const scene = published.find((s) => s.id === parts[1]);
    if (!scene) return json(res, 404, { error: 'not_found' });
    if (parts.length === 2) return json(res, 200, scene);
    if (parts[2] === 'thumbnail') return send(res, 200, thumbnail(scene), 'image/svg+xml');
    if (parts[2] === 'file') return matte(res, scene);
  }

  // Admin
  if (parts[0] === 'admin') {
    if (method === 'POST' && parts[1] === 'login') return login(req, res);
    const token = (req.headers.authorization || '').replace(/^Bearer /, '');
    if (!sessions.has(token) || sessions.get(token) < Date.now()) return json(res, 401, { error: 'unauthorized' });

    if (method === 'GET' && parts[1] === 'scenes' && parts.length === 2) return json(res, 200, { items: pending });
    if (method === 'GET' && parts[1] === 'reports') return json(res, 200, { items: reports });
    if (parts[1] === 'reports' && method === 'DELETE') {
      const before = reports.length;
      reports = reports.filter((r) => r.id !== parts[2]);
      return before === reports.length ? json(res, 404, { error: 'not_found' }) : send(res, 204, '', 'text/plain');
    }
    if (parts[1] === 'scenes' && parts[2]) {
      const id = parts[2];
      const queued = pending.find((s) => s.id === id);
      const live = published.find((s) => s.id === id);
      if (method === 'GET' && parts[3] === 'thumbnail' && queued) return send(res, 200, thumbnail(queued), 'image/svg+xml');
      if (method === 'GET' && parts[3] === 'file' && queued) return matte(res, queued);
      if (method === 'POST' && parts[3] === 'accept' && queued) {
        pending = pending.filter((s) => s !== queued);
        const { validation, uploadedAt, ...scene } = queued;
        published.unshift({ ...scene, publishedAt: new Date().toISOString() });
        return send(res, 204, '', 'text/plain');
      }
      if (method === 'POST' && parts[3] === 'reject' && queued) {
        pending = pending.filter((s) => s !== queued);
        return send(res, 204, '', 'text/plain');
      }
      if (method === 'POST' && parts[3] === 'withdraw' && live) {
        published = published.filter((s) => s !== live);
        reports = reports.filter((r) => r.sceneId !== id);
        return send(res, 204, '', 'text/plain');
      }
      return json(res, 404, { error: 'not_found' });
    }
  }
  return json(res, 404, { error: 'not_found' });
}

async function login(req, res) {
  if (Date.now() < lockedUntil) {
    res.setHeader('Retry-After', String(Math.ceil((lockedUntil - Date.now()) / 1000)));
    return json(res, 429, { error: 'locked' });
  }
  let body = {};
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return json(res, 400, { error: 'bad_request' });
  }
  if (body.user !== 'admin' || body.password !== 'admin') {
    failures += 1;
    if (failures >= 5) {
      failures = 0;
      lockedUntil = Date.now() + 15 * 60_000;
    }
    return json(res, 401, { error: 'wrong_login' });
  }
  failures = 0;
  const token = randomUUID();
  sessions.set(token, Date.now() + 30 * 60_000);
  return json(res, 200, { token, expiresIn: 1800 });
}

function page(all, params) {
  const q = (params.get('q') || '').toLowerCase();
  const pageSize = Math.min(48, Math.max(1, Number(params.get('pageSize')) || 24));
  const pageNo = Math.max(1, Number(params.get('page')) || 1);
  const found = q ? all.filter((s) => `${s.title} ${s.authorName || ''}`.toLowerCase().includes(q)) : all;
  return { items: found.slice((pageNo - 1) * pageSize, pageNo * pageSize), page: pageNo, pageSize, total: found.length };
}

function thumbnail(scene) {
  let hash = 0;
  for (const ch of scene.id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = hash % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270" viewBox="0 0 480 270">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue},45%,22%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360},50%,40%)"/></linearGradient></defs>
<rect width="480" height="270" fill="url(#g)"/><path d="M0 200l80-60 60 40 90-80 100 90 60-40 90 70v80H0z" fill="hsl(${hue},35%,14%)"/>
<circle cx="240" cy="170" r="30" fill="#c6fbe4"/><path d="M180 270c0-50 27-70 60-70s60 20 60 70z" fill="#c6fbe4"/></svg>`;
}

function matte(res, scene) {
  res.setHeader('Content-Disposition', `attachment; filename="${scene.id}.matte"`);
  return send(res, 200, Buffer.from(`PK fake .matte for ${scene.id}\n`), 'application/octet-stream');
}

function json(res, status, body) {
  return send(res, status, JSON.stringify(body), 'application/json; charset=utf-8');
}

function send(res, status, body, type) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(status === 204 ? undefined : body);
}

function readBody(req) {
  return new Promise((ok, fail) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; if (data.length > 10_000) req.destroy(); });
    req.on('end', () => ok(data));
    req.on('error', fail);
  });
}

function delay(ms) {
  return new Promise((ok) => setTimeout(ok, ms));
}
