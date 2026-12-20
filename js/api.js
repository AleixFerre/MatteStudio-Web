// Every call the site makes to the Workshop API goes through this module.
//
// Railway puts the API to sleep when nobody uses it. The first request wakes it and, while it starts,
// the API answers 503 (or Railway's proxy 502 / 504). That is not an error for the visitor: request()
// tries again quietly, waiting longer each time (0.5 s, 1 s, 2 s, 4 s and then 5 s between tries, or
// what Retry-After says) for at most WAKE_MS. Same behaviour as Assets/Shared/Scripts/MatteStudioApi.cs.
//
// One difference with the app: Railway's proxy answers without CORS headers while the API is asleep, so
// the browser reports a network error instead of a 502/503. While the browser says it is online, a
// network error or a timeout also counts as "still waking up".

import { API_BASE } from './config.js';

const WAKE_MS = 45_000;
const REQUEST_TIMEOUT_MS = 20_000;
const FIRST_WAIT_MS = 500;
const MAX_WAIT_MS = 5_000;
const WAKING = new Set([502, 503, 504]);

export const PAGE_SIZE = 24;

/** A failed call. `status` is the HTTP status, or 0 when there was no answer (offline, or asleep for too long). */
export class ApiError extends Error {
  constructor(status, code, message) {
    super(message || code || `HTTP ${status}`);
    this.status = status;
    this.code = code || null; // the API's `error` field, e.g. "locked"
    this.retryAfter = null; // seconds, when the API sent Retry-After (e.g. login locked)
  }
}

/**
 * Calls the API. Options:
 *   method, json (body sent as JSON), token (admin session, sent as Bearer),
 *   as: 'json' (default) | 'blob' | 'none',
 *   onWaking(): called once if the API is asleep and we are waiting for it,
 *   signal: AbortSignal to give up early (e.g. the visitor went to another page).
 */
async function request(path, { method = 'GET', json, token, as = 'json', onWaking, signal } = {}) {
  const deadline = Date.now() + WAKE_MS;
  let wait = FIRST_WAIT_MS;
  let toldWaking = false;

  const headers = { Accept: as === 'json' ? 'application/json' : '*/*' };
  if (json !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  for (;;) {
    let response = null;
    try {
      response = await fetchWithTimeout(API_BASE + path, {
        method,
        headers,
        body: json === undefined ? undefined : JSON.stringify(json),
        mode: 'cors',
        credentials: 'omit', // no cookies: the admin session travels only in the Authorization header
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      }, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (navigator.onLine === false) throw new ApiError(0, 'offline');
      // Network error or timeout: most likely Railway waking up (see above).
    }

    if (response && !WAKING.has(response.status)) return read(response, as);

    const retryAfter = response ? seconds(response.headers.get('Retry-After')) : null;
    const delay = Math.min(retryAfter != null ? retryAfter * 1000 : wait, MAX_WAIT_MS);
    if (Date.now() + delay > deadline) throw new ApiError(response ? response.status : 0, 'asleep');
    if (!toldWaking) {
      toldWaking = true;
      onWaking?.();
    }
    await sleep(delay, signal);
    wait = Math.min(wait * 2, MAX_WAIT_MS);
  }
}

async function read(response, as) {
  if (!response.ok) {
    let code = null;
    let message = null;
    try {
      const body = await response.json();
      if (body && typeof body.error === 'string') code = body.error;
      if (body && typeof body.message === 'string') message = body.message;
    } catch {
      // Not JSON: keep the status only.
    }
    const error = new ApiError(response.status, code, message);
    error.retryAfter = seconds(response.headers.get('Retry-After'));
    throw error;
  }
  if (as === 'blob') return response.blob();
  if (as === 'none' || response.status === 204) return null;
  return response.json();
}

function fetchWithTimeout(url, init, outer) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const forward = () => controller.abort();
  outer?.addEventListener('abort', forward, { once: true });
  return fetch(url, { ...init, signal: controller.signal }).finally(() => {
    clearTimeout(timer);
    outer?.removeEventListener('abort', forward);
  });
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });
}

// Retry-After in seconds ("3"); the date form isn't used here.
function seconds(header) {
  if (header == null || header.trim() === '') return null;
  const value = Number(header);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

const enc = encodeURIComponent;

// ---- Public gallery -------------------------------------------------------------------------------

/** Published scenes, newest first: { items: Scene[], page, pageSize, total }. */
export function listScenes({ q = '', page = 1, pageSize = PAGE_SIZE } = {}, options) {
  const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (q) query.set('q', q);
  return request(`/scenes?${query}`, options);
}

/** One published scene (same shape as a gallery item). */
export function getScene(id, options) {
  return request(`/scenes/${enc(id)}`, options);
}

/** URL of a published scene's thumbnail (PNG, 480x270). The version makes a new version skip the cache. */
export function thumbnailUrl(scene) {
  return `${API_BASE}/scenes/${enc(scene.id)}/thumbnail?v=${enc(String(scene.version ?? ''))}`;
}

/** The signed .matte of a published scene, as a Blob. */
export function downloadScene(id, options) {
  return request(`/scenes/${enc(id)}/file`, { ...options, as: 'blob' });
}

// ---- Admin (the session token lives only in admin.js's memory) ------------------------------------

/** { token, expiresIn (seconds) }. 401 = wrong user or password, 429 = locked (Retry-After). */
export function adminLogin(user, password, options) {
  return request('/admin/login', { ...options, method: 'POST', json: { user, password } });
}

/** Scenes waiting for review: { items: PendingScene[] }. */
export function adminPending(token, options) {
  return request('/admin/scenes?status=pending', { ...options, token });
}

/** Reports on published scenes: { items: Report[] }. */
export function adminReports(token, options) {
  return request('/admin/reports', { ...options, token });
}

/** A pending scene's .matte (unsigned), as a Blob, to try it with "Open file" in the app. */
export function adminDownload(token, id, options) {
  return request(`/admin/scenes/${enc(id)}/file`, { ...options, token, as: 'blob' });
}

/** A pending scene's thumbnail, as a Blob (an <img> can't send the session header). */
export function adminThumbnail(token, id, options) {
  return request(`/admin/scenes/${enc(id)}/thumbnail`, { ...options, token, as: 'blob' });
}

/** Publish a pending scene (the API validates it again, re-encodes the thumbnail and signs it). */
export function adminAccept(token, id, options) {
  return request(`/admin/scenes/${enc(id)}/accept`, { ...options, token, method: 'POST', as: 'none' });
}

/** Reject a pending scene: the API deletes it entirely. */
export function adminReject(token, id, options) {
  return request(`/admin/scenes/${enc(id)}/reject`, { ...options, token, method: 'POST', as: 'none' });
}

/** Withdraw a published scene: it leaves the gallery and the apps that had it installed delete it. */
export function adminWithdraw(token, id, options) {
  return request(`/admin/scenes/${enc(id)}/withdraw`, { ...options, token, method: 'POST', as: 'none' });
}

/** Dismiss a report without withdrawing the scene. */
export function adminDismissReport(token, reportId, options) {
  return request(`/admin/reports/${enc(reportId)}`, { ...options, token, method: 'DELETE', as: 'none' });
}
