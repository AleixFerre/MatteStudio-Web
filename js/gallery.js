// Public gallery: list with search and pages (#/?q=…&page=…) and one page per scene (#/scene/<id>).

import { ApiError, PAGE_SIZE, downloadScene, getScene, listScenes, thumbnailUrl } from './api.js';
import { h, loading, matteFileName, saveBlob } from './dom.js';
import { formatDate, formatSize, languageLinks, t, translatePage } from './i18n.js';

const $ = (id) => document.getElementById(id);
const listView = $('list-view');
const detailView = $('detail-view');
const grid = $('scene-grid');
const listStatus = $('list-status');
const pager = $('pager');
const searchForm = $('search-form');
const searchInput = $('search-input');

const known = new Map(); // id -> scene, from the last lists, so opening a scene needs no second call
let current = null; // AbortController of the page being loaded
let rendered = false;

translatePage();
searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  go({ q: searchInput.value.trim(), page: 1 });
});
window.addEventListener('hashchange', route);
route();

// ---- Routing --------------------------------------------------------------------------------------

function route() {
  const hash = location.hash;
  // Other anchors (e.g. the skip link's #main) aren't pages.
  if (rendered && !hash.startsWith('#/')) return;
  rendered = true;
  languageLinks($('lang-nav'));

  current?.abort();
  current = new AbortController();

  const scene = /^#\/scene\/([^/?#]+)$/.exec(hash);
  if (scene) {
    showDetail(decodeURIComponent(scene[1]), current.signal);
  } else {
    const params = new URLSearchParams(hash.split('?')[1] || '');
    const page = Math.max(1, Number.parseInt(params.get('page'), 10) || 1);
    showList(params.get('q') || '', page, current.signal);
  }
}

function listHash({ q, page }) {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (page > 1) params.set('page', String(page));
  const query = params.toString();
  return `#/${query ? `?${query}` : ''}`;
}

function go(state) {
  const hash = listHash(state);
  if (location.hash === hash) route(); // same search again: reload it
  else location.hash = hash;
}

// ---- List -----------------------------------------------------------------------------------------

async function showList(q, page, signal) {
  const backFromScene = !detailView.hidden;
  detailView.hidden = true;
  detailView.replaceChildren();
  listView.hidden = false;
  if (backFromScene) focusHeading($('gallery-title'));
  document.title = t('gallery.page_title');
  searchInput.value = q;

  grid.replaceChildren();
  pager.hidden = true;
  listStatus.replaceChildren(loading(t('state.loading')));

  let result;
  try {
    result = await listScenes({ q, page, pageSize: PAGE_SIZE }, {
      signal,
      onWaking: () => listStatus.replaceChildren(loading(t('state.waking'))),
    });
  } catch (error) {
    if (signal.aborted) return;
    listStatus.replaceChildren(failure(error, () => route()));
    return;
  }
  if (signal.aborted) return;

  const items = Array.isArray(result?.items) ? result.items : [];
  const total = Number.isFinite(result?.total) ? result.total : items.length;
  const pageSize = result?.pageSize > 0 ? result.pageSize : PAGE_SIZE;
  const pages = Math.max(1, Math.ceil(total / pageSize));

  if (items.length === 0) {
    listStatus.replaceChildren(h('p', { class: 'state' }, q ? t('gallery.no_results', { q }) : t('gallery.empty')));
    if (page > 1 && total > 0) renderPager(q, Math.min(page, pages), pages);
    return;
  }

  listStatus.replaceChildren(h('p', { class: 'visually-hidden' },
    q ? t('gallery.count_search', { n: total, q }) : t('gallery.count', { n: total })));
  for (const scene of items) {
    known.set(String(scene.id), scene);
    grid.append(card(scene));
  }
  renderPager(q, page, pages);
}

function card(scene) {
  return h('li', null,
    h('a', { class: 'card', href: `#/scene/${encodeURIComponent(scene.id)}` },
      thumbnail(scene, 'card-thumb', true),
      h('span', { class: 'card-title' }, text(scene.title) || t('scene.untitled')),
      h('span', { class: 'card-author' }, byline(scene))));
}

function renderPager(q, page, pages) {
  if (pages <= 1) return;
  pager.replaceChildren(
    page > 1
      ? h('a', { class: 'button button-quiet', href: listHash({ q, page: page - 1 }), rel: 'prev' }, t('pager.previous'))
      : h('span', { class: 'button button-quiet', 'aria-disabled': 'true' }, t('pager.previous')),
    h('span', { class: 'pager-where' }, t('pager.where', { page, pages })),
    page < pages
      ? h('a', { class: 'button button-quiet', href: listHash({ q, page: page + 1 }), rel: 'next' }, t('pager.next'))
      : h('span', { class: 'button button-quiet', 'aria-disabled': 'true' }, t('pager.next')));
  pager.hidden = false;
}

