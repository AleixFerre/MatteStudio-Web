// Admin panel: sign in, queue of pending scenes (download, accept, reject), reports, published scenes
// (withdraw). The session token is kept only in a variable of this module: never in cookies or storage,
// so reloading or closing the tab signs out.

import {
  API_BASE, ApiError, PAGE_SIZE,
  adminAccept, adminDismissReport, adminDownload, adminLogin, adminPreview, adminQueue, adminReject, adminReports,
  adminThumbnail, adminWithdraw, listScenes, thumbnailUrl,
  type PendingScene, type Report, type Scene,
} from '../lib/api';
import { byId, fromTemplate, h, loading, part, saveBlob, setBusy } from '../lib/dom';
import { formats, pageLocale, translator, type TextKey } from '../lib/i18n';
import { asItems, byline, finiteNumber, matteFileName, pageCount, sceneHref, text, title } from '../lib/scenes';

const locale = pageLocale();
const t = translator(locale);
const format = formats(locale);
const SESSION_FALLBACK_SECONDS = 30 * 60;

let session: { token: string; expiresAt: number } | null = null;
let expiryTimer = 0;
let blobUrls: string[] = []; // pending thumbnails, freed on every redraw and on sign-out
let publishedState = { q: '', page: 1 };

const loginForm = byId<HTMLFormElement>('login-form');
const loginStatus = byId('login-status');
// Both fields in one go: GitGuardian reads "password… = '…'" on one line as a hard-coded password.
const [userInput, passwordInput] = ['login-user', 'login-password'].map((id) => byId<HTMLInputElement>(id)) as [
  HTMLInputElement,
  HTMLInputElement,
];
const notice = byId('notice');
const languageNav = document.getElementById('lang-nav');

loginForm.addEventListener('submit', signIn);
byId('logout').addEventListener('click', () => signOut(null));
byId('pending-refresh').addEventListener('click', () => void loadPending());
byId('reports-refresh').addEventListener('click', () => void loadReports());
byId('published-refresh').addEventListener('click', () => void loadPublished());
byId('published-search').addEventListener('submit', (event) => {
  event.preventDefault();
  publishedState = { q: byId<HTMLInputElement>('published-input').value.trim(), page: 1 };
  void loadPublished();
});
const publishedPager = byId('published-pager');
part(publishedPager, '[data-pager="previous"]').addEventListener('click', () => turn(-1));
part(publishedPager, '[data-pager="next"]').addEventListener('click', () => turn(1));

// ---- Session --------------------------------------------------------------------------------------

async function signIn(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  const user = userInput.value.trim();
  const password = passwordInput.value;
  if (!user || !password) return;

  setBusy(loginForm, true);
  loginStatus.replaceChildren(loading(t('state.loading')));
  try {
    const answer = await adminLogin(user, password, {
      onWaking: () => loginStatus.replaceChildren(loading(t('state.waking'))),
    });
    if (!answer || typeof answer.token !== 'string' || !answer.token) throw new ApiError(500, 'bad_answer');
    const expiresIn = finiteNumber(answer.expiresIn);
    const seconds = expiresIn && expiresIn > 0 ? expiresIn : SESSION_FALLBACK_SECONDS;
    session = { token: answer.token, expiresAt: Date.now() + seconds * 1000 };
    passwordInput.value = '';
    loginStatus.replaceChildren();
    openPanel();
  } catch (error) {
    passwordInput.value = '';
    loginStatus.replaceChildren(h('p', { class: 'state state-error' }, loginError(error)));
    passwordInput.focus();
  } finally {
    setBusy(loginForm, false);
  }
}

function loginError(error: unknown): string {
  if (!(error instanceof ApiError)) return t('state.error');
  if (error.status === 401) return t('admin.wrong_login');
  if (error.status === 429) {
    const minutes = error.retryAfter ? Math.max(1, Math.ceil(error.retryAfter / 60)) : 15;
    return t('admin.locked', { minutes });
  }
  return apiMessage(error);
}

function openPanel(): void {
  if (!session) return;
  byId('login-view').hidden = true;
  byId('panel-view').hidden = false;
  if (languageNav) languageNav.hidden = true; // changing language loads another page, which would sign out
  byId('session-info').textContent = t('admin.session_until', { time: format.time(new Date(session.expiresAt)) });
  clearTimeout(expiryTimer);
  expiryTimer = window.setTimeout(() => signOut('admin.expired'), session.expiresAt - Date.now());
  byId('panel-title').focus();
  void loadPending();
  void loadReports();
  void loadPublished();
}

