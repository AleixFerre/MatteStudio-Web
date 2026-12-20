// Admin panel: sign in, queue of pending scenes (download, accept, reject), reports, published scenes
// (withdraw). The session token is kept only in a variable of this module: never in cookies or storage,
// so reloading or closing the tab signs out.

import {
  ApiError, PAGE_SIZE,
  adminAccept, adminDismissReport, adminDownload, adminLogin, adminPending, adminReject, adminReports,
  adminThumbnail, adminWithdraw, listScenes, thumbnailUrl,
} from './api.js';
import { h, loading, matteFileName, saveBlob } from './dom.js';
import { formatDate, formatSize, formatTime, languageLinks, t, translatePage } from './i18n.js';

const $ = (id) => document.getElementById(id);
const SESSION_FALLBACK_SECONDS = 30 * 60;

let session = null; // { token, expiresAt (ms) }
let expiryTimer = 0;
let blobUrls = []; // pending thumbnails, freed on every redraw and on sign-out
let publishedState = { q: '', page: 1 };

translatePage();
languageLinks($('lang-nav'));
$('login-form').addEventListener('submit', signIn);
$('logout').addEventListener('click', () => signOut(null));
$('pending-refresh').addEventListener('click', loadPending);
$('reports-refresh').addEventListener('click', loadReports);
$('published-search').addEventListener('submit', (event) => {
  event.preventDefault();
  publishedState = { q: $('published-input').value.trim(), page: 1 };
  loadPublished();
});

// ---- Session --------------------------------------------------------------------------------------

async function signIn(event) {
  event.preventDefault();
  const form = $('login-form');
  const status = $('login-status');
  const user = $('login-user').value.trim();
  const password = $('login-password').value;
  if (!user || !password) return;

  setBusy(form, true);
  status.replaceChildren(loading(t('state.loading')));
  try {
    const answer = await adminLogin(user, password, {
      onWaking: () => status.replaceChildren(loading(t('state.waking'))),
    });
    if (!answer || typeof answer.token !== 'string' || !answer.token) throw new ApiError(500, 'bad_answer');
    const seconds = Number.isFinite(answer.expiresIn) && answer.expiresIn > 0 ? answer.expiresIn : SESSION_FALLBACK_SECONDS;
    session = { token: answer.token, expiresAt: Date.now() + seconds * 1000 };
    $('login-password').value = '';
    status.replaceChildren();
    openPanel();
  } catch (error) {
    $('login-password').value = '';
    status.replaceChildren(h('p', { class: 'state state-error' }, loginError(error)));
    $('login-password').focus();
  } finally {
    setBusy(form, false);
  }
}

function loginError(error) {
  if (!(error instanceof ApiError)) return t('state.error');
  if (error.status === 401) return t('admin.wrong_login');
  if (error.status === 429) {
    const minutes = error.retryAfter ? Math.max(1, Math.ceil(error.retryAfter / 60)) : 15;
    return t('admin.locked', { minutes });
  }
  return apiMessage(error);
}

function openPanel() {
  $('login-view').hidden = true;
  $('panel-view').hidden = false;
  $('lang-nav').hidden = true; // changing language reloads the page, which would sign out
  $('session-info').textContent = t('admin.session_until', { time: formatTime(new Date(session.expiresAt)) });
  clearTimeout(expiryTimer);
  expiryTimer = setTimeout(() => signOut('admin.expired'), session.expiresAt - Date.now());
  $('panel-title').focus();
  loadPending();
  loadReports();
  loadPublished();
}

/** Forgets the session and goes back to the sign-in form, with an optional message key. */
function signOut(reasonKey) {
  session = null;
  clearTimeout(expiryTimer);
  freeBlobs();
  for (const id of ['pending-list', 'reports-list', 'published-list', 'pending-status', 'reports-status', 'published-status', 'notice']) {
    $(id).replaceChildren();
  }
  $('panel-view').hidden = true;
  $('login-view').hidden = false;
  $('lang-nav').hidden = false;
  $('login-status').replaceChildren(reasonKey ? h('p', { class: 'state' }, t(reasonKey)) : '');
  $('login-user').focus();
}

