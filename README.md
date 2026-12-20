# Matte Studio Workshop website

The public gallery of community scenes and the admin review panel of [Matte Studio](https://github.com/AleixFerre/MatteStudio).
It talks to the Workshop API (private repository `MatteStudio-API`). Built with [Astro](https://astro.build) and
published by [`.github/workflows/pages.yml`](.github/workflows/pages.yml) on every push to `main`.

**Hosting:** this repository is private, and GitHub Pages only serves private repositories on paid plans (Pro, Team
or Enterprise). On a free account, either make the repository public or publish `dist/` on any other static host
(see [Another host](#another-host)).

Static site: Astro builds plain HTML, CSS and JavaScript at build time, and the pages load everything else from
the API in the browser. No UI framework: Astro components for the markup, small TypeScript modules for the rest.

| Address | What it does |
|---|---|
| `/` | Sends the visitor to their language (`/en/`, `/es/`) from the browser's languages, or English. |
| `/<lang>/` | Gallery: search and pages (`?q=…&page=…`). |
| `/<lang>/scene/?id=<id>` | One scene, with the download. |
| `/<lang>/admin/` | Admin: sign in, queue of pending scenes (validation report, download, accept, reject), reports, published scenes (withdraw). Not linked from the gallery and marked `noindex`. |

Scene ids only exist in the API, so there is one static scene page that reads the id from `?id=`: it works on
any static host, without rewrites, and back/forward, reloading and sharing a link behave like on any website.
Searching and turning pages are links too (`?q=`, `&page=`). Old addresses of the first version (`#/scene/<id>`,
`#/?q=`, `?lang=`) are forwarded to the new ones.

Authors don't sign in here: they publish from the app. The site stores nothing in the browser (no cookies,
no storage); the admin session token lives only in a variable of `src/scripts/admin.ts`, so reloading the tab
signs out.

## Code

- `astro.config.ts`: the API address (`PUBLIC_API_BASE`, the only place it's written), where the site is
  published (`site`, `base`) and the languages (from `src/i18n/locales.ts`).
- `src/layouts/Base.astro`: the frame of every page: header, language links, footer and the
  Content-Security-Policy (built from the API address, so it never goes out of step).
- `src/pages/`: `index.astro` (language choice), `[locale]/index.astro` (gallery), `[locale]/scene/`,
  `[locale]/admin/`, `404.astro`. They render the texts and `<template>`s; the scripts fill them.
- `src/scripts/`: the code of each page (`gallery.ts`, `scene.ts`, `admin.ts`, `choose-language.ts`,
  `language-links.ts`). API text is always set as text (`textContent`), never as HTML.
- `src/lib/api.ts`: every API call. It waits quietly while Railway wakes the API up: on 502/503/504, a network
  error or a timeout (Railway's proxy answers without CORS headers, which the browser reports as a network
  error) it tries again after 0.5, 1, 2, 4 and then 5 s (or what `Retry-After` says) for up to 45 s, showing
  "Waking up the Workshop…", like `Assets/Shared/Scripts/MatteStudioApi.cs`.
- `src/lib/`: also `i18n.ts` (texts and formats), `scenes.ts` (shared helpers), `dom.ts`, `paths.ts`.
- `src/i18n/`: texts in English (source and fallback) and Spanish. To add a language (the app also has
  `pt-BR` and `zh-Hans`): add its code to `locales.ts`, copy `en.ts` as `<code>.ts` and translate it, and register
  it in `TEXTS` in `src/lib/i18n.ts`. Astro then builds `/<code>/` pages and the language links.
- `src/styles/site.css`: the styles (dark, mint `#8FF0C8` on `#14161B`, colours from the app's menu).
- `public/`: the app icon (`Tools/Icon/MatteStudioIcon.svg`) and the wordmark
  (`Assets/Shared/Resources/MatteStudioWordmark.svg`), copied.

## Security

- **Content-Security-Policy** (a `<meta>` written by `Base.astro` in builds): `script-src 'self'`,
  `style-src 'self'`, images from the site, `blob:` and the API, `connect-src` only the API, no `<base>`, no form
  submissions. Astro is set up so it never inlines scripts or styles (`build.inlineStylesheets: 'never'` and
  `vite.build.assetsInlineLimit: 0`), and the workflow fails if a built page has one. The dev server doesn't
  write the policy (it injects inline styles for hot reload): try it with `bun run preview`.
- No cookies or storage; every call uses `credentials: 'omit'` and `referrerPolicy: 'no-referrer'`.
- The admin page is `noindex, nofollow` and not linked from the public pages; the API checks every admin call.

## Commands

Needs [Bun](https://bun.sh) (the version is in `package.json`, `packageManager`).

```sh
bun install
bun run dev        # http://localhost:4321/MatteStudio-Web/ against the real API
bun run build      # static site in dist/
bun run preview    # serves dist/
bun run check      # astro check (TypeScript, strict)
```

### Try it locally with a fake API

`dev/mock-api.mjs` is a fake Workshop API with the same routes, some scenes, a review queue and reports.
Run it in one terminal and the site in another:

```sh
bun run mock                              # fake API on http://localhost:8787 (admin: admin / admin)
bun run dev:mock                          # the site against it: http://localhost:4321/MatteStudio-Web/
```

To try the production build (with the Content-Security-Policy): `bun run build:mock` and `bun run preview`.

Mock options (`bun dev/mock-api.mjs …`): `--cold 8` answers 503 for 8 s, like the API while it starts;
`--proxy-cold 8` answers 503 without CORS headers, like Railway's proxy while the API sleeps (the browser
sees a network error); `--empty` starts with no published scenes; `--port`. Data lives in memory. `dev/` isn't
published.

## Publishing

`pages.yml` installs with Bun, runs `astro check`, builds and deploys `dist/` with the official Pages actions.
Pull requests only build. One-time setup: Settings > Pages > Build and deployment > Source: **GitHub Actions**.

The build takes the address from GitHub Pages (`https://aleixferre.github.io/MatteStudio-Web/`, or a custom
domain if one is set). To call another API without a commit, add a repository variable `PUBLIC_API_BASE`.

### Another host

Build with the address it will have, and publish `dist/`:

```sh
SITE_URL=https://workshop.example.org BASE_PATH=/ bun run build
```

`PUBLIC_API_BASE` changes the API the same way. Any static host works: there are no server routes. Point its
"not found" page at `404.html`.

## API contract

All JSON; errors are `{ "error": "<code>", "message"?: "<text>" }`. Admin routes take
`Authorization: Bearer <token>`.

| Route | Answer |
|---|---|
| `GET /scenes?q=&page=1&pageSize=24` | `{ items: Scene[], page, pageSize, total }`, newest first; `q` searches title and author |
| `GET /scenes/{id}` | `Scene`, or 404 |
| `GET /scenes/{id}/thumbnail` | PNG 480×270 (`?v=<version>` is only a cache buster) |
| `GET /scenes/{id}/file` | the signed `.matte` |
| `POST /admin/login` `{ user, password }` | `{ token, expiresIn }` (seconds); 401 wrong; 429 locked, with `Retry-After` |
| `GET /admin/scenes?status=pending` | `{ items: PendingScene[] }` |
| `GET /admin/scenes/{id}/file`, `/thumbnail` | the pending `.matte` / its thumbnail |
| `POST /admin/scenes/{id}/accept` · `/reject` · `/withdraw` | 2xx; 404/409 if already handled |
| `GET /admin/reports` | `{ items: Report[] }` |
| `DELETE /admin/reports/{id}` | 2xx (dismiss) |

- `Scene`: `{ id, title, description, authorName (null if the account was deleted), version, remixable,
  remixOf (id or null), catalog, minApp, size (bytes), publishedAt (ISO 8601) }`
- `PendingScene`: the same without `publishedAt`, plus `uploadedAt` and
  `validation: { ok: boolean, messages: string[] }`
- `Report`: `{ id, sceneId, sceneTitle, reason, createdAt }`

CORS: allow the Pages origin (`https://aleixferre.github.io`), methods `GET, POST, DELETE`, headers
`Authorization, Content-Type`, and expose `Retry-After`. No cookies (`credentials: 'omit'`).