/** Forgets the session and goes back to the sign-in form, with an optional message. */
function signOut(reason: TextKey | null): void {
  session = null;
  clearTimeout(expiryTimer);
  freeBlobs();
  for (const id of ['pending-list', 'reports-list', 'published-list', 'pending-status', 'reports-status', 'published-status', 'notice']) {
    byId(id).replaceChildren();
  }
  byId('panel-view').hidden = true;
  byId('login-view').hidden = false;
  if (languageNav) languageNav.hidden = false;
  loginStatus.replaceChildren(reason ? h('p', { class: 'state' }, t(reason)) : '');
  userInput.focus();
}

/** Runs an admin call; if the session is no longer valid, signs out and returns undefined. */
async function withSession<T>(call: (token: string) => Promise<T>): Promise<T | undefined> {
  if (!session) return undefined;
  if (Date.now() >= session.expiresAt) {
    signOut('admin.expired');
    return undefined;
  }
  try {
    return await call(session.token);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      signOut('admin.expired');
      return undefined;
    }
    throw error;
  }
}

// ---- Pending queue --------------------------------------------------------------------------------

async function loadPending(): Promise<void> {
  const status = byId('pending-status');
  status.replaceChildren(loading(t('state.loading')));
  try {
    const answer = await withSession((token) => adminQueue(token, {
      onWaking: () => status.replaceChildren(loading(t('state.waking'))),
    }));
    if (answer === undefined) return;
    freeBlobs();
    const items = asItems<PendingScene>(answer?.scenes);
    byId('pending-list').replaceChildren(...items.map(pendingCard));
    status.replaceChildren(h('p', { class: items.length ? 'visually-hidden' : 'state' },
      items.length ? t('admin.pending_count', { n: items.length }) : t('admin.pending_empty')));
  } catch (error) {
    status.replaceChildren(errorBox(error, loadPending));
  }
}

function pendingCard(scene: PendingScene): HTMLElement {
  const item = fromTemplate<HTMLLIElement>('pending-template');

  const img = part<HTMLImageElement>(item, 'img');
  withSession((token) => adminThumbnail(token, scene.id))
    .then((blob) => {
      if (!blob || !img.isConnected) return;
      const url = URL.createObjectURL(blob);
      blobUrls.push(url);
      img.src = url;
      img.classList.remove('thumb-missing');
    })
    .catch(() => {}); // the grey placeholder stays

  const version = finiteNumber(scene.version);
  const pieces = finiteNumber(scene.pieces);
  part(item, '[data-part="title"]').textContent = title(scene, t);
  part(item, '[data-part="meta"]').textContent = metaLine([
    byline(scene, t),
    version === null ? '' : isUpdate(scene) ? t('admin.version_update', { n: version }) : t('admin.version_new'),
    pieces === null ? '' : t('admin.pieces', { n: pieces }),
    format.size(scene.size),
    text(scene.uploadedAt) ? t('admin.uploaded', { date: format.date(scene.uploadedAt) }) : '',
    text(scene.minApp) ? t('detail.requires_value', { version: text(scene.minApp) }) : '',
  ]);
  const description = part(item, '[data-part="description"]');
  description.textContent = text(scene.description);
  description.hidden = !description.textContent;

  const remixOf = typeof scene.remixOf === 'string' || typeof scene.remixOf === 'number' ? String(scene.remixOf) : '';
  if (remixOf) {
    const remix = part(item, '[data-part="remix"]');
    const link = part<HTMLAnchorElement>(remix, 'a');
    link.href = sceneHref(remixOf);
    link.textContent = remixOf;
    remix.hidden = false;
  }

  // The API refuses a .matte that fails its checks when it's uploaded, so everything in the queue passed
  // them; accepting runs them again against the current catalog (a refusal shows the API's reason).
  part(item, '.checks-title').textContent = t('admin.checks_ok');

  part(item, '[data-action="download"]').addEventListener('click', () => void download(scene, item));
  part(item, '[data-action="open"]').addEventListener('click', () => void openInApp(scene, item));
  part(item, '[data-action="accept"]').addEventListener('click', () => void accept(scene, item));
  part(item, '[data-action="reject"]').addEventListener('click', () => void reject(scene, item));
  return item;
}

