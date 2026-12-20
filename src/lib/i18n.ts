// Interface texts and formats, shared by the pages (at build time) and their scripts (in the browser).
// English is the source and the fallback: a language may leave texts out while it's being translated.

import en, { type TextKey } from '../i18n/en';
import es from '../i18n/es';
import { DEFAULT_LOCALE, LOCALES, isLocale, type Locale } from '../i18n/locales';

export { DEFAULT_LOCALE, LOCALES, isLocale, type Locale, type TextKey };

const TEXTS: Record<Locale, Partial<Record<TextKey, string>>> = { en, es };

export type Vars = Record<string, string | number>;
export type Translate = (key: TextKey, vars?: Vars) => string;

/** t(key, vars) for one language: {name} placeholders are filled from `vars`. Always plain text, never HTML. */
export function translator(locale: Locale): Translate {
  const texts = TEXTS[locale];
  return (key, vars) => {
    const text = texts[key] ?? en[key] ?? key;
    if (!vars) return text;
    return text.replace(/\{(\w+)\}/g, (all, name: string) => (name in vars ? String(vars[name]) : all));
  };
}

/** Each language's name in that language, for the language links. */
export function languageName(locale: Locale): string {
  return TEXTS[locale]['language.name'] ?? locale;
}

/** The language of the page the script runs in (the `lang` of <html>, set by the layout). */
export function pageLocale(): Locale {
  const lang = document.documentElement.lang;
  return isLocale(lang) ? lang : DEFAULT_LOCALE;
}

/** The best of the site's languages for a list of browser languages (navigator.languages), or null. */
export function bestLocale(wanted: readonly string[]): Locale | null {
  for (const tag of wanted) {
    const lower = tag.toLowerCase();
    const exact = LOCALES.find((code) => code.toLowerCase() === lower);
    if (exact) return exact;
    const base = LOCALES.find((code) => code.split('-')[0]!.toLowerCase() === lower.split('-')[0]);
    if (base) return base;
  }
  return null;
}

export interface Formats {
  date(iso: unknown): string;
  time(date: Date): string;
  size(bytes: unknown): string;
  number(n: number): string;
}

export function formats(locale: Locale): Formats {
  const t = translator(locale);
  return {
    date(iso) {
      if (typeof iso !== 'string' || !iso) return '';
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return '';
      return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(date);
    },
    time(date) {
      return new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(date);
    },
    size(bytes) {
      if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
      const kb = bytes / 1024;
      return t('size.kb', { n: new Intl.NumberFormat(locale, { maximumFractionDigits: kb < 10 ? 1 : 0 }).format(kb) });
    },
    number(n) {
      return new Intl.NumberFormat(locale).format(n);
    },
  };
}
