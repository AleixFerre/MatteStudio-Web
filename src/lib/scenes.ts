// Helpers to show what the API says about scenes, shared by the gallery, scene and admin scripts.

import { PAGE_SIZE, type ApiError } from './api';
import type { Translate } from './i18n';

/** An API string as plain text (anything that isn't a string is ignored). */
export function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function title(scene: { title?: unknown }, t: Translate): string {
  return text(scene.title) || t('scene.untitled');
}

/** The author's name: `author` is { id, name }, or null when the account was deleted. */
export function authorName(scene: { author?: unknown }): string {
  const author = scene.author;
  return author && typeof author === 'object' && 'name' in author ? text(author.name) : '';
}

export function byline(scene: { author?: unknown }, t: Translate): string {
  const name = authorName(scene);
  return name ? t('scene.by', { name }) : t('scene.by_unknown');
}

/**
 * The list's items that look like what we expect: objects whose `ids` fields are ids (a number id is
 * turned into a string). Anything else is left out rather than breaking the page.
 */
export function asItems<T>(items: unknown, ids: readonly string[] = ['id']): T[] {
  if (!Array.isArray(items)) return [];
  return items.filter((item): item is T => {
    if (!item || typeof item !== 'object') return false;
    const record = item as Record<string, unknown>;
    return ids.every((field) => {
      if (typeof record[field] === 'number') record[field] = String(record[field]);
      return typeof record[field] === 'string' && record[field] !== '';
    });
  });
}

export function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** How many pages a list of `total` items has, with the page size the API says (`limit`, or ours). */
export function pageCount(total: number, apiLimit: unknown): number {
  const size = finiteNumber(apiLimit);
  return Math.max(1, Math.ceil(total / (size && size > 0 ? size : PAGE_SIZE)));
}

/** A safe file name for a scene: its title in plain ASCII, or its id. */
export function matteFileName(scene: { id: string; title?: unknown }): string {
  const slug = text(scene.title)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 60);
  const safeId = String(scene.id || 'scene').replace(/[^A-Za-z0-9-]/g, '');
  return `${slug || safeId || 'scene'}.matte`;
}

// ---- Links between pages ---------------------------------------------------------------------------
// The layout writes this language's page addresses on <body> (data-gallery, data-scene), so the scripts
// don't need to know the base path or the language folder.

function pageUrl(name: 'gallery' | 'scene'): string {
  return document.body.dataset[name] ?? './';
}

/** The page of one scene: …/scene/?id=<id>. */
export function sceneHref(id: string): string {
  return `${pageUrl('scene')}?id=${encodeURIComponent(id)}`;
}

/** The gallery with a search and a page: …/?q=<text>&page=<n>. */
export function galleryHref({ q = '', page = 1 }: { q?: string; page?: number } = {}): string {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (page > 1) params.set('page', String(page));
  const query = params.toString();
  return pageUrl('gallery') + (query ? `?${query}` : '');
}

/** "asleep", "offline" or anything else, for the visitor-facing error texts. */
export function failureKey(error: unknown): 'state.asleep' | 'state.offline' | 'state.error' {
  const code = (error as Partial<ApiError> | null)?.code;
  if (code === 'offline') return 'state.offline';
  if (code === 'asleep') return 'state.asleep';
  return 'state.error';
}
