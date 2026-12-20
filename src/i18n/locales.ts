// The site's languages, also read by astro.config.ts. Codes as in the app (en, es, pt-BR, zh-Hans).
// To add one: add its code here, create its texts file next to en.ts and register it in ../lib/i18n.ts.
export const LOCALES = ['en', 'es'] as const;
export const DEFAULT_LOCALE = 'en';

export type Locale = (typeof LOCALES)[number];

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}