async function download(scene: PendingScene, item: HTMLElement): Promise<void> {
  await act(item, async (token) => {
    const blob = await adminDownload(token, scene.id);
    saveBlob(blob, matteFileName(scene));
    return null;
  }, null);
}

// "Open in Matte Studio": a 5-minute link to the file goes to the app through mattestudio:// (its installer
// registers it). The app only accepts preview links of this API, downloads the file and opens it in the editor.
async function openInApp(scene: PendingScene, item: HTMLElement): Promise<void> {
  await act(item, async (token) => {
    const answer = await adminPreview(token, scene.id);
    const path = typeof answer?.path === 'string' && /^\/preview\/[A-Za-z0-9_.-]+$/.test(answer.path) ? answer.path : null;
    if (!path) throw new Error(t('admin.open_failed'));
    window.location.href = `mattestudio://open?url=${encodeURIComponent(API_BASE + path)}`;
    return null;
  }, t('admin.opened_in_app'));
}

async function accept(scene: PendingScene, item: HTMLElement): Promise<void> {
  const name = title(scene, t);
  if (!window.confirm(t('admin.accept_confirm', { title: name }))) return;
  const done = await act(item, (token) => adminAccept(token, scene.id), t('admin.accepted', { title: name }));
  if (done) {
    item.remove();
    void loadPending();
    void loadPublished();
  }
}

async function reject(scene: PendingScene, item: HTMLElement): Promise<void> {
  const name = title(scene, t);
  // Rejecting an update deletes only that version: the published one stays in the gallery.
  const update = isUpdate(scene);
  const vars = { title: name, n: finiteNumber(scene.version) ?? '?' };
  if (!window.confirm(update ? t('admin.reject_update_confirm', vars) : t('admin.reject_confirm', vars))) return;
  const done = await act(item, (token) => adminReject(token, scene.id),
    update ? t('admin.rejected_update', vars) : t('admin.rejected', vars));
  if (done) {
    item.remove();
    void loadPending();
  }
}

// ---- Reports --------------------------------------------------------------------------------------

async function loadReports(): Promise<void> {
  const status = byId('reports-status');
  status.replaceChildren(loading(t('state.loading')));
  try {
    const answer = await withSession((token) => adminReports(token, {
      onWaking: () => status.replaceChildren(loading(t('state.waking'))),
    }));
    if (answer === undefined) return;
    const items = asItems<Report>(answer?.reports, ['id', 'sceneId']);
    byId('reports-list').replaceChildren(...items.map(reportItem));
    status.replaceChildren(h('p', { class: items.length ? 'visually-hidden' : 'state' },
      items.length ? t('admin.reports_count', { n: items.length }) : t('admin.reports_empty')));
  } catch (error) {
    status.replaceChildren(errorBox(error, loadReports));
  }
}

function reportItem(report: Report): HTMLElement {
  const item = fromTemplate<HTMLLIElement>('report-template');
  const link = part<HTMLAnchorElement>(item, '.report-scene a');
  link.href = sceneHref(report.sceneId);
  link.textContent = title(report, t);
  part(item, '.report-reason').textContent = text(report.reason) || t('admin.no_reason');
  const count = finiteNumber(report.sceneReports);
  part(item, '.meta').textContent = metaLine([
    format.date(report.createdAt),
    count !== null && count > 1 ? t('admin.scene_reports', { n: count }) : '',
  ]);
  part(item, '[data-action="withdraw"]').addEventListener('click',
    () => void withdraw({ id: report.sceneId, title: report.title }, item));
  part(item, '[data-action="dismiss"]').addEventListener('click', () => void dismiss(report, item));
  return item;
}

async function dismiss(report: Report, item: HTMLElement): Promise<void> {
  const done = await act(item, (token) => adminDismissReport(token, report.id), t('admin.dismissed'));
  if (done) {
    item.remove();
    void loadReports();
  }
}

// ---- Published ------------------------------------------------------------------------------------