// ---- One scene ------------------------------------------------------------------------------------

async function showDetail(id, signal) {
  listView.hidden = true;
  detailView.hidden = false;
  const back = h('p', null, h('a', { class: 'back-link', href: listHash({ q: searchInput.value.trim(), page: 1 }) }, t('detail.back')));
  const status = h('div', { role: 'status', 'aria-live': 'polite' });
  detailView.replaceChildren(back, status);

  let scene = known.get(id);
  if (!scene) {
    status.replaceChildren(loading(t('state.loading')));
    try {
      scene = await getScene(id, { signal, onWaking: () => status.replaceChildren(loading(t('state.waking'))) });
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ApiError && error.status === 404) {
        status.replaceChildren(h('p', { class: 'state' }, t('detail.not_found')));
        focusHeading(null);
      } else {
        status.replaceChildren(failure(error, () => route()));
      }
      return;
    }
    if (signal.aborted) return;
  }
  status.replaceChildren();

  const title = text(scene.title) || t('scene.untitled');
  document.title = t('detail.page_title', { title });

  const heading = h('h1', { tabindex: '-1' }, title);
  const article = h('article', { class: 'detail' },
    thumbnail(scene, 'detail-thumb', false),
    h('div', { class: 'detail-body' },
      heading,
      h('p', { class: 'detail-author' }, byline(scene)),
      text(scene.description) ? h('p', { class: 'detail-description' }, text(scene.description)) : null,
      facts(scene),
      downloadBlock(scene)));
  detailView.append(article);
  focusHeading(heading);
}

function facts(scene) {
  const rows = [];
  const add = (label, value) => {
    if (value) rows.push(h('dt', null, label), h('dd', null, value));
  };
  add(t('detail.published'), formatDate(scene.publishedAt));
  if (Number.isFinite(scene.version)) add(t('detail.version'), String(scene.version));
  add(t('detail.size'), formatSize(scene.size));
  if (text(scene.minApp)) add(t('detail.requires'), t('detail.requires_value', { version: text(scene.minApp) }));
  if (scene.remixOf) {
    rows.push(h('dt', null, t('detail.remix_of')),
      h('dd', null, h('a', { href: `#/scene/${encodeURIComponent(scene.remixOf)}` }, t('detail.remix_of_link'))));
  }
  add(t('detail.remixes'), scene.remixable === false ? t('detail.remixes_no') : t('detail.remixes_yes'));
  return h('dl', { class: 'facts' }, rows);
}

function downloadBlock(scene) {
  const message = h('p', { class: 'download-message', role: 'status', 'aria-live': 'polite' });
  const button = h('button', { type: 'button', class: 'button button-primary' }, t('detail.download'));
  button.addEventListener('click', async () => {
    button.disabled = true;
    message.replaceChildren(loading(t('detail.preparing')));
    try {
      const blob = await downloadScene(scene.id, {
        onWaking: () => message.replaceChildren(loading(t('state.waking'))),
      });
      saveBlob(blob, matteFileName(scene));
      message.replaceChildren(t('detail.downloaded'));
    } catch (error) {
      message.replaceChildren(failure(error));
    } finally {
      button.disabled = false;
    }
  });
  return h('div', { class: 'download' },
    button,
    message,
    h('p', { class: 'download-help' }, t('detail.how_to_open')));
}

// ---- Shared bits ----------------------------------------------------------------------------------

function thumbnail(scene, className, lazy) {
  const img = h('img', {
    class: className,
    src: thumbnailUrl(scene),
    alt: '', // the title is right next to it
    width: '480',
    height: '270',
    loading: lazy ? 'lazy' : null,
    decoding: 'async',
  });
  img.addEventListener('error', () => img.classList.add('thumb-missing'), { once: true });
  return img;
}

function byline(scene) {
  const name = text(scene.authorName);
  return name ? t('scene.by', { name }) : t('scene.by_unknown');
}

/** API strings as plain text (anything that isn't a string is ignored). */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function failure(error, retry) {
  const asleep = error instanceof ApiError && (error.code === 'asleep' || error.code === 'offline');
  const message = error instanceof ApiError && error.code === 'offline' ? t('state.offline')
    : asleep ? t('state.asleep')
      : t('state.error');
  return h('div', { class: 'state state-error' },
    h('p', null, message),
    retry ? h('button', { type: 'button', class: 'button', on: { click: retry } }, t('state.retry')) : null);
}

function focusHeading(heading) {
  // Moving to another page: put the focus where it starts, as a normal page load would.
  (heading || $('main')).focus({ preventScroll: true });
  window.scrollTo(0, 0);
}
