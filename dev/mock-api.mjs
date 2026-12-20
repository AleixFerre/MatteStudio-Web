// Fake Workshop API for trying the site locally. Not deployed (only dist/ is published).
//
//   bun dev/mock-api.mjs [--port 8787] [--cold 8] [--proxy-cold 8] [--empty]     (node works too)
//
// Same routes, shapes and status codes as the real API (MatteStudio-API: src/app.ts and src/store.ts; the
// contract is in README.md), with CORS, so the site runs on its own origin (astro dev or preview on :4321)
// and calls this one, as it calls Railway:
//   PUBLIC_API_BASE=http://localhost:8787 bun run dev      (see the dev:mock script in package.json)
//
// --cold N        the API answers 503 for the first N seconds, like the API while its database wakes up.
// --proxy-cold N  the same, but without CORS headers, like Railway's proxy while the API sleeps: the
//                 browser sees a network error (the site must treat it as "still waking up" too).
// --empty         start with no published scenes.
// Admin: user "admin", password "admin". Everything lives in memory and resets on restart.
// Left out: the app's routes (Google sign-in, uploads, /me, reports from the app, /index) and rate limits.

import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';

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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PAGE_SIZE = 24;
const MAX_PAGE_SIZE = 100;
const ADMIN_SESSION_SECONDS = 30 * 60;
const CATALOG = 3;

// ---- Fake data ------------------------------------------------------------------------------------
// published: what GET /scenes answers (PublishedScene in the API's store.ts).
// pending:   one pending version per scene, as GET /admin/queue lists them; `update` when the scene is
//            also published (then it has the same id as the published one).

const TITLES = [
  'Islas al atardecer', 'Neon rain', 'Quiet library', 'Bosque de luciérnagas', 'Aurora over the lake',
  'Underwater office', 'Cozy cabin', 'Café de noche', 'Rooftop garden', 'Snowy observatory',
  'Desert night', 'Lighthouse', 'Space station', 'Jardín japonés', 'Rainy window', 'Retro arcade',
  'Floating market', 'Mountain hut', 'Coral reef', 'Studio loft', 'Autumn park', 'Night train',
  'Greenhouse', 'Ice cave', 'Sunset pier', 'Pixel meadow', 'Paper lanterns',
  '<img src=x onerror=alert(1)> escaping test', 'A very long title that keeps going to test wrapping ok',
];
const AUTHORS = ['Aleix', 'Marta', 'kenji', 'Lucía P.', null, 'night_owl', 'Bea'].map((name) =>
  name === null ? null : { id: publicId(), name });

let published = EMPTY ? [] : TITLES.map((title, i) => {
  const size = 40_000 + i * 6_131;
  return {
    id: randomUUID(),
    title,
    description: i % 3 === 0 ? `Two islands and a waterfall.\nSecond line of the description for "${title}".` : '',
    version: 1 + (i % 3),
    author: AUTHORS[i % AUTHORS.length],
    remixable: i % 4 !== 0,
    remixOf: null,
    catalog: CATALOG,
    minApp: '2.1.0',
    size,
    sha256: sha256(`${title}${size}`),
    publishedAt: new Date(Date.UTC(2026, 11, 19) - i * 86_400_000).toISOString(),
  };
});
if (published.length > 3) published[2].remixOf = published[0].id;

let pending = [
  newPending({ title: 'Sunrise desk', description: 'Morning light over a wooden desk.', author: AUTHORS[0], pieces: 14 }),
  // Accepting it fails, like a scene that uses something the API's catalog doesn't have.
  newPending({ title: 'Needs a newer catalog', author: AUTHORS[1], pieces: 3,
    acceptProblem: { error: 'newer', detail: "scene.json: unknown animation 'sway-2'" } }),
  newPending({ title: 'Untitled', author: null, pieces: 1 }),
];
if (published[1]) {
  const base = published[1];
  pending.push(newPending({
    id: base.id, title: base.title, description: 'A neon street, now with more rain.', author: base.author,
    version: base.version + 1, update: true, publishedVersion: base.version, pieces: 22,
  }));
}
pending.forEach((p, i) => { p.uploadedAt = new Date(Date.now() - (pending.length - i) * 3_600_000).toISOString(); });

