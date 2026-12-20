// Interface texts. One file per language in ./locales; English is the source and the fallback.
// The language comes from ?lang= in the address, otherwise from the browser's languages. Nothing is
// stored in the browser: switching language is a link to the same page with another ?lang=.
//
// To add a language: copy locales/en.js, translate it, import it below and add it to LANGUAGES.

import en from './locales/en.js';
import es from './locales/es.js';

const LANGUAGES = { en, es }; // code (as in the app: en, es, pt-BR, zh-Hans) -> texts
const FALLBACK = 'en';

function pick() {
  const asked = new URLSearchParams(location.search).get('lang');
  if (asked && LANGUAGES[asked]) return asked;
  for (const tag of navigator.languages || [navigator.language || '']) {
    const lower = tag.toLowerCase();
    const exact = Object.keys(LANGUAGES).find((code) => code.toLowerCase() === lower);
    if (exact) return exact;
    const base = Object.keys(LANGUAGES).find((code) => code.split('-')[0].toLowerCase() === lower.split('-')[0]);
    if (base) return base;
  }
  return FALLBACK;
}

export const lang = pick();
const texts = LANGUAGES[lang];

/** Text for `key`, with {name} placeholders filled from `vars`. Always plain text, never HTML. */
export function t(key, vars) {
  let text = texts[key] ?? en[key] ?? key;
  if (vars) text = text.replace(/\{(\w+)\}/g, (all, name) => (name in vars ? String(vars[name]) : all));
  return text;
}

/** Fills the static page: data-i18n="key" sets the text, data-i18n-attr="attr:key; attr:key" sets attributes. */
export function translatePage(root = document) {
  document.documentElement.lang = lang;
  for (const node of root.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of root.querySelectorAll('[data-i18n-attr]')) {
    for (const pair of node.dataset.i18nAttr.split(';')) {
      const [attr, key] = pair.split(':').map((part) => part.trim());
      if (attr && key) node.setAttribute(attr, t(key));
    }
  }
  const title = document.querySelector('title[data-i18n-title]');
  if (title) document.title = t(title.dataset.i18nTitle);
}

/** Fills a <nav> with one link per language (the current one marked with aria-current). */
export function languageLinks(nav) {
  nav.replaceChildren();
  for (const [code, dict] of Object.entries(LANGUAGES)) {
    const url = new URL(location.href);
    url.searchParams.set('lang', code);
    const link = document.createElement('a');
    link.href = url.pathname + url.search + url.hash;
    link.lang = code;
    link.hreflang = code;
    link.textContent = dict['language.name'];
    if (code === lang) link.setAttribute('aria-current', 'true');
    nav.append(link);
  }
}

export function formatDate(iso) {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(date);
}

export function formatTime(date) {
  return new Intl.DateTimeFormat(lang, { timeStyle: 'short' }).format(date);
}

export function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  const kb = bytes / 1024;
  return t('size.kb', { n: new Intl.NumberFormat(lang, { maximumFractionDigits: kb < 10 ? 1 : 0 }).format(kb) });
}

export function formatNumber(n) {
  return new Intl.NumberFormat(lang).format(n);
}
