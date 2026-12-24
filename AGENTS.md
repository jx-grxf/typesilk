# typesilk

A typing test for the browser, live at typesilk.com. TypeScript and Vite without a UI framework; a Cloudflare Worker
(Hono, D1, Durable Objects) handles accounts, leaderboards and races. Code, UI and commits are in English, legal and
landing pages also in German.

## Commands

Tests need Node 22.13 or newer (`node:sqlite`).

```bash
npm ci
npm run dev                          # the front end; there is no worker behind it
npx vitest run src/spring.test.ts    # one test file
npm run lint                         # Biome; `npm run format` fixes formatting
npm test                             # all unit and worker tests, a few seconds
npm run build                        # type check of src and worker, then the Vite build
npm run test:e2e                     # Playwright in Chromium and WebKit against the build
```

Run lint, test and build before a PR, and the e2e tests when layout, styles or key handling changed. They need
`npx playwright install chromium webkit` once. CI runs them in Chromium only, so WebKit has to pass locally. For the API, build first and run `npx wrangler dev`; the README lists the
local setup.

## Map

| Path | Contents |
|---|---|
| `src/main.ts`, `src/session.ts` | the app and a typing run |
| `src/stage.ts`, `src/spring.ts` | words, caret and motion |
| `src/profile*.ts` | local profile, sync between devices, `/me` |
| `src/daily.ts`, `src/ranked.ts`, `src/replay.ts`, `src/race-protocol.ts` | shared by browser and worker |
| `src/race/` | the race page |
| `worker/index.ts` | all routes; one file per area next to it, tests in `worker/test/` |
| `migrations/` | D1 schema; the worker tests run against these files |
| `vite.config.ts` | page list and the `<!-- shell:... -->` markers that fill nav, icons and footer |

[DESIGN.md](DESIGN.md) is binding for anything visible. `/design` shows every component in every theme.

## Rules that are easy to break

- **A keypress must not read layout.** Letter positions are measured once per word; after that only transforms move
  (`src/stage.ts`).
- **Browser and server must produce the same words.** The server rebuilds the text from the seed and replays the
  keystrokes. Changing `mulberry32`, `createWordSource`, `dailyWords` or the order of a word list changes the current
  daily and rejects runs that are under way.
- **The admin page has no HTML file.** `dist/admin.html` would be public. The worker serves it behind its own checks, and
  everyone else gets the normal 404.
- **Routes match the raw path**, never a decoded one. The admin gate runs before every other route.
- **A path the worker should answer** also has to be in `run_worker_first` in `wrangler.jsonc`; otherwise the static 404
  comes back.
- **A new page** needs an entry in `vite.config.ts`, `ROUTES` in `src/closest-route.ts` and `public/sitemap.xml`, and
  usually `public/llms.txt`.
- **The service worker** precaches a fixed list. One missing file there makes the whole install fail.
- **Privacy texts are promises.** If stored or shared data changes, update `privacy.html` and `datenschutz.html`
  together. The same goes for `terms.html` and `nutzungsbedingungen.html`.

## Deploying

- A push to `main` deploys to production. Other branches only upload a version that gets no traffic.
- Migrations are not applied by the deploy. They have to run on the remote database before the merge
  (`npx wrangler d1 migrations apply typesilk --remote`), so a PR with a migration says so in its description.
- Never edit a migration that is on `main`; add a new one.
- Merges, `npm run deploy` and remote migrations are up to the maintainer.
