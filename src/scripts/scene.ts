// Scene page: shows the scene whose id is in the address (?id=<id>) and downloads its .matte.

import { ApiError, downloadScene, getScene, thumbnailUrl, type Scene } from '../lib/api';
import { byId, h, loading, part, saveBlob } from '../lib/dom';
import { formats, pageLocale, translator } from '../lib/i18n';
import { byline, failureKey, finiteNumber, matteFileName, sceneHref, text, title } from '../lib/scenes';

const locale = pageLocale();
const t = translator(locale);
const format = formats(locale);

const status = byId('scene-status');
const article = byId('scene');

const id = (new URLSearchParams(location.search).get('id') ?? '').trim();

status.addEventListener('click', (event) => {
  if (event.target instanceof HTMLButtonElement) void load();
});
void load();

async function load(): Promise<void> {
  if (!id) {
    notFound();
    return;
  }
  status.replaceChildren(loading(t('state.loading')));
  let scene: Scene | null;
  try {
    scene = await getScene(id, { onWaking: () => status.replaceChildren(loading(t('state.waking'))) });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    else status.replaceChildren(h('div', { class: 'state state-error' },
      h('p', null, t(failureKey(error))),
      h('button', { type: 'button', class: 'button' }, t('state.retry'))));
    return;
  }
  if (!scene || typeof scene !== 'object') {
    notFound();
    return;
  }
  status.replaceChildren();
  show({ ...scene, id: String(scene.id ?? id) });
}

function notFound(): void {
  status.replaceChildren(h('p', { class: 'state' }, t('detail.not_found')));
  byId('main').focus({ preventScroll: true });
}

function show(scene: Scene): void {
  const name = title(scene, t);
  document.title = t('detail.page_title', { title: name });

  const img = byId<HTMLImageElement>('scene-thumb');
  img.addEventListener('error', () => img.classList.add('thumb-missing'), { once: true });
  img.src = thumbnailUrl(scene);

  byId('scene-title').textContent = name;
  byId('scene-author').textContent = byline(scene, t);
  const description = byId('scene-description');
  description.textContent = text(scene.description);
  description.hidden = !description.textContent;

  const version = finiteNumber(scene.version);
  fact('published', format.date(scene.publishedAt));
  fact('version', version === null ? '' : String(version));
  fact('size', format.size(scene.size));
  fact('requires', text(scene.minApp) ? t('detail.requires_value', { version: text(scene.minApp) }) : '');
  fact('remixes', scene.remixable === false ? t('detail.remixes_no') : t('detail.remixes_yes'));
  const remixOf = typeof scene.remixOf === 'string' || typeof scene.remixOf === 'number' ? String(scene.remixOf) : '';
  if (remixOf) {
    const row = part(article, '[data-fact="remix-of"]');
    part<HTMLAnchorElement>(row, 'a').href = sceneHref(remixOf);
    row.hidden = false;
  }

  setUpDownload(scene);
  article.hidden = false;
  byId('scene-title').focus({ preventScroll: true });
}

/** Fills one row of the facts list, or leaves it hidden when there's nothing to say. */
function fact(name: string, value: string): void {
  const row = part(article, `[data-fact="${name}"]`);
  part(row, 'dd').textContent = value;
  row.hidden = !value;
}

function setUpDownload(scene: Scene): void {
  const button = byId<HTMLButtonElement>('download');
  const message = byId('download-message');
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
      message.replaceChildren(h('div', { class: 'state state-error' }, h('p', null, t(failureKey(error)))));
    } finally {
      button.disabled = false;
    }
  });
}
