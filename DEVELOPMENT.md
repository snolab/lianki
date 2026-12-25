# Lianki - Development Guide

This guide is for developers who want to run, modify, or contribute to Lianki.

## Quick start — full local app + QA (no external services)

```bash
bun install
cp .env.local.example .env.local      # defaults work out of the box
bun run dev:db                        # terminal 1 — local MongoDB replica set (:27018)
bun run dev                           # terminal 2 — Next.js (:3000)
```

Open http://localhost:3000 → **Sign in** → enter any email + password →
**Continue** → **Sign in**. In dev, email+password auth is enabled and
auto-creates the account on first sign-in, so you land on the dashboard with no
OAuth, SMTP, or Cloudflare/Turnstile setup. See `.env.local.example` for knobs.

**Why it works with nothing external:**

- **Auth** — production is passwordless (magic link + GitHub/Google). `auth.ts`
  enables email+password **only** when `NODE_ENV !== production` **and**
  `DEV_EMAIL_PASSWORD_AUTH=1`, so it can never be on in the deployed app.
- **Database** — `bun run dev:db` runs a single-node **replica set** via
  `mongodb-memory-server` (a replica set is required: better-auth uses
  transactions). It matches the example `MONGODB_URI` (`...?replicaSet=rs0`).
- **Turnstile** — only the magic-link button uses it; the dev password path
  does not, so no CAPTCHA is needed.

### QA the full user flow locally

With both servers running:

```bash
bun run qa:api    # authed API flow: signup, add/review(×4)/due/next-url,
                  # HLC 409 conflict, roadmap save + progress, prefs, export,
                  # speed-markers, token, delete, auth guard. 30 checks.
bun run qa:ui     # browser flow: sign-in form → password → dashboard → roadmap.
```

Both target `http://localhost:3000` (override with `QA_BASE`) and use throwaway
`qa+<timestamp>@lianki.test` accounts. The API script sends an `Origin` header
(better-auth rejects writes without a trusted origin — browsers send it
automatically).

### Silent QA (owner rule, 2026-10-31)

QA may run at any hour, but the Mac must not make a sound:

- Every Playwright launch goes through `scripts/qa/silent.mjs` (`launchSilent`,
  `newSilentContext`, `launchPersistentSilent`). Chromium gets `--mute-audio`,
  and every engine gets an init script that mutes media elements, zeroes Web
  Audio and stubs `speechSynthesis`.
  `unit/qa-silent.test.ts` fails on a launcher that skips it.
- That layer is all there is: QA never touches the Mac's mute or volume (owner,
  2026-11-06). `bun run qa:all` starts with `scripts/qa/qa-audio-free.mjs`, which
  proves the layer in each engine without being able to make a sound itself:
  frames of every kind, popups, `new Audio()`, `<audio autoplay>`, Web Audio,
  worklets, `speechSynthesis`, workers. `unit/qa-silent.test.ts` fails on a
  mute or volume call, or a speech or playback command, anywhere in `scripts/`,
  `tests/`, `unit/` or the hooks.
- Launches are always headless, and Chromium always gets a fake capture device,
  so no run can reach the real microphone.

### QA the **deployed D1/Workers path** — `bun run qa:all`

`bun run dev` runs the MongoDB backend. The deployed Worker runs `DB_BACKEND=d1`
(better-auth **and** app data both on Cloudflare D1). To test that real path
locally — no MongoDB, no cloud — one command does everything:

```bash
bun run qa:all                 # build + migrate + serve + 4 suites
bun run qa:all -- --no-build   # reuse the last .open-next build (fast iterate)
bun run qa:all -- --keep       # leave `wrangler dev` up after the suites
```

It (1) builds the OpenNext Worker (`CF_BUILD=1 DB_BACKEND=d1`), (2) applies
`db/migrations/*.sql` to the **local** Miniflare D1 (`wrangler d1 migrations
apply lianki --local`), (3) boots `wrangler dev` on `:3000` (matching
`auth.ts` `trustedOrigins`), then runs all four layers against the live Worker —
**API** (`qa-api`), **UI** (`qa-ui`), **sync** (`db-sync-matrix`), **userscript**
(`userscript-guest`) — and tears the server down. Non-zero exit on any failure.