async function loadPublished(): Promise<void> {
  const status = byId('published-status');
  const { q, page } = publishedState;
  status.replaceChildren(loading(t('state.loading')));
  publishedPager.hidden = true;
  try {
    // The API has no admin list of published scenes: this is the public gallery's list.
    const answer = await listScenes({ q, page, limit: PAGE_SIZE }, {
      onWaking: () => status.replaceChildren(loading(t('state.waking'))),
    });
    if (!session) return;
    const items = asItems<Scene>(answer?.scenes);
    const total = finiteNumber(answer?.total) ?? items.length;
    const pages = pageCount(total, answer?.limit);
    byId('published-list').replaceChildren(...items.map(publishedItem));
    status.replaceChildren(items.length ? '' : h('p', { class: 'state' },
      q ? t('gallery.no_results', { q }) : t('gallery.empty')));
    if (pages > 1) {
      part<HTMLButtonElement>(publishedPager, '[data-pager="previous"]').disabled = page <= 1;
      part<HTMLButtonElement>(publishedPager, '[data-pager="next"]').disabled = page >= pages;
      part(publishedPager, '[data-pager="where"]').textContent = t('pager.where', { page, pages });
      publishedPager.hidden = false;
    }
  } catch (error) {
    status.replaceChildren(errorBox(error, loadPublished));
  }
}

function turn(step: number): void {
  publishedState = { ...publishedState, page: Math.max(1, publishedState.page + step) };
  void loadPublished();
}

function publishedItem(scene: Scene): HTMLElement {
  const item = fromTemplate<HTMLLIElement>('published-template');
  const img = part<HTMLImageElement>(item, 'img');
  img.addEventListener('error', () => img.classList.add('thumb-missing'), { once: true });
  img.src = thumbnailUrl(scene);
  const link = part<HTMLAnchorElement>(item, '.published-body a');
  link.href = sceneHref(scene.id);
  link.textContent = title(scene, t);
  part(item, '.meta').textContent = metaLine([byline(scene, t), format.date(scene.publishedAt), format.size(scene.size)]);
  part(item, '[data-action="withdraw"]').addEventListener('click', () => void withdraw(scene, item));
  return item;
}

async function withdraw(scene: { id: string; title?: unknown }, item: HTMLElement): Promise<void> {
  const name = title(scene, t);
  if (!window.confirm(t('admin.withdraw_confirm', { title: name }))) return;
  const done = await act(item, (token) => adminWithdraw(token, scene.id), t('admin.withdrawn', { title: name }));
  if (!done) return;
  item.remove();
  // Withdrawing deletes the scene with its reports and its pending version, if any: every list changes.
  void loadPending();
  void loadReports();
  void loadPublished();
}

// ---- Shared bits ----------------------------------------------------------------------------------

/** Runs an action for one item: its buttons are disabled meanwhile; the result goes to the notice line. */
async function act(item: HTMLElement, call: (token: string) => Promise<unknown>, successText: string | null): Promise<boolean> {
  setBusy(item, true);
  notice.replaceChildren(loading(t('admin.working')));
  try {
    await withSession(call);
    if (!session) return false; // signed out meanwhile (expired)
    notice.replaceChildren(successText ? h('p', { class: 'state state-ok' }, successText) : '');
    return true;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 409)) {
      // Someone (or another tab) already handled it: show the current state.
      notice.replaceChildren(h('p', { class: 'state' }, t('admin.stale')));
      void loadPending();
      void loadReports();
      void loadPublished();
      return false;
    }
    notice.replaceChildren(h('p', { class: 'state state-error' }, apiMessage(error)));
    return false;
  } finally {
    if (item.isConnected) setBusy(item, false);
  }
}

function errorBox(error: unknown, retry: () => Promise<void>): HTMLElement {
  const button = h('button', { type: 'button', class: 'button' }, t('state.retry'));
  button.addEventListener('click', () => void retry());
  return h('div', { class: 'state state-error' }, h('p', null, apiMessage(error)), button);
}

function apiMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'offline') return t('state.offline');
    if (error.code === 'asleep') return t('state.asleep');
    // The API's own message (plain text) helps the admin understand a refusal.
    if (error.message && error.message !== error.code && !error.message.startsWith('HTTP ')) {
      return t('admin.api_said', { status: error.status, message: error.message });
    }
    return t('admin.api_status', { status: error.status });
  }
  return t('state.error');
}

/** A new version of a scene that is already published (the API's `update`). */
function isUpdate(scene: PendingScene): boolean {
  if (typeof scene.update === 'boolean') return scene.update;
  const version = finiteNumber(scene.version);
  return version !== null && version > 1;
}

function metaLine(parts: string[]): string {
  return parts.filter(Boolean).join(' · ');
}

function freeBlobs(): void {
  for (const url of blobUrls) URL.revokeObjectURL(url);
  blobUrls = [];
}