/** Runs an admin call; if the session is no longer valid, signs out and returns undefined. */
async function withSession(call) {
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

async function loadPending() {
  const status = $('pending-status');
  const list = $('pending-list');
  status.replaceChildren(loading(t('state.loading')));
  try {
    const answer = await withSession((token) => adminPending(token, {
      onWaking: () => status.replaceChildren(loading(t('state.waking'))),
    }));
    if (answer === undefined) return;
    freeBlobs();
    const items = Array.isArray(answer?.items) ? answer.items : [];
    list.replaceChildren(...items.map(pendingCard));
    status.replaceChildren(h('p', { class: items.length ? 'visually-hidden' : 'state' },
      items.length ? t('admin.pending_count', { n: items.length }) : t('admin.pending_empty')));
  } catch (error) {
    status.replaceChildren(errorBox(error, loadPending));
  }
}

function pendingCard(scene) {
  const img = h('img', { class: 'review-thumb thumb-missing', alt: '', width: '480', height: '270' });
  withSession((token) => adminThumbnail(token, scene.id))
    .then((blob) => {
      if (!blob || !img.isConnected) return;
      const url = URL.createObjectURL(blob);
      blobUrls.push(url);
      img.src = url;
      img.classList.remove('thumb-missing');
    })
    .catch(() => {}); // the grey placeholder stays

  const validation = scene.validation && typeof scene.validation === 'object' ? scene.validation : null;
  const messages = Array.isArray(validation?.messages) ? validation.messages.filter((m) => typeof m === 'string') : [];
  const checks = h('div', { class: `checks ${validation?.ok === false ? 'checks-bad' : 'checks-ok'}` },
    h('p', { class: 'checks-title' },
      validation == null ? t('admin.checks_missing') : validation.ok === false ? t('admin.checks_bad') : t('admin.checks_ok')),
    messages.length ? h('ul', null, messages.map((m) => h('li', null, m))) : null);

  const title = text(scene.title) || t('scene.untitled');
  const item = h('li', { class: 'review-item' });
  const buttons = h('div', { class: 'actions' },
    h('button', { type: 'button', class: 'button', on: { click: () => download(scene, item) } }, t('admin.download')),
    h('button', { type: 'button', class: 'button button-primary', on: { click: () => accept(scene, item) } }, t('admin.accept')),
    h('button', { type: 'button', class: 'button button-danger', on: { click: () => reject(scene, item) } }, t('admin.reject')));

  item.append(
    img,
    h('div', { class: 'review-body' },
      h('h3', null, title),
      h('p', { class: 'meta' }, metaLine([
        byline(scene),
        Number.isFinite(scene.version) ? (scene.version > 1 ? t('admin.version_update', { n: scene.version }) : t('admin.version_new')) : '',
        formatSize(scene.size),
        scene.uploadedAt ? t('admin.uploaded', { date: formatDate(scene.uploadedAt) }) : '',
        text(scene.minApp) ? t('detail.requires_value', { version: text(scene.minApp) }) : '',
      ])),
      text(scene.description) ? h('p', { class: 'detail-description' }, text(scene.description)) : null,
      scene.remixOf ? h('p', { class: 'meta' }, t('admin.remix_of'), ' ',
        h('a', { href: `./#/scene/${encodeURIComponent(scene.remixOf)}`, target: '_blank', rel: 'noopener' }, String(scene.remixOf))) : null,
      checks,
      buttons));
  return item;
}

async function download(scene, item) {
  await act(item, async (token) => {
    const blob = await adminDownload(token, scene.id);
    saveBlob(blob, matteFileName(scene));
  }, null);
}

async function accept(scene, item) {
  const title = text(scene.title) || t('scene.untitled');
  if (!window.confirm(t('admin.accept_confirm', { title }))) return;
  const done = await act(item, (token) => adminAccept(token, scene.id), t('admin.accepted', { title }));
  if (done) {
    item.remove();
    loadPublished();
  }
}

async function reject(scene, item) {
  const title = text(scene.title) || t('scene.untitled');
  if (!window.confirm(t('admin.reject_confirm', { title }))) return;
  const done = await act(item, (token) => adminReject(token, scene.id), t('admin.rejected', { title }));
  if (done) item.remove();
}

// ---- Reports --------------------------------------------------------------------------------------

async function loadReports() {
  const status = $('reports-status');
  const list = $('reports-list');
  status.replaceChildren(loading(t('state.loading')));
  try {
    const answer = await withSession((token) => adminReports(token, {
      onWaking: () => status.replaceChildren(loading(t('state.waking'))),
    }));
    if (answer === undefined) return;
    const items = Array.isArray(answer?.items) ? answer.items : [];
    list.replaceChildren(...items.map(reportItem));
    status.replaceChildren(h('p', { class: items.length ? 'visually-hidden' : 'state' },
      items.length ? t('admin.reports_count', { n: items.length }) : t('admin.reports_empty')));
  } catch (error) {
    status.replaceChildren(errorBox(error, loadReports));
  }
}

function reportItem(report) {
  const title = text(report.sceneTitle) || t('scene.untitled');
  const item = h('li', { class: 'report-item' });
  item.append(
    h('div', { class: 'report-body' },
      h('p', { class: 'report-scene' },
        h('a', { href: `./#/scene/${encodeURIComponent(report.sceneId)}`, target: '_blank', rel: 'noopener' }, title)),
      h('p', { class: 'report-reason' }, text(report.reason) || t('admin.no_reason')),
      h('p', { class: 'meta' }, formatDate(report.createdAt))),
    h('div', { class: 'actions' },
      h('button', {
        type: 'button', class: 'button button-danger',
        on: { click: () => withdraw({ id: report.sceneId, title: report.sceneTitle }, item, true) },
      }, t('admin.withdraw')),
      h('button', {
        type: 'button', class: 'button',
        on: { click: () => dismiss(report, item) },
      }, t('admin.dismiss'))));
  return item;
}

async function dismiss(report, item) {
  const done = await act(item, (token) => adminDismissReport(token, report.id), t('admin.dismissed'));
  if (done) item.remove();
}

// ---- Published ------------------------------------------------------------------------------------

async function loadPublished() {
  const status = $('published-status');
  const list = $('published-list');
  const pager = $('published-pager');
  const { q, page } = publishedState;
  status.replaceChildren(loading(t('state.loading')));
  pager.hidden = true;
  try {
    const answer = await listScenes({ q, page, pageSize: PAGE_SIZE }, {
      onWaking: () => status.replaceChildren(loading(t('state.waking'))),
    });
    if (!session) return;
    const items = Array.isArray(answer?.items) ? answer.items : [];
    const total = Number.isFinite(answer?.total) ? answer.total : items.length;
    const pages = Math.max(1, Math.ceil(total / (answer?.pageSize > 0 ? answer.pageSize : PAGE_SIZE)));
    list.replaceChildren(...items.map(publishedItem));
    status.replaceChildren(items.length ? '' : h('p', { class: 'state' },
      q ? t('gallery.no_results', { q }) : t('gallery.empty')));
    if (pages > 1) {
      pager.replaceChildren(
        h('button', { type: 'button', class: 'button button-quiet', disabled: page <= 1, on: { click: () => turn(-1) } }, t('pager.previous')),
        h('span', { class: 'pager-where' }, t('pager.where', { page, pages })),
        h('button', { type: 'button', class: 'button button-quiet', disabled: page >= pages, on: { click: () => turn(1) } }, t('pager.next')));
      pager.hidden = false;
    }
  } catch (error) {
    status.replaceChildren(errorBox(error, loadPublished));
  }
}

function turn(step) {
  publishedState = { ...publishedState, page: Math.max(1, publishedState.page + step) };
  loadPublished();
}

function publishedItem(scene) {
  const item = h('li', { class: 'published-item' });
  const img = h('img', { class: 'published-thumb', src: thumbnailUrl(scene), alt: '', width: '160', height: '90', loading: 'lazy' });
  img.addEventListener('error', () => img.classList.add('thumb-missing'), { once: true });
  item.append(
    img,
    h('div', { class: 'published-body' },
      h('a', { href: `./#/scene/${encodeURIComponent(scene.id)}`, target: '_blank', rel: 'noopener' }, text(scene.title) || t('scene.untitled')),
      h('p', { class: 'meta' }, metaLine([byline(scene), formatDate(scene.publishedAt), formatSize(scene.size)]))),
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'button button-danger', on: { click: () => withdraw(scene, item, false) } }, t('admin.withdraw'))));
  return item;
}