Local Worker secrets come from `.dev.vars` (gitignored; auto-created from
`.dev.vars.example` on first run). It sets `NODE_ENV=development` so the dev
email+password gate is on — the deployed Worker never sees this file, so
production stays passwordless.

Prereqs: `bun install`, Playwright chromium (`bunx playwright install chromium`),
and **Node ≥ 22.12** (older Node mishandles `node:sqlite` null rows).

Temporary MongoDB instances use the tracked
`mongodb-memory-server-core@11.1.0` patch in `patches/`: probe a port on
`127.0.0.1`, matching the default MongoDB bind, and finish closing the probe
before returning it. Under Bun on macOS, a default IPv6 probe can accept a
port that is already occupied on IPv4, causing an unrelated Mongo test to
fail during startup. `unit/mongo-port-probe.test.ts` reproduces the conflict
with owned loopback sockets and checks immediate reuse of a released port.

If `node` on your PATH is really Bun (e.g. a `node → bun` symlink), wrangler
runs under Bun. Miniflare 5 (wrangler ≥ 4.148) routes its control requests to
the dev proxy through an undici `dispatcher`, which Bun's `fetch` ignores, so
`http://dummy/cdn-cgi/ProxyWorker/play` fails with `ENOTFOUND dummy`, the proxy
stays paused, and every request to `wrangler dev` hangs after "Ready on".
`patches/miniflare@*.patch` (applied by `bun install`) rewrites the origin up
front under Bun. When wrangler is bumped, regenerate it with
`bun patch miniflare@<ver>`, or drop it once upstream handles Bun.

### Long-session soaks (leaks, slowdowns)

```bash
QA_BASE=http://localhost:<port> bun scripts/qa/words-soak.mjs   # /words, 16 min (SOAK_MIN)
bun scripts/dev/debug-chat-soak.mjs                              # the chat widget on /harness, 10 min
```

