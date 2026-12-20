// Astro configuration of the Workshop website. Static output: every page is plain HTML, CSS and
// JavaScript files, and all data comes from the Workshop API in the browser.
//
// Where it's published and where the API lives can be changed without touching code, with
// environment variables (see README.md):
//   SITE_URL         origin the site is served from   (default https://aleixferre.github.io)
//   BASE_PATH        folder inside that origin         (default /MatteStudio-Web; "/" or empty for a domain
//                    of its own). The Pages workflow sets both from what GitHub Pages says.
//   PUBLIC_API_BASE  the Workshop API                  (default below: the only place it's written)

import { defineConfig, envField } from 'astro/config';
import { DEFAULT_LOCALE, LOCALES } from './src/i18n/locales';

const env = process.env;

export default defineConfig({
  site: env.SITE_URL || 'https://aleixferre.github.io',
  base: env.BASE_PATH === undefined ? '/MatteStudio-Web' : env.BASE_PATH || '/',
  output: 'static',
  trailingSlash: 'always',

  i18n: {
    locales: [...LOCALES],
    defaultLocale: DEFAULT_LOCALE,
    // Every language has its own folder (/en/, /es/…). The root page (src/pages/index.astro) picks one
    // from the browser's languages, so English and Spanish visitors both land in their own language.
    routing: { prefixDefaultLocale: true, redirectToDefaultLocale: false },
  },

  env: {
    schema: {
      PUBLIC_API_BASE: envField.string({
        context: 'client',
        access: 'public',
        url: true,
        default: 'https://mattestudio-api-production.up.railway.app',
      }),
    },
  },

  build: {
    // The Content-Security-Policy only allows files from this site: no inline <style>…
    inlineStylesheets: 'never',
  },
  vite: {
    // …and no inline <script> (Astro inlines small scripts below this limit; 0 turns that off).
    build: { assetsInlineLimit: 0 },
  },

  devToolbar: { enabled: false },
});
