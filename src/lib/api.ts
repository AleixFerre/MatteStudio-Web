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

import { PUBLIC_API_BASE } from 'astro:env/client';

/** The API's address without a trailing slash. Set in astro.config.ts (PUBLIC_API_BASE). */
export const API_BASE = PUBLIC_API_BASE.replace(/\/+$/, '');

const WAKE_MS = 45_000;
const REQUEST_TIMEOUT_MS = 20_000;
const FIRST_WAIT_MS = 500;
const MAX_WAIT_MS = 5_000;
const WAKING = new Set([502, 503, 504]);

export const PAGE_SIZE = 24;

// ---- What the API answers (see README.md) ---------------------------------------------------------
// Everything is typed as possibly missing: the pages check each field before using it.

/** A published scene (GET /scenes, GET /scenes/{id}). */
export interface Scene {
  id: string;
  title?: unknown;
  description?: unknown;
  version?: unknown;
  author?: unknown; // { id, name }, or null if the author deleted their account
  remixable?: unknown;
  remixOf?: unknown; // id or null
  catalog?: unknown;
  minApp?: unknown;
  size?: unknown; // bytes
  sha256?: unknown;
  publishedAt?: unknown; // ISO 8601
}

/** A version waiting for review (GET /admin/queue). Its id is the scene's id. */
export interface PendingScene {
  id: string;
  version?: unknown;
  title?: unknown;
  description?: unknown;
  remixable?: unknown;
  remixOf?: unknown;
  minApp?: unknown;
  size?: unknown;
  sha256?: unknown;
  pieces?: unknown;
  uploadedAt?: unknown; // ISO 8601
  update?: unknown; // true if the scene is already published (this is a new version of it)
  publishedVersion?: unknown; // the published version it would replace, or null
  author?: unknown; // { id, name } or null
}

/** A report on a published scene (GET /admin/reports). */
export interface Report {
  id: string;
  sceneId: string;
  title?: unknown; // the scene's title
  sceneStatus?: unknown;
  reason?: unknown;
  sceneReports?: unknown; // how many reports that scene has
  createdAt?: unknown;
}

export interface SceneList {
  scenes?: unknown;
  page?: unknown;
  limit?: unknown;
  total?: unknown;
}

export interface QueueAnswer {
  scenes?: unknown;
}

export interface ReportsAnswer {
  reports?: unknown;
}

export interface LoginAnswer {
  token?: unknown;
  expiresIn?: unknown; // seconds
}

/** A failed call. `status` is the HTTP status, or 0 when there was no answer (offline, or asleep for too long). */
export class ApiError extends Error {
  readonly status: number;
  /** The API's `error` field (e.g. "locked"), or this module's own: "asleep", "offline". The message is its `detail`. */
  readonly code: string | null;
  /** Seconds, when the API sent Retry-After (e.g. login locked). */
  retryAfter: number | null = null;