Both run an iPhone-sized, muted Chromium (`--mute-audio`; word clips are a
stubbed silent WAV, the mic is Chromium's fake device) and print one row a
minute after a forced GC: JS heap, CDP `Nodes` / `JSEventListeners`, the DOM
count, live objects by prototype (`HTMLAudioElement`, `GainNode`,
`AudioContext`, `MediaStream`, sockets, observers), and pending timers and
frames. A column that climbs every minute is a leak. `words-soak` signs up a
throwaway `qa+soak…@lianki.test` account, so point it at `wrangler dev` or
`bun run dev`, never production. `SOAK_CPU=4` throttles the CPU for
phone-like scroll costs (`scrollScriptMs` = main-thread script per one-row
scroll step).

## Tech Stack

- **Framework**: Next.js 16 with App Router (Turbopack)
- **Language**: TypeScript
- **Database**: MongoDB with NextAuth adapter
- **Authentication**: NextAuth.js v5 (Email, GitHub, Google)
- **UI**: Tailwind CSS
- **FSRS Algorithm**: ts-fsrs
- **Runtime**: Bun (package manager)
- **Linting**: oxlint
- **Formatting**: oxfmt

## Prerequisites

- Bun (runs everything locally — see "Bun and Node" below)
- Node.js only where that section lists it (≥ 22.12 for the CI deploy; the npm CLI supports ≥ 18)
- MongoDB instance (local or cloud)
- (Optional) Resend API key for magic-link email
- (Optional) GitHub/Google OAuth credentials
- (Optional) OpenAI API key for blog auto-translation

## Bun and Node

Bun runs the toolchain (owner, 2026-11-03: no Node-based tooling; native TS
tools). Typecheck is tsrs (oxc-project/tsrs, the Rust port of TS 7; owner,
2026-11-16), run by `scripts/typecheck.ts`, which falls back to tsc 7 (the
`typescript-7` alias) only when tsrs itself crashes, never on a type error. Lint and format are
oxlint and oxfmt, unit tests are `bun test`. Our own scripts run on Bun:
`dev:db`, every `qa:*` script and the suites `qa:all` spawns, `test:e2e`,
`scripts/dev/*-qa.mjs` and the soaks (`#!/usr/bin/env bun`), the userscript
and extension builds, `prepare` (husky), Storybook and the userscript Vite dev
server (`bunx --bun …`), `scripts/ci/slack-alert.sh`. Write new scripts as
`bun <file>`, never `node <file>`, and call tools with `bunx`, not `npx`.

`bunx <tool>` honours a tool's `#!/usr/bin/env node` shebang. On the owner's
Mac `node` is a symlink to Bun, so locally those tools run on Bun too (hence
`patches/miniflare@*.patch`); where a real Node is on the PATH (CI) they run
on Node. Kept on Node, one reason each:

| Kept on Node                                                                          | Why                                                                                                                                                                |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `deploy-worker.yml` `setup-node` 22 (OpenNext build, `wrangler deploy`)               | The production deploy stays on wrangler's and OpenNext's supported runtime (Node ≥ 22); Bun needs our miniflare patch.                                             |
| `nightly-qa.yml` (the Playwright image's Node 24)                                     | The image ships it, so there wrangler, OpenNext and the `playwright test` suites run on Node; the `qa-*.mjs` suites run on Bun.                                    |
| `next dev` / `next build` / `opennextjs-cloudflare` (node shebangs)                   | Next and OpenNext support Node only; locally they run on Bun through the `node → bun` symlink.                                                                     |
| `playwright test` (`test`, `test:sync`, `test:ext`, qa:all's spec suites)             | The test runner does not support Bun officially; library-only suites (`qa-*.mjs`, `test:e2e`) run on Bun.                                                          |
| `packages/lianki-cli` (`#!/usr/bin/env node`, `engines.node >=18`), `publish-cli.yml` | The published `lianki` CLI: `npx lianki` users may have only Node, so it stays Node ≥ 18 compatible and is smoke-tested and published with npm.                    |
| `migrate-mongo-to-d1.yml` (`tsx`)                                                     | Bun's TLS mishandled SNI to MongoDB Atlas. The one-off Mongo → D1 migration (done 2026-10-06), kept for a rollback re-run.                                         |
| `docker-compose.yml` (`node` image)                                                   | Legacy and unused; its note says the Bun image broke Next's Edge VM.                                                                                               |
| `typescript` (tsc) devDependency                                                      | Stays on 5.x and is not called by us (tsrs typechecks), but Next requires it when `tsconfig.json` exists, and intlayer (`zod-to-ts`) and others peer-depend on it. |
| root `engines.node >=22.12`, `.nvmrc`                                                 | For the Node pieces above (wrangler; `node:sqlite` null rows).                                                                                                     |
| `.husky/pre-commit` `bunx lint-staged`                                                | lint-staged and secretlint have node shebangs; `bunx --bun lint-staged` works (checked 2026-11-04) — switch it when the hook is next edited.                       |

## Getting Started

### 1. Clone the repository

```bash
git clone https://github.com/snolab/lianki
cd lianki
```

### 2. Install dependencies

```bash
bun install
# or
npm install
```

### 3. Set up environment variables

Copy the example environment file and configure it:

```bash
cp .env.example .env
```

Edit `.env` and fill in your values:

```env
# Required
MONGODB_URI=mongodb://localhost:27017/lianki
AUTH_SECRET=<generate with: openssl rand -base64 32>

# Optional - Email Authentication
RESEND_API_KEY=re_...            # magic-link email (Resend HTTP API)
EMAIL_FROM=noreply@yourdomain.com

# Optional - OAuth Providers
AUTH_GITHUB_ID=your-github-client-id
AUTH_GITHUB_SECRET=your-github-client-secret
AUTH_GOOGLE_ID=your-google-client-id
AUTH_GOOGLE_SECRET=your-google-client-secret

# Optional - Blog Auto-Translation (AI-powered)
OPENAI_API_KEY=your-openai-api-key
GITHUB_INTL_TOKEN=your-github-token-for-auto-commits
```

### 4. Run the development server

```bash
bun dev
# or
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

## Development Commands

### Code Quality

```bash
# Run linting and formatting
bun fix

# Run linting only
bun lint

# Run type checking
bun type-check

# Build for production
bun build
```

### Git Hooks

The project uses Husky, split by speed:

**`pre-commit`** (seconds, staged files only — `.lintstagedrc.mjs`,
`scripts/pre-commit.ts`):

- secretlint on every staged file
- oxlint `--fix` + oxfmt on staged JS/TS outside `packages/` (lint-staged
  re-stages the fixes; an error oxlint cannot fix fails the commit)
- Only when their inputs are staged (`scripts/pre-commit-plan.ts`): builds the
  userscript from `src/lianki.user.ts`, validates the `@version` bump and syncs
  `lianki.meta.js` + `lib/userscript-version.ts`; regenerates
  `lib/state-tree.generated.ts` from `docs/state-tree.md` and
  `lib/blog.corpus.json` from `blog/`

**`pre-push`** (before sharing, cheapest first):

- `bun run lint` (whole repo, check-only), typecheck, then only the unit tests
  that reach the change (`bun scripts/gate/affected.ts unit`)
- then only the qa:all suites the change reaches (`bun scripts/gate/affected.ts
qa`, which runs `qa-all.mjs --suites=…`, or nothing). A change to the
  toolchain, test setup or shared core runs the full unit suite with coverage
  and the full qa:all; `LIANKI_GATE_FULL=1` forces it. CI runs everything
  ([docs/shipping.md](docs/shipping.md), "Only what changed").
- only qa:all's time-sensitive suites wait, for load-based admission to a
  machine-wide gate; everything else starts at once
  ([docs/shipping.md](docs/shipping.md), "Admission by load")

Never use `--no-verify` (AGENTS.md hard rule) — it skips the userscript meta
sync and secret scan on commit, and every local gate on push.

## Project Structure

```
├── app/
│   ├── page.tsx              # Landing page
│   ├── list/                 # Note listing app
│   ├── fsrs.ts               # Core FSRS handler logic
│   ├── db.ts                 # MongoDB client setup
│   ├── api/
│   │   ├── fsrs/             # FSRS API endpoints
│   │   ├── auth/             # NextAuth routes
│   │   ├── translate/        # Blog translation API
│   │   └── ...
│   ├── [locale]/blog/        # Multilingual blog
│   └── [routes]/             # Other page routes
├── blog/
│   ├── en/                   # English blog posts
│   ├── zh/                   # Chinese blog posts (zh/cn)
│   └── AGENTS.md             # Blog guidelines
├── auth.ts                   # NextAuth configuration
├── auth.config.ts            # Auth providers config
├── public/
│   ├── lianki.user.js        # Tampermonkey userscript
│   └── lianki.meta.js        # Auto-synced metadata file
├── packages/
│   └── pardon-could-you-say-it-again/  # Git submodule
├── .husky/
│   └── pre-commit            # Pre-commit hook
└── .env.example              # Environment variables template
```

## API Routes

### FSRS Routes (`/api/fsrs/*`)

- `GET /api/fsrs/next` - Redirect to next due card
- `GET /api/fsrs/next-url` - Get next due card URL (JSON)
- `GET /api/fsrs/all` - Open all due cards
- `GET /api/fsrs/add-card?url=<url>&title=<title>` - Add new card
- `GET /api/fsrs/options?id=<id>` - Get review options for card
- `GET /api/fsrs/review/:rating?id=<id>` - Submit review (returns nextUrl)
- `GET /api/fsrs/delete?id=<id>` - Delete card (returns nextUrl)
- `PATCH /api/fsrs/update-url` - Update card URL

### Other Routes

- `/api/auth/*` - NextAuth authentication routes
- `/api/translate` - Blog post translation (OpenAI GPT-4o)
- `/next` - Redirects to `/api/fsrs/next`

## Deployment

### Vercel (Recommended)

The project is configured for Vercel deployment:

1. Push your code to GitHub
2. Import the project in Vercel
3. Add environment variables in Vercel dashboard:
   - `MONGODB_URI`
   - `AUTH_SECRET`
   - `AUTH_GITHUB_ID` / `AUTH_GITHUB_SECRET`
   - `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET`
   - `RESEND_API_KEY` / `EMAIL_FROM`
   - `OPENAI_API_KEY`
   - `GITHUB_INTL_TOKEN`
4. Deploy

**Production**: https://lianki.com (deploys from `main` after CI passes, docs/shipping.md)

### Docker

```bash
docker-compose up
```

## Userscript Development

Source of truth is `src/lianki.user.ts`; `public/lianki.user.js` is the built
release artifact (`bun run build:userscript`).

### Dev loader — install once, stop reinstalling

Editing the userscript normally means rebuilding and reinstalling on every
change. `public/loader.user.js` removes that loop: install it once, then run

```bash
bun run dev:userscript        # vite on :3002, serves the full build at /lianki.user.js
```

Every page load fetches the current build, so save + reload is the whole cycle.
**Disable the production Lianki script while the loader is enabled**, or both
run on each page and each registers its own handlers.

Two sources, switched from the userscript-manager menu
("Lianki dev: set dev server origin"):

| Source | Origin                             | Use when                               |
| ------ | ---------------------------------- | -------------------------------------- |
| local  | `http://localhost:3002` (default)  | developing on this machine             |
| tunnel | `https://<name>.trycloudflare.com` | testing on a phone against your laptop |

The tunnel case is why `vite.config.userscript.ts` sets
`allowedHosts: [".trycloudflare.com"]`. A tunnel host on another domain will
ask for connect permission once.

The loader is hand-written rather than built from `src/` — it has no
dependencies, and a second build target would complicate the pre-commit hook.
Nothing typechecks it, so `unit/userscript-loader.test.ts` executes it against
stubbed GM APIs instead of only reading it as text.

### Push loader — the build comes to the browser

`bun run dev:loader` goes further: it bundles, watches, exposes itself over a
Cloudflare tunnel, and **pushes** each new build to every attached browser over a
long poll — so a phone on mobile data reloads nothing and still runs your last
save. It also collects the userscript's errors back into your terminal.

```bash
bun run dev:loader                              # quick tunnel, bundle talks to lianki.com
bun run dev:loader --app http://localhost:3000  # ...talks to your local Next dev server
bun run dev:loader --origin https://dev.lianki.com   # you run a named tunnel yourself
bun run dev:loader --no-tunnel                  # localhost only
```

Install the link it prints once. Requires `cloudflared` on PATH. Design notes,
the endpoint contract, and the eval/Trusted Types/CSP rules that make it work on
YouTube and friends: **[docs/dev-userscript-loader.md](docs/dev-userscript-loader.md)**.

### Live dev server (tunnel / monkey)

A second, independent take on the same problem — kept because it covers the
phone-over-a-tunnel and HMR cases the loader above does not:

```bash
bun run dev:userscript:tunnel   # + a public https://<random>.trycloudflare.com URL
bun run dev:userscript:monkey   # vite-plugin-monkey HMR instead (see below)
```

Install the printed `…/loader.user.js` **once**. From then on every edit to
`src/` or `packages/core/src/` reloads in the browser within a few hundred ms —
no reinstall. **Disable the released Lianki script while the dev one is
installed**, or both run and fight over the same GM storage keys.

The tunnel is public and unauthenticated for as long as the process runs, and
the hostname changes on every restart (quick tunnels are ephemeral).

**Two modes, because neither covers everything:**

|                           | default (`loader`)                                                                                  | `--monkey`                                              |
| ------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| How code reaches the page | installed shim fetches the bundle over `GM_xmlhttpRequest` and `eval`s it in the userscript sandbox | vite-plugin-monkey injects `<script src>` into the page |
| Reload granularity        | whole script                                                                                        | per-module HMR                                          |
| Works on YouTube          | **yes**                                                                                             | **no** — see below                                      |
| GM\_\* APIs               | the real ones                                                                                       | shims mounted on `window` via `mountGmApi`              |

`--monkey` is the nicer feedback loop, but the page's CSP gets a veto over an
injected `<script src>`. YouTube sends `script-src` with an explicit host
allowlist (no wildcard) plus `'strict-dynamic'`, so a tunnel-hosted module is
refused outright — which rules the mode out for the main thing this script
targets. The default mode never enters the page's script context, so CSP has
nothing to say about it, and it exercises the real GM APIs rather than shims.

Reloading works at all because the script is built for it: `main()` returns an
AbortController-backed unload fn and the entry calls `globalThis.unload_Lianki?.()`
before starting, so re-evaluating the bundle tears the previous instance down.

Both modes parse the `==UserScript==` header out of `src/lianki.user.ts` rather
than re-declaring it (`scripts/userscript-meta.ts`), so `@match`/`@grant`/
`@connect` can't drift from the released script. `@downloadURL`/`@updateURL` are
stripped so Tampermonkey can't quietly replace the script under test with
production.

Neither mode writes to `public/` — the release path is `build:userscript` alone,
because the pre-commit hook, the version-bump check, and
`unit/normalizeUrl-userscript-drift.test.ts` all read that exact file.

### Watch-time tracking

The userscript records active listening time per video (`packages/core/src/watchStats.ts`),
synced to `/api/fsrs/watch` and surfaced at `/[locale]/stats`.

Two properties worth knowing before changing it:

- **The stored shape is a grow-only CRDT keyed by device id.** Every field merges
  monotonically (max / bitwise-OR / min-for-`first`), which makes re-POSTing a
  payload idempotent and lets two devices merge without coordination. A running
  total would break the first; last-writer-wins would break the second.
- **Two clocks are kept.** `wall` is real seconds; `media` is seconds of content.
  At 1.5× an hour of content costs 40 minutes of wall — and this app ships speed
  controls, so reporting one number would be a lie in one direction or the other.

Time only accrues while the media is playing, audible, on-screen, and not a
YouTube ad. Gaps over 2 s are dropped rather than counted, so it under-reports
rather than inventing hours.

**Privacy:** see `packages/ext/README.md` — the MV3 content script matches
`*://*/*`, so the store listing needs an accurate disclosure before release.

### Version Bumping Rules

- The pre-commit hook checks if `lianki.user.js` was modified
- If modified, you MUST bump the `@version` field
- The metadata file `lianki.meta.js` is auto-synced from the userscript header

**Key Features:**

- Inline review UI without page navigation
- Keyboard shortcuts (1-4 for ratings, 5 for delete)
- Alt+F to add current page
- Alt+Shift+V to bulk add URLs
- Media keys for video speed control (via pardon)
- Automatic URL normalization and redirect detection
- Browser prefetch for next card

## Blog System

Blog posts live in `blog/en/` and `blog/zh/` (or `blog/cn/`).

**File Naming:** `YYYY-MM-DD-slug.md`

**Frontmatter:**

```markdown
---
title: "Post Title"
date: YYYY-MM-DD
tags: [tag1, tag2]
summary: "One sentence description."
---
```

**Auto-Translation:**

- Powered by Workers AI (`textModelHq`, see [docs/workers-ai.md](docs/workers-ai.md))
- Streaming translation UI in `/[locale]/blog` pages, for signed-in users;
  signed-out visitors see the English post with a notice
- Each finished translation is committed, with `lib/blog.corpus.json`, to one
  review PR on branch `translations/auto` (`lib/translation-pr.ts`). It needs
  `GITHUB_INTL_TOKEN` on the Worker (fine-grained, `snolab/lianki`, Contents +
  Pull requests read/write): `bunx wrangler secret put GITHUB_INTL_TOKEN --name lianki`.
  A person merges the PR; translations go live with the next deploy.

## Contributing

Contributions are welcome! Please:

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Make your changes
4. Run `bun fix` to format and lint
5. Commit your changes (pre-commit hook will run automatically)
6. Push to your fork
7. Open a Pull Request

## License

MIT

## Author

snomiao <snomiao@gmail.com>