let nextReportId = 1;
let reports = published.slice(0, 2).flatMap((scene, i) =>
  (i === 0 ? ['Offensive text in the scene title', 'spam'] : ['']).map((reason, j) => ({
    id: String(nextReportId++), // the API's report ids are numbers sent as text
    sceneId: scene.id,
    reason,
    createdAt: new Date(Date.now() - (i * 2 + j) * 7_200_000).toISOString(),
  })));

const sessions = new Map(); // token -> expiresAt (ms)
let failures = 0;
let lockedUntil = 0;

function newPending({ id = randomUUID(), version = 1, title, description = '', author, pieces, update = false, publishedVersion = null, acceptProblem = null }) {
  return {
    id, version, title, description, remixable: true, remixOf: null, minApp: '2.1.0', size: 52_000 + pieces * 900,
    sha256: sha256(`${id}${version}`), pieces, uploadedAt: new Date().toISOString(), update, publishedVersion, author,
    acceptProblem, // mock only, never sent
  };
}

// ---- HTTP -----------------------------------------------------------------------------------------

/** Errors answer { error: <code>, detail: <text> }, like the API's errorHandler. */
class HttpError extends Error {
  constructor(status, code, detail, headers = {}) {
    super(detail ?? code);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const elapsed = Date.now() - started;
  try {
    if (elapsed < PROXY_COLD_MS) {
      res.writeHead(503, { 'Content-Type': 'text/plain' }); // no CORS headers, like Railway's proxy
      return res.end('Application is waking up');
    }
    // The real API answers CORS only for its CORS_ORIGINS; any origin is fine for a local mock (no cookies).
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.headers.origin) {
      res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Expose-Headers', 'Retry-After, Content-Disposition');
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        res.setHeader('Access-Control-Max-Age', '600');
        res.writeHead(204);
        return res.end();
      }
    }
    if (elapsed < COLD_MS) throw new HttpError(503, 'unavailable', 'waking up, try again', { 'Retry-After': '2' });
    await delay(150 + Math.random() * 250);
    await api(req, res, url);
  } catch (error) {
    if (res.headersSent) return;
    if (error instanceof HttpError) {
      for (const [name, value] of Object.entries(error.headers)) res.setHeader(name, value);
      return json(res, error.status, { error: error.code, detail: error.message });
    }
    console.error(error);
    return json(res, 500, { error: 'internal', detail: 'unexpected error' });
  }
}).listen(PORT, () => {
  console.log(`Fake Workshop API on http://localhost:${PORT}/ (admin: admin / admin)`);
  if (COLD_MS) console.log(`It answers 503 for the first ${COLD_MS / 1000} s`);
  if (PROXY_COLD_MS) console.log(`It answers 503 without CORS for the first ${PROXY_COLD_MS / 1000} s`);
});