  constructor(status: number, code?: string | null, message?: string | null) {
    super(message || code || `HTTP ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = code || null;
  }
}

export interface CallOptions {
  /** Called once if the API is asleep and we are waiting for it. */
  onWaking?: () => void;
  /** To give up early (e.g. the visitor went to another page). */
  signal?: AbortSignal;
}

interface RequestOptions extends CallOptions {
  method?: 'GET' | 'POST' | 'DELETE';
  json?: unknown;
  token?: string;
}

type Body = 'json' | 'blob' | 'none';

async function request(path: string, as: 'json', options?: RequestOptions): Promise<unknown>;
async function request(path: string, as: 'blob', options?: RequestOptions): Promise<Blob>;
async function request(path: string, as: 'none', options?: RequestOptions): Promise<null>;
async function request(path: string, as: Body, { method = 'GET', json, token, onWaking, signal }: RequestOptions = {}): Promise<unknown> {
  const deadline = Date.now() + WAKE_MS;
  let wait = FIRST_WAIT_MS;
  let toldWaking = false;

  const headers: Record<string, string> = { Accept: as === 'json' ? 'application/json' : '*/*' };
  if (json !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  for (;;) {
    let response: Response | null = null;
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

async function read(response: Response, as: Body): Promise<unknown> {
  if (!response.ok) {
    let code: string | null = null;
    let message: string | null = null;
    try {
      const body: unknown = await response.json();
      if (body && typeof body === 'object') {
        if ('error' in body && typeof body.error === 'string') code = body.error;
        if ('detail' in body && typeof body.detail === 'string') message = body.detail;
      }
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

async function fetchWithTimeout(url: string, init: RequestInit, outer?: AbortSignal): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const forward = () => controller.abort();
  outer?.addEventListener('abort', forward, { once: true });
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', forward);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });
}

// Retry-After in seconds ("3"); the date form isn't used here.
function seconds(header: string | null): number | null {
  if (header == null || header.trim() === '') return null;
  const value = Number(header);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

const enc = encodeURIComponent;

// ---- Public gallery -------------------------------------------------------------------------------

/** Published scenes, newest first. */
export function listScenes({ q = '', page = 1, limit = PAGE_SIZE } = {}, options?: CallOptions): Promise<SceneList | null> {
  const query = new URLSearchParams({ page: String(page), limit: String(limit) });
  if (q) query.set('q', q);
  return request(`/scenes?${query}`, 'json', options) as Promise<SceneList | null>;
}

/** One published scene (same shape as a gallery item). */
export function getScene(id: string, options?: CallOptions): Promise<Scene | null> {
  return request(`/scenes/${enc(id)}`, 'json', options) as Promise<Scene | null>;
}

/** URL of a published scene's thumbnail (PNG, 480x270). The version makes a new version skip the cache. */
export function thumbnailUrl(scene: Scene): string {
  return `${API_BASE}/scenes/${enc(scene.id)}/thumbnail?v=${enc(String(scene.version ?? ''))}`;
}

/** The signed .matte of a published scene. */
export function downloadScene(id: string, options?: CallOptions): Promise<Blob> {
  return request(`/scenes/${enc(id)}/file`, 'blob', options);
}

// ---- Admin (the session token lives only in the admin script's memory) ----------------------------

/** 401 = wrong user or password, 429 = locked (Retry-After). */
export function adminLogin(user: string, password: string, options?: CallOptions): Promise<LoginAnswer | null> {
  return request('/admin/login', 'json', { ...options, method: 'POST', json: { user, password } }) as Promise<LoginAnswer | null>;
}

/** Versions waiting for review, oldest first. */
export function adminQueue(token: string, options?: CallOptions): Promise<QueueAnswer | null> {
  return request('/admin/queue', 'json', { ...options, token }) as Promise<QueueAnswer | null>;
}

/** Reports on published scenes, newest first. */
export function adminReports(token: string, options?: CallOptions): Promise<ReportsAnswer | null> {
  return request('/admin/reports', 'json', { ...options, token }) as Promise<ReportsAnswer | null>;
}

/** A pending scene's .matte (unsigned), to try it with "Open file" in the app. */
export function adminDownload(token: string, id: string, options?: CallOptions): Promise<Blob> {
  return request(`/admin/scenes/${enc(id)}/file`, 'blob', { ...options, token });
}

export interface PreviewAnswer {
  path?: unknown;
  expiresIn?: unknown;
}

/**
 * A 5-minute link to a pending scene's file that works without the session ({ path: "/preview/..." }), for
 * "Open in Matte Studio": the app downloads it from this API and opens it.
 */
export function adminPreview(token: string, id: string, options?: CallOptions): Promise<PreviewAnswer | null> {
  return request(`/admin/scenes/${enc(id)}/preview`, 'json', { ...options, token, method: 'POST' }) as Promise<PreviewAnswer | null>;
}

/** A pending scene's thumbnail (an <img> can't send the session header). */
export function adminThumbnail(token: string, id: string, options?: CallOptions): Promise<Blob> {
  return request(`/admin/scenes/${enc(id)}/thumbnail`, 'blob', { ...options, token });
}

/**
 * Publish a pending scene (the API validates it again, re-encodes the thumbnail and signs it). It answers
 * { id, version, sha256, size }, which the page doesn't need.
 */
export function adminAccept(token: string, id: string, options?: CallOptions): Promise<null> {
  return request(`/admin/scenes/${enc(id)}/accept`, 'none', { ...options, token, method: 'POST' });
}

/** Reject a pending version: it is deleted, and so is the scene if it was never published. */
export function adminReject(token: string, id: string, options?: CallOptions): Promise<null> {
  return request(`/admin/scenes/${enc(id)}/reject`, 'none', { ...options, token, method: 'POST' });
}

/**
 * Withdraw a scene: it is deleted with its pending version and reports, leaves the gallery, and the apps
 * that had it installed delete it.
 */
export function adminWithdraw(token: string, id: string, options?: CallOptions): Promise<null> {
  return request(`/admin/scenes/${enc(id)}/withdraw`, 'none', { ...options, token, method: 'POST' });
}

/** Dismiss a report without withdrawing the scene. */
export function adminDismissReport(token: string, reportId: string, options?: CallOptions): Promise<null> {
  return request(`/admin/reports/${enc(reportId)}`, 'none', { ...options, token, method: 'DELETE' });
}
