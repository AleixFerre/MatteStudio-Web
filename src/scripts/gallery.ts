// Gallery page: loads the published scenes for the search and page in the address (?q=…&page=…).
// Searching and turning pages are normal links to this same page, so back/forward and sharing a link work
// like on any website.

import { PAGE_SIZE, listScenes, thumbnailUrl, type Scene } from '../lib/api';
import { byId, fromTemplate, h, loading, part } from '../lib/dom';
import { pageLocale, translator } from '../lib/i18n';
import { asItems, byline, failureKey, finiteNumber, galleryHref, pageCount, sceneHref, title } from '../lib/scenes';

const t = translator(pageLocale());

const grid = byId<HTMLUListElement>('scene-grid');
const listStatus = byId('list-status');
const pager = byId('pager');
const searchForm = byId<HTMLFormElement>('search-form');
const searchInput = byId<HTMLInputElement>('search-input');

const redirected = redirectOldAddress();

const params = new URLSearchParams(location.search);
const q = (params.get('q') ?? '').trim().slice(0, 60);
const page = Math.max(1, Number.parseInt(params.get('page') ?? '', 10) || 1);
searchInput.value = q;

searchForm.addEventListener('submit', (event) => {
  // The page's security policy forbids sending forms (form-action 'none'): go to the address instead.
  event.preventDefault();
  const target = galleryHref({ q: searchInput.value.trim() });
  if (target === location.pathname + location.search) void load();
  else location.assign(target);
});

// Refresh: the same search and page again, without leaving the page.
byId('gallery-refresh').addEventListener('click', () => void load());

if (!redirected) void load();

async function load(): Promise<void> {
  grid.replaceChildren();
  pager.hidden = true;
  listStatus.replaceChildren(loading(t('state.loading')));

  let result;
  try {
    result = await listScenes({ q, page, limit: PAGE_SIZE }, {
      onWaking: () => listStatus.replaceChildren(loading(t('state.waking'))),
    });
  } catch (error) {
    listStatus.replaceChildren(failure(error));
    return;
  }

  const items = asItems<Scene>(result?.scenes);
  const total = finiteNumber(result?.total) ?? items.length;
  const pages = pageCount(total, result?.limit);

  if (items.length === 0) {
    listStatus.replaceChildren(h('p', { class: 'state' }, q ? t('gallery.no_results', { q }) : t('gallery.empty')));
    if (page > 1 && total > 0) showPager(Math.min(page, pages), pages);
    return;
  }

  listStatus.replaceChildren(h('p', { class: 'visually-hidden' },
    q ? t('gallery.count_search', { n: total, q }) : t('gallery.count', { n: total })));
  grid.append(...items.map(card));
  showPager(page, pages);
}

function card(scene: Scene): HTMLElement {
  const item = fromTemplate<HTMLLIElement>('card-template');
  part<HTMLAnchorElement>(item, '.card').href = sceneHref(scene.id);
  thumbnail(part<HTMLImageElement>(item, '.card-thumb'), scene);
  part(item, '.card-title').textContent = title(scene, t);
  part(item, '.card-author').textContent = byline(scene, t);
  return item;
}

function showPager(current: number, pages: number): void {
  if (pages <= 1) return;
  const link = (name: string, target: number, enabled: boolean) => {
    const a = part<HTMLAnchorElement>(pager, `[data-pager="${name}"]`);
    if (enabled) {
      a.href = galleryHref({ q, page: target });
      a.removeAttribute('aria-disabled');
    } else {
      a.removeAttribute('href');
      a.setAttribute('aria-disabled', 'true');
    }
  };
  link('previous', current - 1, current > 1);
  link('next', current + 1, current < pages);
  part(pager, '[data-pager="where"]').textContent = t('pager.where', { page: current, pages });
  pager.hidden = false;
}

function thumbnail(img: HTMLImageElement, scene: Scene): void {
  img.addEventListener('error', () => img.classList.add('thumb-missing'), { once: true });
  img.src = thumbnailUrl(scene);
}

function failure(error: unknown): HTMLElement {
  return h('div', { class: 'state state-error' },
    h('p', null, t(failureKey(error))),
    h('button', { type: 'button', class: 'button' }, t('state.retry')));
}

// Retry buttons: one listener for all of them.
listStatus.addEventListener('click', (event) => {
  if (event.target instanceof HTMLButtonElement) void load();
});

/** The first version of the site used hash addresses (#/scene/<id>, #/?q=…): send those to the new ones. */
function redirectOldAddress(): boolean {
  const old = /^#\/scene\/([^/?#]+)$/.exec(location.hash);
  if (old?.[1]) {
    location.replace(sceneHref(decodeURIComponent(old[1])));
    return true;
  }
  if (location.hash.startsWith('#/?')) {
    const params = new URLSearchParams(location.hash.slice(3));
    location.replace(galleryHref({ q: params.get('q') ?? '', page: Number.parseInt(params.get('page') ?? '', 10) || 1 }));
    return true;
  }
  return false;
}