async function withdraw(scene, item, fromReport) {
  const title = text(scene.title) || t('scene.untitled');
  if (!window.confirm(t('admin.withdraw_confirm', { title }))) return;
  const done = await act(item, (token) => adminWithdraw(token, scene.id), t('admin.withdrawn', { title }));
  if (!done) return;
  item.remove();
  if (fromReport) loadPublished();
  else loadReports();
}

// ---- Shared bits ----------------------------------------------------------------------------------

/** Runs an action for one item: its buttons are disabled meanwhile; the result goes to the notice line. */
async function act(item, call, successText) {
  setBusy(item, true);
  const notice = $('notice');
  notice.replaceChildren(loading(t('admin.working')));
  try {
    const result = await withSession((token) => call(token));
    if (result === undefined && !session) return false;
    notice.replaceChildren(successText ? h('p', { class: 'state state-ok' }, successText) : '');
    return true;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 409)) {
      // Someone (or another tab) already handled it: show the current state.
      notice.replaceChildren(h('p', { class: 'state' }, t('admin.stale')));
      loadPending();
      loadReports();
      loadPublished();
      return false;
    }
    notice.replaceChildren(h('p', { class: 'state state-error' }, apiMessage(error)));
    return false;
  } finally {
    if (item.isConnected) setBusy(item, false);
  }
}

function setBusy(container, busy) {
  container.setAttribute('aria-busy', String(busy));
  for (const control of container.querySelectorAll('button, input')) control.disabled = busy;
}

function errorBox(error, retry) {
  return h('div', { class: 'state state-error' },
    h('p', null, apiMessage(error)),
    h('button', { type: 'button', class: 'button', on: { click: retry } }, t('state.retry')));
}

function apiMessage(error) {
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

function byline(scene) {
  const name = text(scene.authorName);
  return name ? t('scene.by', { name }) : t('scene.by_unknown');
}

function metaLine(parts) {
  return parts.filter(Boolean).join(' · ');
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function freeBlobs() {
  for (const url of blobUrls) URL.revokeObjectURL(url);
  blobUrls = [];
}