async function api(req, res, url) {
  const route = `${req.method} ${url.pathname}`;
  const match = (pattern) => {
    const m = pattern.exec(route);
    return m ? m.slice(1).map(decodeURIComponent) : null;
  };
  let p;

  if (route === 'GET /health') return json(res, 200, { ok: true, db: 'up' });

  // ---- gallery
  if (route === 'GET /scenes') return json(res, 200, listPublished(url.searchParams));
  if ((p = match(/^GET \/scenes\/([^/]+)$/))) return json(res, 200, publishedScene(p[0]));
  if ((p = match(/^GET \/scenes\/([^/]+)\/file$/))) {
    const scene = publishedScene(p[0]);
    return sendFile(res, matte(scene), 'application/octet-stream', `${scene.id}-v${scene.version}.matte`, scene.sha256);
  }
  if ((p = match(/^GET \/scenes\/([^/]+)\/thumbnail$/))) return sendFile(res, thumbnail(publishedScene(p[0])), 'image/png');

  // ---- admin
  if (route === 'POST /admin/login') return login(req, res);
  if (url.pathname.startsWith('/admin/')) {
    requireAdmin(req);
    if (route === 'GET /admin/queue') return json(res, 200, { scenes: pending.map(({ acceptProblem, ...scene }) => scene) });
    if ((p = match(/^GET \/admin\/scenes\/([^/]+)\/file$/))) {
      const scene = pendingScene(p[0]);
      return sendFile(res, matte(scene), 'application/octet-stream', `${scene.id}-v${scene.version}-pending.matte`);
    }
    if ((p = match(/^GET \/admin\/scenes\/([^/]+)\/thumbnail$/))) return sendFile(res, thumbnail(pendingScene(p[0])), 'image/png');
    if ((p = match(/^POST \/admin\/scenes\/([^/]+)\/accept$/))) return accept(res, pendingScene(p[0]));
    if ((p = match(/^POST \/admin\/scenes\/([^/]+)\/reject$/))) {
      const scene = pendingScene(p[0]);
      pending = pending.filter((s) => s !== scene); // a scene that was never published goes with it
      return noContent(res);
    }
    if ((p = match(/^POST \/admin\/scenes\/([^/]+)\/withdraw$/))) {
      // Deletes the scene, published or not, with its pending version and its reports.
      const id = sceneId(p[0]);
      if (!published.some((s) => s.id === id) && !pending.some((s) => s.id === id)) throw new HttpError(404, 'not_found', 'no such scene');
      published = published.filter((s) => s.id !== id);
      pending = pending.filter((s) => s.id !== id);
      reports = reports.filter((r) => r.sceneId !== id);
      return noContent(res);
    }
    if (route === 'GET /admin/reports') return json(res, 200, { reports: listReports() });
    if ((p = match(/^DELETE \/admin\/reports\/([^/]+)$/))) {
      const before = reports.length;
      if (/^\d{1,18}$/.test(p[0])) reports = reports.filter((r) => r.id !== p[0]);
      if (before === reports.length) throw new HttpError(404, 'not_found', 'no such report');
      return noContent(res);
    }
  }
  throw new HttpError(404, 'not_found', 'no such route');
}

function sceneId(raw) {
  const id = String(raw).toLowerCase();
  if (!UUID.test(id)) throw new HttpError(404, 'not_found', 'no such scene');
  return id;
}

function publishedScene(raw) {
  const id = sceneId(raw);
  const scene = published.find((s) => s.id === id);
  if (!scene) throw new HttpError(404, 'not_found', 'no such scene');
  return scene;
}

function pendingScene(raw) {
  const id = sceneId(raw);
  const scene = pending.find((s) => s.id === id);
  if (!scene) throw new HttpError(404, 'not_found', 'no pending version');
  return scene;
}

/** GET /scenes?q=&page=&limit= : { page, limit, total, scenes }, newest first; q searches title and description. */
function listPublished(params) {
  const q = (params.get('q') ?? '').trim().slice(0, 100).toLowerCase();
  const limit = Math.min(Math.max(Number.parseInt(params.get('limit') ?? String(PAGE_SIZE), 10) || PAGE_SIZE, 1), MAX_PAGE_SIZE);
  const page = Math.min(Math.max(Number.parseInt(params.get('page') ?? '1', 10) || 1, 1), 10_000);
  const found = published
    .filter((s) => !q || s.title.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.id.localeCompare(b.id));
  return { page, limit, total: found.length, scenes: found.slice((page - 1) * limit, page * limit) };
}

/** GET /admin/reports: newest first, with the scene's title and how many reports it has. */
function listReports() {
  const counts = new Map();
  for (const r of reports) counts.set(r.sceneId, (counts.get(r.sceneId) ?? 0) + 1);
  return reports
    .map((r) => ({ r, scene: published.find((s) => s.id === r.sceneId) }))
    .filter(({ scene }) => scene)
    .sort((a, b) => b.r.createdAt.localeCompare(a.r.createdAt))
    .map(({ r, scene }) => ({
      id: r.id,
      sceneId: r.sceneId,
      title: scene.title,
      sceneStatus: 'published',
      reason: r.reason,
      sceneReports: counts.get(r.sceneId),
      createdAt: r.createdAt,
    }));
}

