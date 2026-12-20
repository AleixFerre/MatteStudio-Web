# Matte Studio Workshop website

The public gallery of community scenes and the admin review panel of [Matte Studio](https://github.com/AleixFerre/MatteStudio).
It talks to the Workshop API (private repository `MatteStudio-API`). Published by
[`.github/workflows/pages.yml`](.github/workflows/pages.yml) on every push to `main`.

**Hosting:** this repository is private, and GitHub Pages only serves private repositories on paid plans (Pro, Team
or Enterprise). On a free account, either make the repository public or host the folder elsewhere (any static host
works: there is no build step).

Plain HTML, CSS and JavaScript modules: no build step, no dependencies.

| Page | What it does |
|---|---|
| `index.html` | Gallery: search, pages (`#/?q=…&page=…`) and one page per scene (`#/scene/<id>`) with the download. |
| `admin.html` | Admin: sign in, queue of pending scenes (validation report, download, accept, reject), reports, published scenes (withdraw). Not linked from the gallery and marked `noindex`. |

Authors don't sign in here: they publish from the app. The site stores nothing in the browser (no cookies,
no storage); the admin session token lives only in a variable of `js/admin.js`, so reloading the tab signs out.

## Code

- `js/config.js`: the API address, the only place it's written. The Content-Security-Policy `<meta>` in
  both HTML files lists the same origin, so change it there too.
- `js/api.js`: every API call. It waits quietly while Railway wakes the API up (502/503/504, or a network
  error, since Railway's proxy answers without CORS headers), like `Assets/Shared/Scripts/MatteStudioApi.cs`.
- `js/gallery.js`, `js/admin.js`: the two pages. API text is always set as text, never as HTML.
- `js/i18n.js` and `js/locales/*.js`: texts in English (source) and Spanish. The language comes from
  `?lang=` or the browser. To add one (the app also has `pt-BR` and `zh-Hans`), copy `locales/en.js`,
  translate it and register it in `i18n.js`.
- `assets/`: the app icon (`Tools/Icon/MatteStudioIcon.svg`) and the wordmark
  (`Assets/Shared/Resources/MatteStudioWordmark.svg`), copied.

## Try it locally

```sh
node dev/mock-api.mjs            # http://localhost:8787/ and /admin.html (user admin, password admin)
node dev/mock-api.mjs --cold 8   # the API answers 503 for 8 s, like Railway waking up
node dev/mock-api.mjs --empty    # no published scenes
```

The mock serves the site and a fake API with the same routes on one origin (it hands the pages a
`config.js` pointing at itself). `dev/` isn't published.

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
