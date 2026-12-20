// Root page: go to the gallery in the browser's language (or English). Nothing is stored: a visitor who
// prefers another language uses the language links, which point straight at that language's pages.

import { DEFAULT_LOCALE, bestLocale } from '../lib/i18n';

const links = document.querySelectorAll<HTMLAnchorElement>('#choose-links a[data-locale]');
const asked = new URLSearchParams(location.search).get('lang'); // the first version used ?lang=
const locale = bestLocale(asked ? [asked] : []) ?? bestLocale(navigator.languages ?? [navigator.language]) ?? DEFAULT_LOCALE;
const link = [...links].find((a) => a.dataset.locale === locale);
if (link) location.replace(link.pathname + location.hash);