/** POST /admin/scenes/{id}/accept: 200 { id, version, sha256, size }; 422 { error, detail } if the checks fail. */
function accept(res, scene) {
  if (scene.acceptProblem) throw new HttpError(422, scene.acceptProblem.error, scene.acceptProblem.detail);
  pending = pending.filter((s) => s !== scene);
  const size = scene.size + 1_200; // the signed file is a little bigger
  const hash = sha256(`${scene.id}${scene.version}signed`);
  const entry = {
    id: scene.id,
    title: scene.title,
    description: scene.description,
    version: scene.version,
    author: scene.author,
    remixable: scene.remixable,
    remixOf: scene.remixOf,
    catalog: CATALOG,
    minApp: scene.minApp,
    size,
    sha256: hash,
    publishedAt: new Date().toISOString(),
  };
  published = [entry, ...published.filter((s) => s.id !== scene.id)];
  return json(res, 200, { id: scene.id, version: scene.version, sha256: hash, size });
}

/** POST /admin/login { user, password }: { token, expiresIn }; 401 wrong; 429 locked (Retry-After) after 5 wrong. */
async function login(req, res) {
  let body;
  try {
    body = await readJson(req);
  } catch {
    throw new HttpError(400, 'bad_request', 'malformed JSON');
  }
  const now = Date.now();
  if (now < lockedUntil) {
    throw new HttpError(429, 'locked', 'too many failed attempts', { 'Retry-After': String(Math.ceil((lockedUntil - now) / 1000)) });
  }
  if (body?.user !== 'admin' || body?.password !== 'admin') {
    if (++failures >= 5) {
      failures = 0;
      lockedUntil = now + 15 * 60_000;
    }
    throw new HttpError(401, 'unauthorized', 'wrong user or password');
  }
  failures = 0;
  const token = randomBytes(32).toString('base64url');
  sessions.set(token, now + ADMIN_SESSION_SECONDS * 1000);
  return json(res, 200, { token, expiresIn: ADMIN_SESSION_SECONDS });
}

function requireAdmin(req) {
  const match = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '');
  if (!match) throw new HttpError(401, 'unauthorized', 'sign in first');
  const expires = sessions.get(match[1]);
  if (!expires) throw new HttpError(401, 'unauthorized', 'invalid token');
  if (expires < Date.now()) throw new HttpError(401, 'unauthorized', 'token expired');
}

// ---- Fake files -----------------------------------------------------------------------------------

/** A 480x270 PNG, like the API's thumbnails: a gradient with a hue from the scene id, and dark hills. */
function thumbnail(scene) {
  let hash = 0;
  for (const ch of scene.id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = hash % 360;
  const width = 480;
  const height = 270;
  const stride = width * 3 + 1;
  const rows = Buffer.alloc(stride * height); // filter byte 0 at the start of each row
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const hill = 200 - 40 * Math.sin(x / 60 + hue) - 20 * Math.sin(x / 23);
      const color = y > hill ? hsl(hue, 0.35, 0.14) : hsl((hue + 40 * (y / height)) % 360, 0.45, 0.22 + 0.18 * (y / height));
      rows.set(color, y * stride + 1 + x * 3);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 bits per channel, RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(rows)), pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function hsl(h, s, l) {
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
  return [f(0), f(8), f(4)];
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}

function matte(scene) {
  return Buffer.from(`PK fake .matte for ${scene.id} v${scene.version}\n`);
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function publicId() {
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  return 'a_' + Array.from(randomBytes(12), (b) => chars[b % 62]).join('');
}

// ---- Answers --------------------------------------------------------------------------------------

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function noContent(res) {
  res.writeHead(204);
  res.end();
}

function sendFile(res, data, type, filename, etag) {
  res.setHeader('Content-Type', type);
  if (filename) res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  if (etag) res.setHeader('ETag', `"${etag}"`);
  res.setHeader('Cache-Control', 'no-cache');
  res.writeHead(200);
  res.end(data);
}

/** The JSON body, like express.json(): without a JSON content type there is no body (undefined). */
async function readJson(req) {
  const text = await new Promise((ok, fail) => {
    let data = '';
    req.on('data', (part) => {
      data += part;
      if (data.length > 16_384) req.destroy();
    });
    req.on('end', () => ok(data));
    req.on('error', fail);
  });
  if (!/application\/json/i.test(req.headers['content-type'] ?? '')) return undefined;
  return text ? JSON.parse(text) : undefined;
}

function delay(ms) {
  return new Promise((ok) => setTimeout(ok, ms));
}
