# Hot-loading the debug chat widget

See a change to the debug chat box (`packages/debug-chat/src/DebugChat.tsx`) live on
the owner's phone, seconds after saving and without merge or deploy. The page
stays on lianki.com, so the debug socket, the chat history and the owner's
data all keep working. Only the widget module comes from your machine.

## Naming

**User-facing name: Learning Partner / 学习伙伴; internal: debug.** Users never
see the word "debug": the menu badge, the /words badge, toasts, the chat's
aria-labels and placeholders all say the localized name, from
`app/components/learning-partner.content.ts` (key `learning-partner`). English
reads one constant, `AGENT_NAME_EN` in `packages/debug-chat/src/wire.ts`; the
widget takes its strings as the `strings` prop (`ChatStrings`, English
defaults in `wire.ts`), so the package still imports nothing from the app.

| Locale | Name                       | Locale | Name                |
| ------ | -------------------------- | ------ | ------------------- |
| en     | Learning Partner           | ru     | Напарник по учёбе   |
| zh     | 学习伙伴 (zh-TW 學習夥伴)  | ar     | رفيق الدراسة        |
| ja     | 学習パートナー             | hi     | पढ़ाई का साथी       |
| ko     | 학습 파트너                | bn     | পড়াশোনার সাথী      |
| fr     | Partenaire d'apprentissage | ur     | پڑھائی کا ساتھی     |
| de     | Lernpartner                | id     | Teman Belajar       |
| es     | Compañero de aprendizaje   | sw     | Mwenzi wa Kujifunza |
| pt     | Parceiro de aprendizagem   | mr     | अभ्यास सोबती        |

The app ships one Chinese locale (`zh`, Simplified); 學習夥伴 is the agreed
name for when zh-TW is added.

Everything internal keeps "debug": the package, files, APIs, `/api/debug/*`,
`data-debug-*` / `data-testid="debug-*"` hooks, and the owner-only dev pages.
Storage moves to `lk:agent*` gradually (`packages/debug-chat/src/storage-keys.ts`):
reads try `lk:agent*` then `lk:debug*`, writes go to both, and a one-time
migration (marker `lk:agent-migrated`) copies `lk:debug*` to `lk:agent*`. Drop
the `lk:debug*` writes one release later. `?agent=1` / `?agent=0` work as
aliases of `?debug=1` / `?debug=0` (`?agent=` wins when both are given).

### Account default and device override

A signed-in account holding `dev` finds the chat on by default, including a
new device or the preview origin. The root layout reads the account's grant
and sends `<html data-chat-default="on">`; `debugOn()` uses it only when
neither local key has a value. It never writes this default to storage, so it
cannot stick after signing out or switching to a non-dev account. No new
synced preference or extra session request is needed.

`lk:agent` / `lk:debug` remain device/origin overrides: `0` temporarily turns
this device's chat off until toggled on again; `1` explicitly turns it on.
The existing hidden tap switches (seven on /words settings, ten on the
profile name/email), as well as `?agent=0` / `?debug=0`, keep working. Accounts without `dev` keep their
existing manual/partner-flag behavior. The marker is a UI default, never an
authorization grant: remote eval still checks the server's dev grant and the
hub's owner/session checks.

The widget lives in its own workspace package, `packages/debug-chat`
(`@lianki/debug-chat`), which imports nothing from the app, so it can move to
its own repo as is. Lianki passes what it needs as `DebugChatProps`; the wire
types and the UI helpers are in `src/wire.ts`, which `lib/dev-eval.ts`
re-exports for the hub and the sender.

## Sequence recovery and visible read receipts

Thread-local message versions, bounded replay and actual-viewport read cursors
are described in [chat-seq-receipts.md](chat-seq-receipts.md). Acceptance, recovery
and read cursors are separate; receiving a history frame never marks it read.

## Pending input and durable chat acceptance

Typed drafts resume their usual three-second pause after reload. Voice drafts
and recovered interim words use the existing voice join cadence. Drafts
remain scoped to the signed-in account and tab; a hot swap shares that same
state. A durable outgoing entry is written before the input is cleared,
with one stable client `id` and the original voice/context metadata. It remains
a pending row until the hub acknowledges it. A successful WebSocket `send`
alone is not acceptance. There is no retry button: reconnect and authoritative
history reconciliation retry pending entries quietly, in FIFO order, with one
unacknowledged entry in flight. A failed durable write leaves the draft intact.

**Receipt timeout.** An entry in flight with no receipt for
`chat.outboxAckTimeoutMs` (default 15 s, /dev/config; 0 = wait forever) is
sent again under the same `id`, so a lost frame, an ack format the page does
not recognise or a hub path that accepts without posting no longer holds every
later line as a dashed row (owner, 2026-11-15: 20 lines stuck). The hub's
per-id receipt makes the resend a no-op if the first copy landed. The wait
doubles on each miss, up to 8× the timeout, and resets on the next receipt;
up to a quarter is added at random so two tabs do not resend in lockstep.
After `chat.outboxMaxResends` resends (default 4; 0 = never give up) with no
receipt, the line is marked refused locally (`no-receipt`), shown as unsent
like a hub refusal, and the lines behind it go on; a receipt that still arrives
later removes it.

**Long lines are cut** (owner, 2026-11-15: a voice line of several pages stayed
dashed). The hub drops a line over `MAX_CHAT` (4000 characters, wire.ts) without
a receipt, so the outbox never queues one: `splitChatText` cuts it at the latest
paragraph, line, sentence end, clause or space in each 4000-character window (a
hard cut only when there is none) and the parts go out in order as `<id>`,
`<id>-2`, … Speaker proofs, the recheck, `timing`, `stt` and `continues` vouch
for the whole line's words, so no part carries them; the page selection and
files go with the first part. A long line already on the device (stored before
this, up to 200 000 characters) is cut the same way when the queue loads, and
one marked `no-receipt` is sent again as its parts.

**Durable queue.** The outbox is in **localStorage**, `lk:ui:chat-outbox:<scope>`
(and `:cursor`), per account and device, not per tab: a closed tab's unsent
lines go out from the next tab of that account. Tabs share it: each one re-reads
the stored queue before changing it and refreshes on the `storage` event, so
neither overwrites the other's lines; a line both send is de-duplicated by the
hub. A tab's older sessionStorage queue is moved in once on load
(`migrateSessionOutbox`). Other devices see a line once the hub accepts it.

The authenticated page sends its existing `{type:"chat", id, text, ...}` frame.
The hub responds on that page's socket with either:

- `{type:"chat-ack", id, seq}` after durable acceptance;
- `{type:"chat-rejected", id, reason}` for an explicit refusal of that ID.

Network failures remain pending and do not produce rejection prompts. An
explicit refusal retains the original text and reason as a blocked row, prompts
once per ID and lets later pending entries proceed; it is not automatically
replayed after reload. Malformed or unrelated rejection messages do not reject
the current input. History and merged voice-part IDs also reconcile pending
items, so an echo arriving before an acknowledgement does not duplicate a row.

`seq` is the existing server sequence of the authenticated thread: owner
`seq`/`msg:<seq>`, or a friend's `t:<thread>:seq`/`t:<thread>:msg:<seq>`. There
is no second delivery sequence. A newly visible message uses its existing
message sequence; accepted input merged into another line, suppressed as an
echo, or deduplicated against another mic also consumes this same thread
sequence even when it creates no visible row. Receipts explain these gaps to
future loss recovery and read cursors. An acknowledgement proves durable
acceptance, not that a line was visible, delivered to another device, or read.

Accepted and refused client IDs have durable receipts scoped to that thread,
independent of bounded visible history. A retransmission reuses the original
acceptance sequence or refusal reason without posting, merging, invoking AI or
charging again. The client stores only the largest valid server acknowledgement
cursor; duplicate or out-of-order receipts cannot move it backwards. Storage
failures after acknowledgement can leave stale local bytes, so hub receipts
remain the authority when a later page retries them.

Roll out the hub protocol first, verify durable receipts and compatibility
with existing clients, then ship the pending-input client. Old clients ignore
the additional response frames. Do not enable replay against an older hub
that cannot durably acknowledge and deduplicate the same client ID.

| File (`packages/debug-chat/src/` unless a path is given) | Role                                                     |
| -------------------------------------------------------- | -------------------------------------------------------- |
| `debug-chat-widget.ts`                                   | the widget entry: `DebugChat` and `WIDGET_API`           |
| `DebugChat.tsx`                                          | the chat box: log, the bar (controls + input), menu      |
| `float-lines.ts`                                         | minimized: floating lines, their dwell and timers        |
| `compact-view.ts`                                        | compact mode: last message only, when to fold again      |
| `full-screen.ts`                                         | full screen: who gets it, the box above the keyboard     |
| `log-surface.ts`                                         | the log's display, shared by the log and the state tree  |
| `typing-glass.ts`                                        | the chat box's own frost while typing                    |
| `Frontier.tsx`, `frontier-view.ts`                       | minimized: the ✓ ▶ › frontier lines and their rules      |
| `DebugChatHost.tsx`                                      | the page's loader: import, re-import on reload, fallback |
| `DebugPairModal.tsx`                                     | the pairing modal                                        |
| `MicButton.tsx`, `mic.ts`                                | the mic: VAD, STT client, dictation rules                |
| `latency.ts`                                             | voice → reply timing per line (monitoring.md)            |
| `debug-widget.ts`                                        | shared rules: allowed URLs, cache-busting, module checks |
| `debug-chat-tabs.ts`, `tap-gesture.ts`                   | one voice per device; taps and drags                     |
| `wire.ts`, `icons.tsx`, `LiagentMark.tsx`                | wire types and helpers; icons; the liagent mark          |
| `Avatar.tsx`, `avatar-rules.ts`                          | the log's avatars: the component; its pure rules         |
| `rich-text.ts`, `RichText.tsx`, `chat-links.ts`          | markdown, the HTML subset, links; trust tiers            |
| `node-path.ts`                                           | state-tree node paths: validation, routing, rendering    |
| `scripts/dev/debug-widget-build.ts`                      | Bun.build with React from the page, plus Tailwind CSS    |
| `scripts/dev/debug-widget-server.ts`                     | serve, watch, SSE `reload`, tailnet or tunnel            |
| `scripts/dev/debug-widget-harness.tsx`                   | `/harness`: a local host page for tests                  |

## Use it

```bash
# Default: over the tailnet (tailscale serve, never funnel). Prints the URL.
bun scripts/dev/debug-widget-server.ts --port 5180 --tailnet /lianki-widget
#   → https://my-mac.example-tailnet.ts.net/lianki-widget/debug-chat.js

# Localhost only (tests, desktop Chrome on this Mac):
bun scripts/dev/debug-widget-server.ts --port 5180 --no-tunnel

# Over a Cloudflare named tunnel, once one exists (below):
bun scripts/dev/debug-widget-server.ts --port 5180 --tunnel lianki-dev-mac --origin https://dev-mac.lianki.com
```

Pages on other origins (e.g. the whole-page dev server, docs/dev-whole-page.md) are
answered cross-origin only when listed exactly in `LIANKI_DEV_ORIGINS` (comma-separated
https origins, no wildcards), for both this server and `scripts/dev/islands-server.ts`:
`LIANKI_DEV_ORIGINS=https://<mac>.<tailnet>.ts.net:8443 bun scripts/dev/debug-widget-server.ts …`.

**On lianki.com, use live view** ([live-view.md](live-view.md)):
`bun scripts/dev/live-view.ts on --widget /lianki-widget`, then "Live view" in
the account menu. Since 2026-11-01 the unsigned key below is ignored on
production; it still works on localhost and in dev builds (the harness, the
whole-page dev server). There, run this once in the console, or with
`bun scripts/dev/eval.ts`:

```js
localStorage.setItem(
  "lk:debug-widget-src",
  "https://my-mac.example-tailnet.ts.net/lianki-widget/debug-chat.js",
);
location.reload();
// back to the built-in chat:
localStorage.removeItem("lk:debug-widget-src");
location.reload();
```

Save `DebugChat.tsx` (or anything it imports): the server rebuilds, and if
the output changed it sends `reload`. The page re-imports
`debug-chat.js?v=<rev>` and re-mounts the widget. The messages, the socket
and the pairings live in DebugEval and are passed in as props. Position,
open/closed and read-aloud are in localStorage. A re-mount loses none of it,
only a half-typed draft. The pill's menu (its ⋯) says
`dev widget: <host> · <rev>`, or why it fell back.

## How it works

**One React, shared by rendering in the page's own tree.** The widget is
built as ESM with every `react`, `react-dom` and `react/jsx-runtime` import
rewritten by a Bun plugin into a stub that reads `globalThis.__lkReact`. The
page sets that, with its own React, only on the owner's debug pages and just
before importing. The module exports the `DebugChat` component itself, and the
page renders it as `<Remote {...props}/>` inside its own tree, behind an
error boundary. So there is no second React copy, no second root, and context
and events work as usual. The cost is that the widget must stay a React
component with the props `DebugChatProps`. `WIDGET_API` (in
`packages/debug-chat/src/debug-widget.ts`) is bumped when that contract changes, and a page that
expects another version falls back.

**Who honours it.** It applies only on the owner's pages: a page knows it is
the owner's when the hub sends `state` with no `friend-status` first, so
friends' pages ignore the key. Only `https:` URLs are accepted, plus `http:`
on localhost / 127.0.0.1 / [::1]. Any failure (a bad URL, the import, a
module without `DebugChat` or with another `WIDGET_API`, or a render error)
falls back to the bundled chat, with a one-line note in its menu.

**Event-driven.** The page holds one `EventSource` on `<dir>/events`. The
server sends `hello <rev>` on connect and `reload <rev>` after a rebuild that
changed the output; nothing polls. If the stream drops (a proxy's idle
timeout), the browser re-opens it, and a `hello` with a newer rev re-imports.

**CSS.** Production CSS holds only the classes the deployed app uses, so the
server also compiles the Tailwind utilities that the widget's sources use,
with the app's `@theme` from `app/globals.css`, and appends them to the
module as `css`. The page puts them in a `<style>`, inside the same
`utilities` layer. New utility classes therefore work live. New custom CSS in
`globals.css` (like `.lk-halo`) does not; that needs a deploy.

**CORS.** `debug-chat.js` and `/events` answer `Access-Control-Allow-Origin`
for https://lianki.com and localhost origins, plus
`Access-Control-Allow-Private-Network: true`.

## Tailnet (the default)

`--tailnet /lianki-widget` runs
`tailscale serve --bg --set-path /lianki-widget http://127.0.0.1:<port>` and
removes it with `tailscale serve --set-path /lianki-widget off` on exit
(SIGINT/SIGTERM). It uses serve, never funnel, so the URL resolves only on the
tailnet, and the phone must be on Tailscale. serve strips the path prefix, so
the server needs no base path, and the SSE stream passes through it.

**Chrome asks once.** A tailnet address (100.x) is "local" to Chrome's Local
Network Access, so in Chrome (desktop or Android) lianki.com shows a one-time
prompt to access devices on the local network. Allow it, or the import fails
and the chat falls back with the note `Failed to fetch dynamically imported
module`. Safari on iOS has no such gate. In Playwright, grant it with
`context.grantPermissions(["local-network-access"], {origin: "https://lianki.com"})`.

## Cloudflare tunnel (optional)

`cloudflared` is not installed on the Mac yet. Once it is, create the tunnel
and its DNS route once:

```bash
cloudflared tunnel login                       # browser: pick the lianki.com zone
cloudflared tunnel create lianki-dev-mac
cloudflared tunnel route dns lianki-dev-mac dev-mac.lianki.com
```

Then `--tunnel lianki-dev-mac --origin https://dev-mac.lianki.com` makes the
server run `cloudflared tunnel run --url http://localhost:<port>
lianki-dev-mac`, and exit if that dies. `--origin` is required because a named
tunnel's hostname lives in its DNS route. The same notes as for the
userscript loader apply ([dev-userscript-loader.md](dev-userscript-loader.md)):
the server binds `::`, and if the tunnel is remotely managed, its port must
match. The URL is public, but it serves only the widget code.

## On every site (the userscript)

Owner, 2026-11-01: the Learning Partner renders on every site through the
userscript, without touching the site's CSS or being touched by it.

**Who gets it.** Off for everyone by default. It runs only when (1) debug
mode is on for that browser on lianki.com (`lk:agent`/`lk:debug` = "1"; the
userscript mirrors it into its own storage as `lianki_partner_on` when he
visits lianki.com), (2) `POST /api/debug/partner-ticket` answers with a
ticket, which it does for the owner only (404 for anyone else), and (3) it is
the top window and not a site he hid it on (the note's ×, `lianki_partner_hidden`).

**Files.** `src/partner.ts` (the userscript's side: switch, ticket, fetch,
mount), `packages/debug-chat/src/embed/` (`isolation.ts` the shadow host,
styles and key guard; `guard.ts` when it may run and why not;
`partner-client.ts` the socket; `partner-embed.tsx` the entry),
`scripts/build-partner-embed.ts` (the build), `scripts/qa/qa-partner-embed.ts`
(`bun run qa:partner`, silent, against a hostile fixture page).

**Isolation.** One plain `<div>` on `<html>` (never a custom tag: a page could predefine one and take the root through attachInternals), its style set
inline with `!important` through the CSSOM (beats `* { all: unset
!important }`; CSP does not govern the CSSOM), and a **closed** shadow root.
Inside: `:host { all: initial }`, a reset in `@layer base` (under Tailwind's
utilities), the font stack `system-ui` first (a generic family no page
`@font-face` can redefine), and every `rem` of the widget's CSS rewritten to
px, so the page's `html { font-size }` changes nothing. All CSS goes into the
root as constructed sheets (`adoptedStyleSheets`, which CSP `style-src` does
not block), else a `<style>` inside the root. `:root` becomes `:host`;
`@font-face`, `@property` and `@import` are dropped, so nothing leaks out.

**Keys.** Keyboard events are stopped at the shadow root in the bubble phase,
after the widget's own handlers and before the page's document/window
listeners. Only events from inside the root pass there, so a key typed on the
page is never touched. Nothing listens on document or window for keys; the
tree's Escape (a window listener) acts only while focus is inside the chat
(`embedded`). Limit: a page listener in the capture phase still sees the key
first (as a key on a custom element).

**What the widget may reach.** The bundle is one function; inside it,
`localStorage` is the userscript's GM storage (`lianki_partner_ls:*`),
`sessionStorage` is memory, and `fetch`, `EventSource`, `WebSocket`,
`XMLHttpRequest` throw, and `navigator` has no `mediaDevices`/`sendBeacon`.
`window.X`/`globalThis.X`/`self.X` of those names are rewritten at build
time. So nothing lands in the site's storage and no request goes to the site.
`embedded` also drops the mic and voice-clip recording.

**Auth.** The userscript fetches a 60 s single-use ticket with
GM_xmlhttpRequest (its lianki.com session, or `lk:token` only when that
token holds both `chat:read` and `chat:write`; header `x-lianki-userscript: 1`),
signed with the STT ticket key under another
audience (`lianki-partner`, `lib/stt-ticket.ts`). It is offered in
`Sec-WebSocket-Protocol: lianki-partner, <ticket>`, never in the URL.
The ticket names no account (it always opens the owner's thread), so
the route (`lib/partner-ticket-auth.ts`) gives one to the owner only: a
`study` token (cards and settings) or a token of another account gets 404,
and a token that does not qualify leaves the session to decide
(`unit/partner-ticket-route.test.ts`). No other `/api/debug/*` or
`/api/dev*` route takes an API token at all (same test).
lianki-push (`workers/push/src/auth.ts` `partnerTicket`) verifies it with
`PARTNER_TICKET_PUB` and the hub burns its jti (`pjti:*`) before accepting.
The split is strict: from https://lianki.com only the cookie counts; from any
other origin only a ticket. A ticket socket is the owner's thread, **chat
only**: the hub sends it no eval, lists it in no page list, never counts it
for a grant, and drops everything it sends except `chat` and `page`
(`unit/partner-ticket-hub.test.ts`). Its `state`, on connect and in every
broadcast, is `{type, pending: null, sessions: [], listeners}` only: no
pairing, session, grant, page label or id, node or `self` (`pageState` in
`workers/push/src/debug.ts`). The label is host + path, never the query.

The owner's own box (`box:chat`, [box-oauth.md](box-oauth.md), "Chat on the
owner's box") uses the same subprotocol with a ticket of its own audience
(`lianki-box-chat`), good only from the exact box origin it names. Such a socket
is chat-only too, may also send voice amends and ask-card taps, and the hub asks
the main Worker before each line it takes from it.

With `box:eval` as well (box-oauth.md, "Code on the owner's box"), that box's
socket is an owner page instead: listed, labelled `box <path>`, sent the whole
state, reached by eval (`eval.ts --target box`), able to answer a pairing with
the owner's tap on that page, and its page errors go to the agents. It never
records clips and carries no session, so a grant approved there is never
renewed (8 hours, then a tap). The hub asks the main Worker (`boxEval`) at
connect, before each eval it sends there and before each pairing answer, result
or page error it takes; gone, the page drops back to chat-only.

**The frame: private typing (owner, 2026-11-01).** A shadow widget cannot
keep keys private: the host page's capture listeners on document or window
see every `KeyboardEvent.key` (and composed `input` events) before any
guard. So the chat runs in a **lianki.com frame**, `/embed/partner`
(`app/embed/partner/`), the one route any site may frame
(`frame-ancestors *`, next.config.mjs). Keys typed there go to the frame's
own document; the host page never sees them.

- **Shell** (`src/partner-frame.ts`, trusted userscript code, plain DOM): a
  plain div with a closed root holding a grip and the iframe. It keeps the
  position (drag the grip; kept in `lianki_partner_pos`), minimize
  (double-click the grip) and the iframe's size (the frame reports its
  chat's box, so the rest of the page keeps its clicks).
- **Handshake** (`embed/frame-protocol.ts`, `embed/frame-guest.ts`): the frame
  posts `{lk:"partner-frame-up"}` to its parent (nothing secret); the shell
  checks it came from its own iframe on the app origin and answers with
  `{lk:"partner-hello", label}` and a `MessagePort`, to that origin only; the
  frame says `ready` on the port. No `up` within 800 ms of the frame's load
  (10 s overall), or a CSP report refusing the frame (`frame-src`,
  `child-src`), means blocked. The handshake decides, not a site list: he
  runs an extension that blocks frames on some sites.
- **Tickets**: the frame holds no session (third-party: no cookie). It asks
  for a ticket on the port; the shell fetches one with GM_xmlhttpRequest and
  writes it into its own port only. The frame's socket comes from
  https://lianki.com with the partner subprotocol, so lianki-push judges it
  on the ticket alone (`offersPartner`), chat only, as before. A hostile
  parent that gets its hello in first can only keep the frame from working;
  it never receives a ticket or typed text.
- **No owner boots in the frame.** `/embed/partner` is framable by any site,
  so the root layout mounts none of the owner's page boots there
  (`OwnerBoots`: DebugEval with its cookie socket, pairing / Allow UI, eval
  and hot islands; the service worker; the version notice). middleware.ts
  sets `x-lianki-partner-frame` from the path alone (a request can neither
  set nor clear it), and app/layout.tsx skips `OwnerBoots` on it. It does
  not rely on third-party cookie blocking.
- **Defence in depth.** DebugEval never connects from a frame whose
  ancestors are not its own origin (`lib/frame-context.ts`), and says where
  it sits (`&frame=top|same|foreign`). The hub treats a `frame=foreign` page
  as chat-only, like a ticket socket (no pairing, no Allow, no eval, minimal
  state), and refuses a pairing when no real owner page is open.
  Tests: `unit/partner-frame-route.test.ts`, `unit/partner-ticket-hub.test.ts`;
  the real route in a frame: `scripts/qa/qa-partner-frame-route.ts` (in qa:all).
- **Blocked → read-only**: the shadow widget (`mountPartner({readOnly:
true})`) shows the replies, and in place of the input a note ("This site
  blocks private typing…") with a link to reply on lianki.com. No key is
  asked for on such a site.
- **ScriptCat's network rules** ("移除 CSP、改写请求头"): an options-page
  feature only (Tools → Network rules), with actions to remove or set whole
  response headers; no metadata key or GM API lets a script add one, and a
  DNR rule cannot add one source to one directive (a second CSP header only
  narrows). So nothing is added for it; the handshake still decides.

**Where it must not run.** `guard.ts` decides, and a small glass note says
why instead of the chat (strings `EmbedStrings` in `ui-strings.ts`, by the
browser's language):

| Blocker     | When                                                                                                 |
| ----------- | ---------------------------------------------------------------------------------------------------- |
| `pageRealm` | the manager runs the script in the page's own JS realm (the site could patch WebSocket, read memory) |
| `connect`   | a CSP `connect-src` report names the hub, or the socket constructor throws                           |
| `styles`    | constructed sheets unsupported and the `<style>` fallback blocked                                    |
| `script`    | a CSP report on eval/inline script or Trusted Types                                                  |
| `load`      | the widget threw while rendering                                                                     |

Isolation is decided fail-closed from the manager's own `GM_info` only (a
binding in our scope, never a page global; `window.Object` and the like can
be made to answer anything), read as own properties through syntax alone (a
null-prototype spread, strict string equality: no built-in the page could
replace). A page word refuses (`injectInto: "page"`, a declared
`@inject-into page`, `sandboxMode` "raw" or "js"); then it needs a positive
word (`injectInto: "content"`, or `sandboxMode: "dom"`); anything else,
including an unknown manager, counts as the page's realm. So the chat runs
only where the manager says it injected into the content/DOM world; the
default page modes of Tampermonkey, Violentmonkey and ScriptCat get the note.
In the page's realm `startPartner` stops
before anything privileged: no ticket is asked for, nothing is downloaded or
evaluated, no callback is handed out (the page could replace `eval` and
capture them). The `pageRealm` note there is drawn by the userscript's own
code (`pageRealmNote` in `src/partner.ts`: plain DOM, CSSOM styles, a closed
root on a div). Never a broken page: every step catches.

**The host is a plain div**, never a custom tag: a page could define that tag
first with a class calling `attachInternals()`, and `ElementInternals.shadowRoot`
would hand it our closed root (`qa:partner` checks it, with a control).

**Serving.** Production: `public/partner-embed.js`, built in
`deploy-worker.yml` (gitignored). Dev: the userscript dev server
(`bun run dev:loader`) serves `/partner-embed.js` and rebuilds on any change
in `packages/debug-chat/src`, so a widget edit reaches every attached tab.

**Deploy needs.** `PARTNER_TICKET_PUB` on lianki-push
(`wrangler secret put PARTNER_TICKET_PUB -c workers/push/wrangler.jsonc <
~/.config/lianki-stt/ticket.pub`) and `STT_TICKET_KEY` on the main Worker
(already set for the STT). Without them, tickets are refused and the
partner stays off.

## Avatars

Each log line starts with an 18px round avatar instead of a name. Who it
shows:

| Line                         | Avatar                                                |
| ---------------------------- | ----------------------------------------------------- |
| the agent's                  | the `agentAvatar` prop: Lianki passes `/icon-192.png` |
| the viewer's own             | the `viewer` prop, then the line's `sender`           |
| anyone else's (owner/friend) | the host's `avatarFor(m)`, then the line's `sender`   |

Each person's pictures are tried in order: the app's own avatar (Lianki
keeps none, so this step is empty), then the sign-in provider's image
(better-auth's `user.image`; Google gives a letter avatar even to accounts
without a photo). A picture that fails to load (`onError`) falls through to
the next, and after the last to a generated one: the name's initial on
`oklch(0.7 0.12 <hue>)`, the hue from a hash of the person's id (the hub's
hashed user id, never the email), the letter near-black or white, whichever
contrasts more (at least 4.5:1 on every hue; `unit/chat-avatars.test.ts`).

Pictures load with `referrerPolicy="no-referrer"` (Google's need it) and
`loading="lazy"`, at a fixed size in inline styles, so a late load shifts
nothing and the avatar keeps its shape on a page without the widget's CSS.
The visible name is gone; an `sr-only` span keeps it ("you: …", "Ada: …"),
so screen readers still hear who said what. The avatar itself has `alt` /
`aria-label` set to the name and is `aria-hidden` in the log, so the name is
read once; its `title` is the hover tooltip.

**Where `sender` comes from.** `/api/debug/identity` also answers `name` and
`image`; lianki-push passes them to the hub as `x-debug-name`
(percent-encoded) and `x-debug-image` (https only, at most 300 characters,
since the page's socket attachment must stay under 2 KB). The hub keeps a
`Sender` per page (`{id: hashId(userId), name, avatars}`), sends it to that
page on connect as `{type:"me", sender}` (DebugEval passes it as `viewer`),
and puts it on every line the page sends. Both fields are optional: older
lines and pages, and an older main Worker, get the initial.

## Node paths

Messages are addressed to **state-tree nodes**, and a node's **assignee** (an
agent or a human) receives them. A node path is route-like: `/words/prefetch`,
shown in the chat as `/words › prefetch`. The root, `/`, is the main thread,
where everything went before node paths. So a sub-agent can post in the same
chat window as the main agent, and every line says which node it came from.
The pure rules are in `packages/debug-chat/src/node-path.ts` (re-exported by
`wire.ts` and `lib/dev-eval.ts`), tested in `unit/node-path.test.ts`; the hub's
routing is tested in `unit/debug-hub.test.ts`, "DebugHub node paths".

**Fields.** Every field is optional, and lines and listeners without them
work as before.

| Field              | On                          | Meaning                                                       |
| ------------------ | --------------------------- | ------------------------------------------------------------- |
| `taskPath`         | an agent's line             | the sender's node, e.g. `/words/prefetch`                     |
| `agentId`          | an agent's line             | the node's assignee, e.g. `prefetcher`                        |
| `to`               | an owner's or agent's line  | the node it is addressed to; absent or `/` = the main thread  |
| `observed`         | the `chat` envelope         | delivered to an ancestor of `to`, not to `to` itself          |
| `?node=`/`?agent=` | the controller's socket URL | the node a listener subscribes at, and its assignee           |
| `nodes`            | the pages' `state`          | the listeners' nodes (never `/`), for the input's completions |

The hub validates every path the same way: it trims it, splits it on `/` or
`›`, accepts only the characters `A–Z a–z 0–9 . _ ~ -` in each segment, refuses
`.` and `..`, and caps the result at 80 characters. A path that is too long is
refused, never truncated, since a cut path would name another node. An
`agentId` is trimmed and cut to 40 characters of letters, digits, `._@:+-` and
spaces. A bad `taskPath` or node `to` from an agent is an error. A bad `to`
from a page is dropped, and that line goes to the main thread.

**Routing.** A line addressed to node P (the hub's `post`) is delivered:

- to the listeners at P exactly;
- to the listeners at an ancestor of P, marked `observed: true`. The main
  listener, at `/`, is an ancestor of every node, so it sees everything and
  nothing is lost;
- to no listener at a sibling or a descendant of P.

A listener from before node paths has no `?node=`, so it counts as `/`. A
main-thread line (no `to`) reaches only the `/` listeners, as before. A node
listener's history on connect holds only the lines routed to it. The owner's
pages get every line of the thread, whatever its node.

**Agent → agent.** An agent's `say` with a `to` that starts with `/`
addresses that node; any other `to` is still a friend's thread. The
sender's node is its line's `taskPath`, else its socket's `?node=`. The
`taskPath` must lie within the socket's node, if the socket has one. The send
is allowed when one of these holds:

1. P is inside the sender's own subtree;
2. P is the sender's parent or another ancestor, including `/`: replying
   upward is always allowed;
3. a live **node grant** covers the sender's node and P.

Otherwise the hub answers
`{type:"error", reason:"out of scope: needs a grant from /words"}`, naming the
common ancestor. A node grant, `{type:"grant", from, to, ms?}`, lets every
sender within `from` address every node within `to`, for 8 hours by default
and 30 days at most. `{type:"ungrant", from, to}` takes it back. Only a
listener whose node holds both `from` and `to` may grant (the main listener
always may), and the hub stores it as `ngrant:<from>><to>`. The live-roadmap
hub's HMAC-scoped tokens (`lib/progress-token.ts`) are not on `main` yet, so
there is no `--grant <token>`; the main listener's approval is the only way
for now.

**CLI** (`scripts/dev/eval.ts`; `scripts/dev/node-args.ts` holds its pure parts):

```bash
# A sub-agent sets its place once:
export LIANKI_TASK_PATH=/words/prefetch LIANKI_AGENT=prefetcher
bun scripts/dev/eval.ts chat                      # hears /words/prefetch (and below, observed)
bun scripts/dev/eval.ts say "warming the cache"   # shown as "/words › prefetch" under the avatar
bun scripts/dev/eval.ts say --to /words "done"    # upward: always allowed
# Flags win over the env vars:
bun scripts/dev/eval.ts --task-path /words --agent words say --to /words/prefetch "do X"
# From the main listener: let one sibling address another
bun scripts/dev/eval.ts grant --from /words/prefetch --to /words/audio [--hours 8]
bun scripts/dev/eval.ts ungrant --from /words/prefetch --to /words/audio
```

`chat` prints each line with its `to`, `taskPath`, `agentId` and, when
observed, `"observed": true`. It skips its own lines and the agents' replies
to the main thread, as before, but prints agent lines addressed to a node.

**In the widget.**

- **An agent's line** shows the agent's avatar, then a small muted subtitle
  with its node (`/words › prefetch`), then the text. An agent-to-agent line
  is tagged `from → to`, e.g. `/words › prefetch → /words › audio`. The
  avatar's name is the `agentId`, else the label.
- **The owner's own line** to a node shows `→ /words › prefetch`.
- **Telling streams apart.** Every line with a node has a 2px left border in
  `oklch(0.7 0.09 <hue>)`, with the hue hashed from the node's path. Lines
  from different nodes therefore alternate colours.
- **Accessibility.** The line's tooltip and its sr-only text include the
  node, e.g. "prefetcher (/words › prefetch): …".
- **No node.** A line with neither a node nor a target renders exactly as
  before.
- **Addressing a node.** Type `@/words › prefetch ` (or `@/words/prefetch `)
  at the start of the input. While you type `@/…`, a list offers the
  connected listeners' nodes (Tab or Enter picks the first). Sending makes
  that node the **target**.
- **The target chip.** The target shows as a small chip above the input,
  `→ /words › prefetch ×`. Its × (or Backspace in an empty input) goes back
  to the main thread, which is the default and shows no chip.
- **`setTarget(path)`** (exported by `DebugChat.tsx` and the widget module,
  and on `window.__lkDebugChat.setTarget`) sets the target from outside. It
  is meant for the state tree: selecting a node will target it. The target
  is kept on `window`, so a hot reload keeps it.

## Agent edits of voice messages

The polished sparkle identifies `edited.by`: its bottom-right badge is the
existing lane avatar (aliases resolve to the lane's display name), or an
automatic-system symbol for `auto`. Its accessible label and original-text
popover say "Polished by {name}" (`chat-ui`'s `polishedBy` / `polishedAuto`,
16 locales, with context). Messages without `by` keep the plain mark. An
unknown assistant label keeps its name and uses the existing generated avatar.

STT gets words wrong, and it has no context on the conversation. The chat
lane does: it may **polish any of the owner's own lines** in his thread, so the
log reads what was meant.

**Polish is unrestricted (owner, 2026-11-14):** "改字是允许的，我们现在把所有的
润色相关的限制给删掉，不要有任何限制。先给最大的自由度，等我真的觉得润色错了的时候
再考虑对应措施。" A polish may substitute, add, drop, reorder or rewrite words
(认色 → 润色), on any of his kept lines, typed or spoken, a summary or a merged
passage too, any number of times. The old rules are gone: the deletion-only
word check (`polishCheck`'s homophone/context, function-word, stutter and
unclear-bracket rules), the window of his last `EDITABLE_LINES` lines
(which now bounds summaries only), the `stt`-only rule and the cap of 3 polishes
(`MAX_EDITS`). If a polish turns out wrong, measures come then, from what went
wrong. What stays is not a rule on the words: who may edit (a live owner
grant), the raw text kept for undo, the polished mark, and the `stt.polish`
switch.

**Which lines are voice.** The widget sends a line `source: "stt"` when the
draft is exactly what the mic left there: an STT final sent on its own, or
dictation sent unchanged (`dictatedDraft` / `draftSource` in
`packages/debug-chat/src/wire.ts`). Typed lines, and dictation edited before
sending, carry no source. `eval.ts chat` prints `"source":"stt"` on such lines;
those are the ones most worth a polish.

**The command** (chat lane; uses the saved grant, never pairs):

```bash
bun scripts/dev/eval.ts edit --last --no-pair "Fix the sync button on /words."
bun scripts/dev/eval.ts edit <msgId> --no-pair "Fix the sync button on /words."
echo "polished text" | bun scripts/dev/eval.ts edit --last --no-pair -
```

Prints the hub's `{"type":"edited","id","thread","text","raw","edited"}`, or
fails with the reason. Polish, then reply.

**What to draw on.** The context is what the voice line carries and what
`eval.ts chat` prints with it:

- `scene` — where it was spoken: the page's `path`, `title`, and `screen`, the
  text visible on screen outside the chat and not hidden by CSS (the deck's
  words, the book's paragraph), up to `MAX_SCENE_SCREEN` (2000, the selection's bound).
  Captured by `pageScene()` (`packages/debug-chat/src/scene.ts`) when the line
  is sent; voice lines only (`cleanScene` in `wire.ts`).
- `context.selection`, when something was attached;
- the thread's other kept lines, before and after it, **the lane's own replies
  included** (so a word the lane said, "flag", completes his "fl").

`polishCheck` (`packages/debug-chat/src/polish.ts`) now takes any non-empty
text (`unit/stt-polish.test.ts`).

**The switch.** `stt.polish` at `/dev/flags#stt.polish` (docs/feature-flags.md):
**on by default** (polish active). Off: every edit and summary is refused
(`polish is off …`) and the chat keeps only what was heard. The hub asks the
main Worker's `DebugSessions.flag()` on each edit, uncached. Only an answer of
exactly `false` turns it off; a read that fails ("busy", an error) holds the
edit back (the raw line stands) and logs `debug.polish-flag-unread`. A main
Worker without `flag()` means on. It replaced the inverted `stt.polish-off`
(positive flags only, 2026-11-10); migration 0067 carried a stored value over
inverted. It reaches the owner's thread only (`audience: "owner"`): friends'
lines are never edited, so there is no one else to widen it to yet.

**The rules** (`DebugHub.edit` in `workers/push/src/debug.ts`, each one unit-tested
in `unit/debug-hub.test.ts`). `{type:"edit", id, text}` is accepted only if:

- the sender holds a live owner grant (chat, or eval, which implies chat); a
  pairing made for a friend never may;
- the target is one of the owner's own kept lines in the owner thread (an
  agent's or a friend's line never), and the text changes;
- the line is not still being spoken (a continuing voice line waits for
  `polish-due`: not a polish rule, its raw text is still growing);
- `stt.polish` is not off.

Friends' threads and lines can never be edited. On success the stored line
keeps the first text as `raw` (only the first), takes the polished
`text`, and gets `edited: {at, by, count}` (`by` = the agent id, else the
controller's label). Pages and listeners hear `{type:"edited", …}`.

A spoken line that continues the last one can amend it (below): the rules for that,
and how its polish waits for the passage's end, are in the next section.

**On the page.** The line changes in place (a floating line too) and is
never read aloud again. A small muted sparkle after it marks it polished
(tooltip "Polished", zh 已润色; long press on touch shows it). A tap shows
the raw STT text, muted; another tap goes back. The icon is one slot:
`POLISHED_ICON` in `packages/debug-chat/src/icons.tsx`, or the widget's
`polishedIcon` prop.

**Read back in his own voice** (owner, 2026-11-14; flag `voice.polish-readback`,
audience owner, <https://lianki.com/dev/flags#voice.polish-readback>): the
polished text is read to him **once**, in his cloned voice from the Mac's
clone server (`GET …/lianki-clone-tts/tts?text=` → WAV). The trigger is
DebugEval's `edited` handler calling `polishReadback`
(`packages/debug-chat/src/polish-readback.ts`): only his own `source: "stt"`
line whose hub-verified speaker check says "me" (wire.ts `verifiedDecision`:
a tag the hub signed over these words; owner, 2026-11-23: his clone reads only
his own speech, so `other`, `unknown`, `self`, an advisory or unsigned tag, or
no tag at all is never read back), going from raw (or merged, unpolished) to
an agent's polish or polished passage; never a line's first arrival, a merge, a summary or an undo; never
twice for one id (memory). It goes into Li's one queue (`voice().reply` with
`how.pick = {kind: "clone"}`), so the read-aloud switch, the talk-over pause
and the tab that reads all apply; a hidden page drops it. A clip that fails
or is not back within config `voice.cloneTimeoutMs` (default 20 s) is skipped
and logged (`voice-out`, `out: "clone"`), never read in another voice. The
server is the device key `lk:agent-clone-tts` (`off` = none on that device).
The line's details name the voice "Voice: yours (cloned)". Tests:
`unit/polish-readback.test.ts`.

**Someone else's line** (owner, 2026-11-23: different people already get
different avatars, so give them different voices too): a polished mic line
whose hub-verified speaker is `other` with a `cluster` ("A", "household:…")
or `voice` ("s1") id, the same ids the avatars read, is read back once in a
synthetic voice from the pool, config `voice.personVoices` (default
`local:bella`, `local:heart`, `local:alpha`, `local:xiaobei`: single Kokoro
voices on his Mac that no lane reads in). The pick is by the id, counted as the
avatars count (cluster letters in order, `s<n>` by n, a household by its
name's hash), so one person always gets the same voice
(`packages/debug-chat/src/person-voice.ts`). Never a clone of anyone, and
never a lane's voice: the table voices, their Aura/Melo voices, the bright
lane's Kokoro rotation, the calm lane's yunxi, the device's pinned Kokoro voice
and the language map's provider voices are refused or skipped. Like the clone,
a clip that fails is skipped, never read in another voice. `unknown`, `self`,
or no verified tag: nothing. Same flag; an empty pool turns it off. Tests:
`unit/person-voice.test.ts`.

### Summaries

Room talk and other people's voices reach the chat as his voice lines. The
lane may collapse a run of them into **one short line saying what was said**,
`（旁人在聊租房，嫌贵）`. The owner, 2026-11-10: sometimes he says something
meaningful and wants to be heard and kept company, so a summary **keeps the
meaningful content and is never reduced to "noise"**. A summarised line can
still be answered, warmly, like any other: if what was said matters to him,
reply to it.

```bash
bun scripts/dev/eval.ts edit --summary --last 2 --no-pair "（旁人在聊租房，嫌贵）"
bun scripts/dev/eval.ts edit --summary <id1> <id2> --no-pair "（旁人在聊租房，嫌贵）"
```

`{type:"summary", ids | last, text}` (`DebugHub.summarise`) is a separate kind
of edit with its own shape. It is accepted only if:

- the sender may edit (as above), and `stt.polish` is not off;
- every line is the owner's, `source: "stt"`, among his last `EDITABLE_LINES`,
  not a summary already, not still being spoken;
- the lines are **consecutive in the thread**: nobody, the lane included, spoke
  in between (a reply to one of them keeps it apart);
- `summaryCheck` passes: one sentence, at most `SUMMARY_SHARE` (40%) of the raw
  length, and more than one word (a bare "（杂音）" is refused).

**Nothing is deleted.** The run's first line takes the summary as its `text`,
every line's heard text joined as its `raw`, and `summary: {at, by, ids}`. The
other lines stay stored as they were, with `collapsedInto: <first id>`. The
account's history (docs/chat-history.md) keeps every line as it was and gains
the summary as a line of its own (`<first id>.summary`), so the learning
partner can search and review both later. Listeners hear `{type:"edited", …,
summary}`.

**On the page.** The collapsed lines are hidden (`applyEditTo`, the widget's
message list). The first shows the summary with a small visible tag (摘要 /
Summary / 要約, tooltip "summary of what was heard, tap to see the lines"); a tap
shows every line as heard, another tap goes back. A summarised run takes no
more merges or polishes.

### Merged passages

The owner, 2026-11-11 01:12–01:13 JST: polish his voice lines more boldly. A
**run** of his consecutive voice lines becomes **one fluent passage**: his own
words joined, with connectives and fragment fixes, the meaning unchanged.

**When the lane merges (its brief).**

- A run is his voice lines with **nothing in between**. It **ends at any other
  message**: the lane's reply, an ask card, anyone else's line, a typed line.
- A run also ends at a **change of topic**. Each run becomes one passage. Unsure
  whether the topic changed: **do not merge** (polish lines one by one, or leave them).
- Keep his meaning and his voice: join the fragments, fix where STT cut a
  sentence, add the connectives (然后, 所以, and, so) that make it read. Never add
  a request, a negation, a question or a fact he did not say.
- Room talk is not a passage: that is a summary (above).
- Merge, then reply to the passage.

```bash
bun scripts/dev/eval.ts edit --merge m1,m2,m3 --text "我想把那个按钮放到右边，然后把颜色改成红色。" --no-pair
echo "passage" | bun scripts/dev/eval.ts edit --merge m1,m2 --text - --no-pair
bun scripts/dev/eval.ts edit --unmerge m1 --no-pair      # take it back
lianki-dev edit --merge m1,m2 --text "…"                  # the same, from a lane
```

`{type:"merge", ids, text}` (`DebugHub.mergeRun`) is accepted only if:

- the sender may edit (a live owner grant, as above; never a friend's pairing),
  and `stt.polish` is not off;
- 2 to `MERGE_LINES` (12, `wire.ts`) ids, every one his `source: "stt"` line
  among his last `MERGE_LINES` lines, not a summary or a passage already, not
  hidden inside one, not still being spoken;
- the lines are **consecutive in the thread**: the hub refuses ids with any
  message between them, and names it (`message a1 (agent) is between them`);
- `mergeCheck` (`polish.ts`) passes: the passage has text. No length cap and no
  word rules (polish is unrestricted, owner 2026-11-14; the old `MERGE_RATIO`
  1.3x + 8 cap is gone).

**Nothing is deleted.** The run's first line keeps what it read in `premerge`
(text, raw, polish mark), takes the passage as its `text`, every line's heard
text joined as `raw`, and `passage: {at, by, ids}`. The other lines stay stored
as they were, with `collapsedInto: <first id>`. The account's history
(docs/chat-history.md) keeps every line and gains the passage as a line of its
own, `<first id>.merged`. Listeners hear `{type:"edited", …, passage}`; logged
as `debug.passage` (lines, length, heard length) or `debug.passage-refused`.

**On the page.** One bubble: the passage, with a small visible tag "Merged 3"
(合并 3 句; `ui.merged`, tooltip `ui.mergedTip`, 16 locales). A tap shows every
line as heard, another goes back. The ↩ beside it (the same undo as a
continuous-speech merge, `debug-chat-unmerge`) sends `{type:"unmerge", id}`.

**Undo** (`restorePassage`): his page's ↩, or the lane's `edit --unmerge <id>`
(`{type:"unmerge", id}` from a controller with an edit grant). The first line
reads again exactly what it read before (a polish it had comes back), the other
lines lose `collapsedInto`, the history drops `<first id>.merged` (op `drop`,
derived ids only). Listeners hear `{type:"edited", …, restored:[…]}`. Not gated
by the flag. Restored lines may be merged again.

A passage takes no polish, summary or continuous-speech merge: undo it first.

### Automatic polish

The owner, 2026-11-14 05:45 JST: "你们 polish 我的线的频率还是很低，很少 polish
出来", and: "我希望几乎我的每一句话都要 polish 一下，因为我经常说话断断续续的".
A polish that depends on a lane choosing to make one rarely comes. So the hub
polishes **every spoken line itself**, at once, and the lanes may still
re-polish later. Flag **`voice.auto-polish`** (`/dev/flags#voice.auto-polish`,
on by default, audience owner: the hub only ever edits the owner thread, so
there is no one else to reach). `stt.polish` off still refuses every edit.

**Where it runs: the hub** (`DebugHub` in `workers/push/src/debug.ts`,
"Automatic polish"), not the page. The hub already reaches the main Worker
over the `SESSIONS` binding, and an owner page's attestation carries his user
id (`PageAtt.user`), so the polish works on every device, with the page gone
too, and is billed to his account like any AI call. The page (DebugEval)
would only have worked on the device that spoke. The model is the chat CLI's
cheap prepare model (DeepSeek on Workers AI, `PARTNER_AI_MODEL`), called by
`DebugSessions.polishLines` → `lib/chat-polish.ts`: metered as
`voice.auto-polish` (held from his credits before the call, settled after, no
admin bypass), rate-limited in D1 (`voice.autoPolishUserCalls` per 10 min,
`voice.autoPolishSiteCalls` per day), `voice.autoPolishTimeoutMs` (6 s),
`voice.autoPolishOutputTokens`. The prompt fixes mis-heard words, fillers and
punctuation from a little context, keeps his meaning and wording, never
answers or summarises, and treats the input as data.

**When.** A kept `source: "stt"` line of his arms a tail timer,
`voice.autoPolishTailMs` (1.5 s); another voice line inside the window restarts
it, so the fragments of one thought go together. A line shorter than
`voice.autoPolishMinChars` (2) is left alone. A settled passage
(`polish-due`) goes at once, no tail. The **run** is his newest consecutive
voice lines nobody touched: it ends at any other line (typed, a lane's, a
friend's), a line already polished (an agent got there first), a summary or
passage, a line still being spoken, or a gap over `AUTO_POLISH_RUN_MS`
(60 s); at most `MERGE_LINES`.

**Context: the lines before it, read-only.** The kept lines before the run (his
own and everyone's replies: lanes, Li, friends) go along as `context`, oldest
first, newest kept: at most config `voice.autoPolishContextLines` (12; 0 = none)
lines, together at most `voice.autoPolishContextChars` (2000) characters, each
cut to 300; a line that would pass the budget ends the window. The hub picks
them, and `lib/chat-polish.ts` `boundContext` holds any caller to the same two
keys. Context lines carry no ids, so the model cannot address them, and the
verdict still keeps only the ids sent. They count toward the call's 9000-character
total and its metered hold: still one call. The prompt (`CONTEXT_POLISH_RULE`)
says the context is read-only (never edited, returned or merged) and resolves
pronouns and homophones from it only when it makes the referent clear. Owner,
2026-11-25: STT writes every "tā" as 他; in "因为他的 GitHub 不怎么用" the lines
before were about his wife, so it is 她. Unclear → left as it is. The call sends
`x-session-affinity` (a hash of his account and thread, `lib/ai-affinity.ts`) for Workers
AI's prefix cache, and `debug.auto-polish` logs `tokensIn` / `cachedIn`
(docs/partner-ai.md, "Prompt caching").

**How it lands: the same path as an agent's.** `merged` back for two or more
lines → `mergeLines` (the merge rules above: consecutive, one speaker,
`mergeCheck`, `stt.polish`), the raw lines kept for undo, "Merged N" shown.
Otherwise `polishLine` per changed line (raw kept, the polished sparkle, the
read-back in his voice fires). Both stamped `edited.by: "auto"` (`AUTO_POLISH_BY`).
A line that changed, or was polished by an agent, while the model worked is
skipped (`debug.auto-polish-skip`, `stale`); an answer that changes nothing
stores nothing. One automatic polish at a time per hub; a line landing meanwhile
runs it again after. Logged `debug.auto-polish` (lines, merged, polished, ms),
`debug.auto-polish-skip` (why: `flag-unread`, `flag-busy`, `no-user`,
`rpc-failed`, `stale`, or the main Worker's error such as `no-credits`),
`debug.auto-polish-refused` (the edit path's reason). A page with no user id
(an embed, a box) never asks. Tests: `unit/debug-hub-auto-polish.test.ts`
(the hub, with its timer fired by hand), `unit/auto-polish-model.test.ts`
(the contract and the metering).

### Echoes

The owner, 2026-11-14 20:2x JST: two phones with their mics open in one room.
Two kinds of copy still landed as his own lines: **(a)** the same sentence from
the other phone, later than the two-mic window or transcribed a little
differently; **(b)** Li reading a line aloud — an agent's reply, or his own
polished line read back — heard by the other phone and transcribed back as if
he said it (seen 20:3x JST: "表里机费，只表示进程活着，忙不忙要看 state", an
agent line re-entering as his). Flag **`voice.echo-dedupe`**
(`/dev/flags#voice.echo-dedupe`, on by default, audience owner).

**Where: the hub**, before an owner voice line (`source: "stt"`) is posted —
before the continuous-speech merge, so an echo never amends his line either.
`echoMatch` (`lib/echo-match.ts`, pure, no language rules: letters and digits
only, lower case) reads the thread's newest 40 lines:

- **other-device**: his voice line from another page (`label`) whose latest
  words are within `voice.echoWindowMs` (8 s), the same sentence (whole-line
  edit-distance similarity) or a stretch of it (best-matching substring), at
  least `voice.echoSimilarity` (0.8). His own page repeating itself is never
  an echo.
- **read-aloud**: an agent line that is read (not `quiet`) within
  `voice.echoReadWindowMs` (60 s) of landing, or his line polished (and so read
  back) within that window of the polish, with the new line a stretch of its
  text at the same similarity. The pages do not report what was read when to
  the hub (read progress stays on the page), so the window runs from the
  line's arrival / the polish: wide enough for a queued or long reading.

A line shorter than `voice.echoMinChars` (4) is never an echo. The flag and
config are read only when a line could match at all (cached 30 s).

**What happens to it.** Not posted: not shown, not read back, not polished,
never sent to a lane or a token listener, not in the account's history. It is
kept aside as `echo:<id>` (the newest 50) with `raw` = the text as heard,
`edited: {by: "auto", count: 0}` and `echo: {reason: "echo", kind, of, sim}`
(`EchoMark`, hub-side only), and logged `debug.echo` (`of`, `kind`, `sim`,
`gap`). **Undo**: `unmerge` with the echo's id (the page's, or a lane's
`edit --unmerge`) posts it after all, as heard (`debug.echo-undo`).

**Play reports** (flag **`voice.echo-reports`**, on by default, audience
owner; [echo-suppression.md](echo-suppression.md), layer (b)). His pages now
do tell the hub what they read aloud, as `playing` / `played` frames
(`play-report.ts`, hub clock), kept in the hub's memory only
(`voice.echoPlayKeepMs`, 120 s). A voice line from his other device that
overlaps one in time (`voice.echoSlackMs`, 1.5 s each side) and whose words
are inside it (`voice.echoPlaySimilarity`, 0.6) is a read-aloud echo, layer
`report`; the landed-time rule above stays the fallback, layer `landed`. A
`read-aloud` echo (either layer) is then **shown collapsed** on his pages —
its own `echo` frame and the `echoes` snapshot on connect, never a thread
line — with "This was me" (the same `unmerge`); `other-device` stays hidden.
The rows keep the newest `voice.echoShowMax` (50). Off = exactly the above.

## The live speech line

The owner, 2026-11-14 04:25 JST: the words being recognised while he speaks are not
a draft in the input box; they are the newest line of the log, with his avatar,
growing as he speaks, before anything is sent. Rules: `live-speech.ts`; drawing:
`DebugChat.tsx` (`liveRows`, `liveLine`).

- **What it shows.** While the draft is exactly the mic's (`pureDictation`) or
  empty, the spoken draft plus the dimmed interim tail is the live line, last in
  the log (and in the compact view, and floating over the minimized pill). It has
  a dashed outline and a small pulsing dot (still under reduced motion). The input
  stays empty, free for typing. Enter in the empty input still sends the spoken
  words; so does the join, as before.
- **Not a message.** It is never a `ChatMessage`: not stored, not sent, not read
  aloud; its key (`lk-live-speech…`) is never a hub id.
- **Typing while speaking.** A key, a paste, an IME composition, or a tap on the
  live line moves the spoken words into the input, caret at the end, and drops the
  join's pending send: from then on it is an ordinary draft. Sent unchanged it is
  still `source: "stt"`; edited, a typed line (`draftSource`, unchanged). A draft
  that already has typed text keeps everything in the input with the interim
  mirrored after it, as before.
- **Sent.** The live line becomes "Sending…" in the same paint the draft empties,
  and goes in the render where its echo arrives: a new owner line (or the line it
  amends, `continues`) containing its text. At most `HOLD_MS` (6 s) without one.
  A failed send leaves it as "Not sent" with a Retry.
- **Reload.** The draft, `pureDictation` and the half-spoken `interim` are kept
  (ui-store.ts); after a reload the restored spoken words are the live line again.
- Tests: `unit/chat-live-speech.test.tsx` (the rules, and DebugChat mounted in
  happy-dom).

## Continuous speech amends the last line

The owner, 2026-11-06 01:13 JST: "连续的语音输入应该能够有能力编辑已经发出去的消息", and 01:14:
later words carry what the earlier ones really were, so polish the whole passage
afterwards. Flag **`stt.merge`** at `/dev/flags`, default off. Off, nothing changes:
the hub stamps nothing, the page never asks. Rule and helpers:
`packages/debug-chat/src/voice-merge.ts`; hub: `merge`, `unmerge`, `passageEnd` in
`workers/push/src/debug.ts`.

**How it flows.** With the flag on the hub stamps an owner's voice line `mergeable`.
The page's next spoken line carries `continues: <that id>` when `mergeVerdict` passes
locally and no voice command ran since. The hub runs the verdict again and alone
decides. Yes: the line changes in place and its `id` and `at` stay the first part's.
No: an ordinary new line, as ever.

### When an utterance continues the last one

All of these, or it is a new line:

| Check                                                                                   | Why                                                                      |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| The thread's **very latest line**, by anyone, and `continues` names it                  | an agent's reply or ask card in between keeps it apart                   |
| Same page label (path + device), same `to`                                              | another device, or a page he moved to, is a new turn                     |
| Both `source: "stt"`, the earlier one stamped, not settled, not split                   | typed lines and friends' never                                           |
| No ask card open right before it, none answered since                                   | an answer stays its own explicit act                                     |
| No selection or files on either, neither through the wake word                          | such a line is about those, or a new turn                                |
| Neither is a short answer (`SHORT_ANSWERS`: yes, ok, 是, 行, はい…), nor tagged `other` | fragments cannot add up to an approval; a stranger is not his next words |
| Under `MAX_CHAT` joined, under `MAX_MERGE_PARTS` (40, a Durable Object value's bound)   | caps hold                                                                |
| The earlier line does not end in `? ？ ! ！`                                            | that ended it, however soon he went on                                   |

Then a **signal and its window**; no timestamps means no merge:

| Signal                                                                                                                       | Window                                             | Reading                                                    |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------- |
| `cut`: the capture hit `MAX_UTTERANCE_MS` (`t_cut`)                                                                          | next start ≤ `JOIN_WINDOW_MS` (2500) after its end | it never stopped by itself                                 |
| `open`: ends in a clause mark or no mark (`, ， 、 ; : …`, also `，。`)                                                      | same                                               | a text signal, read from punctuation classes, any script   |
| `quick`: a plain stop, voice-to-voice silence ≤ `redemptionMs` (1400), **and the Mac's voiceprint signed both lines as him** | as stated                                          | the 600 ms endpoint cut where the VAD's own would not have |

Neither window is new. `JOIN_WINDOW_MS` rejoined about 17 of 18 cut lines on his
clips (#357). `redemptionMs` is the silence the VAD itself treats as inside one
utterance. New marks on the line's timing: `t_speechStart`, `t_cut`.

**Why `quick` needs the voiceprint: the evidence.** 211 recorded finals in
`~/lianki-voice-clips` (2026-10-29 to 10-31, read as text and timestamps only):

- 195 of 210 end in a plain `。` or `.`, 11 in a question mark, 4 in no mark. "No
  sentence end" barely exists as a signal: STT stops every fragment. His own example,
  "那你能不能给。", ends in a stop.
- Gap plus plain stop alone would merge 83 of 181 neighbouring pairs. 66 of those
  involve junk (`The.`, `Yeah.`, room talk transcribed), and most of the other 17 read
  as room talk or separate things ("…这里跳转过去。" + "谁给你咖啡放名箱吗。"): noise restarts
  the VAD as fast as he does, and the clips' 800 ms pad hides anything finer. The
  blip guard drops most of the junk today, not the room talk.
- So a plain stop alone is not enough, and the signed tag is the one thing the voice
  path has that tells him from the room. Cost: with no print on the device (or the
  cloud STT, whose 1400 ms endpoint leaves no such gap anyway), only `cut` and `open`
  merge, and his example stays two bubbles there.

The count is a hand reading of a small, noisy, pre-guard set. The rule starts here
because a wrong merge is worse than two bubbles; `debug.merge` and
`debug.merge-refused` (with a reason) in `wrangler tail lianki-push` are what to tune
it from.

### Reopened: a posted line takes what follows

The owner, 2026-11-15 16:3x JST: "已经提交的语音消息是不是也可以继续贡献给识别窗口？" A line
whose run already ended on silence (passage end, settled, re-listened, the hub's polish
on it) still takes the speech that follows, instead of a new line starting. Config
**`stt.mergeReopenSec`** (`/dev/config`, default 20 s, 0 to 120, 0 = off; unreadable
in the hub = off), behind the same flag `stt.merge`. Rule: `reopenVerdict` in
`voice-merge.ts`; the page and the hub both ask `joinVerdict` (a live merge first,
then a reopen), and the hub alone decides, as above.

- **Open while:** his voice line, stamped, is still the thread's very latest line
  (his typed line, any agent's or lane's line, an ask card in between: closed), the
  next utterance starts at most the window after its last part ended (page clock),
  and reached the hub at most the window plus `MAX_UTTERANCE_MS` after it last grew
  (hub clock). Same page, same `to`, and every row of the table above except the
  signal and its window.
- **Closed by a hand on it:** an edit by a lane or by him (`eval.ts edit`), a summary,
  a passage, an echo, a removed line. Only `edited.by` `merge`, `auto` (the hub's
  polish) and `two-mic` reopen (`REOPEN_EDITS`).
- **Speaker:** stricter than a live merge, since the gap is no longer one utterance:
  both lines signed as him by the Mac, or neither tagged at all (no voiceprint on the
  device). One tagged and one not: a new line.
- **What changes on the line:** `mergeLines` as for a live merge, from the text as
  heard (`recheck.heard`, else `raw`): the old polish and the old Whisper reading go,
  `settled` goes, the parts grow. Logged `debug.merge` with `signal: "reopen"`
  (`reopened: true` when it had settled).
- **Once more, once:** its next passage end re-listens the whole merged run and sends
  one `polish-due`; the hub's own polish counts a line whose `edited.by` is `merge` as
  unpolished, so it polishes the reopened line once, at that passage end, never in
  between (still being spoken) and never twice.
- **Undo** splits it into every part as heard, the reopened ones too.

### An agent already on it

A busy beat does not stop a merge: `--ack` beats every line at once, so a beat
would block nearly all of them. Only a line it has _said_ counts. An agent working
on the first fragment hears `{type:"edited", text, parts, merged}` with the complete
text and **must read it again before it acts or replies**. Once it has replied, the
next utterance is a new line, which is also the way to tell it something more.

### What a listener hears

`{type:"edited", id, thread, text, raw, edited, parts, merged:{id, text}}`, the
existing event: `text` is the whole line so far. `eval.ts chat` prints it (`parts` as a
count) and `--ack` beats for it as for a new line. `edit --last` targets it as usual.
An undo: `{type:"edited", …, split:[{id, text, at}…]}`.

### Polish, once, when the passage ends

- A merge resets the text to the merged raw, so polish reads what was heard, never the
  last polish (errors do not compound). Every part stays in `parts`. `edited.by` is
  `merge`, `edited.count` still counts polishes only.
- While a merged line is being spoken an `edit` is refused (`still being spoken`). A
  polish that arrives after it is taken as sent (polish is unrestricted, 2026-11-14).
- The page sends `{type:"passage-end"}` after `PASSAGE_END_MS` (the same 2500) with no
  speech heard and no transcript out, only for a merged line. The hub settles the line
  and tells listeners `{type:"polish-due", id, text, raw, parts}`, once. **That is the
  lane's cue to run `eval.ts edit` on it.** After 30 s (`MAX_UTTERANCE_MS`) with no
  passage-end (a page gone) an `edit` is taken again, but nobody is told: the raw stands.
- No word rules (unrestricted). A merged line's parts are worth reading: a word later
  in the passage may correct an earlier one (流失 → 流式).
- `stt.polish` off: merges happen, no polish-due goes out, every edit stays refused.
- A single voice line polishes as before, at once. No polish-due, so no extra wake.

**Cost.** A lane's polish is its Claude turn; the hub's own ("Automatic polish"
below) is one cheap metered call per run. Today N fragments are N lines and up to N polishes. Merged, they
are N wakes (each `edited` is a wake, as the chat line was) plus one for `polish-due`,
and exactly one polish, however long the passage; flag off, nothing. A line's
polishes are not capped (2026-11-14), and a settled line takes no more parts but by a reopen ("Reopened", above), which costs one polish more. Hub: one flag
read per 30 s on voice lines (`flag()`'s budget is 60 a minute), one storage write per
merge, one uncached `flag()` read per passage for `stt.polish`.

### Whisper re-listens to the whole run

The owner, 2026-11-15 03:17 JST: "用 Whisper 整段重听 … 作为第二步 polish。然后 agent
的各种错字修复、大意理解、括号补充信息作为第三级 polish". Three readings of his speech:

1. **Streaming** (SenseVoice on his Mac), part by part, merged into one line as above.
2. **Whisper** (Large V3 Turbo, mlx-whisper on the same Mac): at the run's passage end
   the Mac re-reads the run's whole audio from its RAM ring and the line takes that text.
3. **Polish** (the hub's automatic one, or a lane's on `polish-due`) reads level 2.

Flag **`stt.whisper-recheck`** (`/dev/flags#stt.whisper-recheck`, on by default,
audience owner, read by the root layout with the dev grant); it needs `stt.merge`,
since only a merged line has a passage end. Config: `stt.recheckMinSec` (1.5 s),
`stt.recheckMaxSec` (60 s), `stt.recheckTimeoutMs` (8 s). Code:
`packages/debug-chat/src/whisper-recheck.ts`; the Mac's side is docs/local-stt.md,
"On-demand Whisper recheck".

- **When.** The page's passage end (`PASSAGE_END_MS` with no speech) for a merged line
  that nobody touched since the merge: not settled, not polished, not a passage, every
  part from the local STT. Its span, first part's `t_speechStart` to the last part's
  `t_speechEnd`, is within min and max. Otherwise the passage end goes at once, as before.
- **Asking the Mac.** `__lkMic.recheck()` (mic session v16) on the local STT socket in
  use, only while it is up (a new socket holds none of the run's audio):
  `{t:"recheck", auto:true, run:<line id>, fromAgoMs, toAgoMs}`. The window is sent
  as durations before now on the page's clock, so the Mac's clock never has to agree.
- **A run longer than `stt.recheckMaxSec`** (a reopened one, mostly): only its newest
  parts are re-read, those whose wall-clock span (first one's start to the last one's
  end) fits; `from` in the request's plan and the amend names the first. The parts
  before it keep the streaming text (level 1), and `recheck.from` says so. The Mac's
  ring holds only streamed audio, so a span that fits the wall clock always fits the
  ring: `--recheck-max-sec` (default 60) and `stt.recheckMaxSec` stay as they are.
  Only the newest part alone too long: `long`, level 1.
- **The answer.** `ok:true` with text, for this run, and the line still exactly as asked
  (same parts, same text): the page sends `{type:"passage-end", recheck:{id, parts,
text, engine, lang}}`. A failure, `recheck busy`, a timeout, another run, or a line
  that moved on: a plain passage end, the line keeps level 1. A part that joined while
  Whisper read sends nothing: the next passage end re-reads the longer run. One run is
  never asked twice at once.
- **The hub** (`passageEnd`, `applyRecheck`) checks it again on the stored line, then
  sets `text` and `raw` to Whisper's reading, `edited.by` stays `merge` (no read-back of
  a polish), and `recheck: {at, engine, lang, heard, text}` keeps the streaming text.
  Then it settles the line and sends `polish-due` with the new text: one LLM polish per
  run, after level 2. Pages and listeners hear one more `edited` (with `recheck`).
  Logged `debug.recheck` (lengths only) or `debug.recheck-refused` (why).
- **Undo** splits it back into the parts as heard; the reading goes with the merge.
- **On the page.** The message details (right click, long press, Enter) list the readings,
  "Heard while speaking", "Re-listened whole (mlx-whisper)" and "Polished"
  (`levelHeard`, `levelWhisper`, `levelPolished`, 16 locales); nothing else changes.
- **Cost.** The polish waits for Whisper, at most `stt.recheckTimeoutMs`. The audio never
  leaves the Mac's RAM. Tests: `unit/whisper-recheck.test.ts`, the hub's in
  `unit/debug-hub.test.ts` ("Whisper's reading…"), the Mac's in `test_recheck.py`.

### Undo

A small ↩ beside the sparkle on a merged line (`debug-chat-unmerge`). `{type:"unmerge",
id}` from an owner's page splits it back into the lines it came from, in their place in
the thread even after a reply, each with its own raw text, time, timing and speaker tag.
Honest about what the hub stores: nothing is lost, and a polish goes with the merge. The
split lines merge no further. It works with the flag off too.

### Voice commands, cues, guards

- **Commands.** A command is kept by a tap (`voiceTap`) before the chat sees it, so
  it never merges, and `micTaps().kept()` moves, so the lines around it stay apart.
- **Cue.** A line the page asks to merge plays `amend`, one soft note at half the send
  cue's level, under the send cue's switch and rules (voice-mode.md, "Cues"). The hub
  may still refuse (a reply on its way): then a new line came with the soft note. Rare,
  and not worth waiting a round trip for.
- **Hallucination guard, blips, voiceprint filter.** They drop a final before it reaches
  the draft, so a dropped line sends nothing and asks nothing. The line after it may
  still continue the one before: the dropped one was never said.
- **Speaker tag.** The weakest of the parts with all their signed words; a part with
  none leaves the line with none, so an unverified part never rides on a verified one.
- **Friends.** Their lines never get the stamp, and friends' lines still can never
  be edited (`friendChat` returns before any of this).

## Two mics, one line

Owner, 2026-11-14 02:15 JST: the mic open on his Windows PC and his Mac at once.
Each runs its own local STT and voiceprint and posts its own line, so every
sentence showed twice, a second or two apart, nearly the same ("同时发送着两个麦克风"
/ "同时发送的两个麦克风", an extra comma, a clipped start) with two speaker scores.

Flag **`stt.two-mic-merge`**, on by default (`audience: "owner"`); the window is
config **`chat.twoMicWindowMs`** (default 4000 ms, 0 = never). Both read by the hub
over `DebugSessions.flag()` / `.config()`, cached 30 s, and only when a line could
be a copy at all; unreadable = on, 4 s. Code: `packages/debug-chat/src/two-mic.ts`,
the hub's `twoMic()`.

- **Same utterance.** Before an owner voice line (`source: "stt"`) is posted, the hub
  looks at the owner thread's newest lines for his voice line from **another page**
  (a different `label`) whose latest words came within the window, saying the same
  sentence: letters and digits only, lower case, then an edit-distance similarity
  ≥ 0.8 (bigram Dice past 600 characters), or one inside the other while at least
  half its length. A merged line matches on any of its parts.
- **Which text stands.** The line the Mac signed as him (`speaker.decision: "me"`)
  beats one that is not; then the higher score; then the longer text. If the new one
  wins, the stored line takes its text, `raw`, `stt` and speaker tag in place, marked
  `edited.by: "two-mic"`, and pages and listeners hear the usual `edited` event;
  otherwise the new line is dropped. Either way there is no second line. A line that
  is already merged (`parts`) or polished by an agent is never replaced.
- **Never merged.** Typed lines; lines from the same page (the continuation merge
  above handles those); a line the Mac said is someone else's with one it did not;
  summaries, passages and hidden lines.

## Per-message voice details

**How a line's details open** (`MessageDetails.tsx`). A plain click or tap on a
line opens nothing: it is for reading and selecting the text, links and inline
controls keep theirs (owner, 2026-11-19). The details are the line's context action:
right-click (the context-menu key too), a long press on a touch screen
(`long-press.ts`, 500 ms held within 10 px; a control inside the line keeps its own
press), or Enter / Space on the focused line. Tests:
`unit/message-details-open.test.tsx`, `unit/long-press.test.ts`.

Voice inputs keep their recognition route and model inside message details, rather
than printing a long model label beside the text. The small voice mark opens those
details directly; later sentences in a grouped owner passage retain the ordinary
message-details action without repeating the speaker mark. The panel shows recorded
speaker decisions and scores, recognition and whole-run recheck models, polishing
actor, actual voices heard on this device, and the existing timing breakdown.
Missing observations remain absent: current settings do not establish which model
or voice produced an earlier message. The local recognition route identifies a
speech server, not the phone capturing the microphone. Private device slugs and
signed proof text are not promoted into the structured voice rows.

## Voiceprint: enrolment and delete by a tap

The chat menu's **Voiceprint** (owner pages with a local STT) opens a panel
over the bar (`VoiceprintPanel.tsx`, `voiceprint.ts`): enrol this device
(a consent card first, nothing captured until "I agree, start"), the
sentences to read, "Save to my account" / "Restore from my account" (the
features, never audio, encrypted in his account; flag `stt.voiceprint-cloud`),
and "Delete my voiceprint" (a confirming tap; the Mac and the account). The
print lives on the Mac, and a copy of its features in his account once he
saves it there; voice lines it verified as him get a small green
sound-wave mark (`VoiceMark`). The same rule as recording: starting enrolment and
deleting are taps, never voice. Details: [local-stt.md](local-stt.md),
"Voiceprint".

## Ask cards: approvals by a tap

The agent can ask with options instead of open text; the page shows them as
pills the owner taps (`packages/debug-chat/src/ask.ts`, `AskCard.tsx`).

```bash
bun scripts/dev/eval.ts ask --q "Deploy lianki-push now?" --opt "Deploy" --opt "Wait"
bun scripts/dev/eval.ts ask --to owner --q "Days?" --opt Mon --opt Tue --multi \
  --q "Time zone?" --opt UTC --opt Local --wait --timeout 900
```

- Wire: the controller sends `{type:"ask", questions:[{id?, question,
options:[{id?, label, recommended?}], multi?}], expiresAt?, to?}` (or one
  `question` + `options`); the hub answers `{type:"asked", id, askId,
thread}`. In `eval.ts` the first `--opt` of each `--q` is the recommended
  one; `--wait` waits for the tap (event-driven, no polling). Limits: 20
  questions, 8 options, a 7-day expiry at most.
- The page sends only `{type:"answer", askId, choices}`. The **hub** checks
  the ask is in that page's own thread, still open (one-shot, not expired)
  and that the choices fit it, then stamps `{choices, source:"tap", thread,
label, at}` on the line and sends `{type:"answered", id, askId, answer,
labels}` to the thread's pages and to the approved listeners; `eval.ts
chat` prints it as an `answered` line.
- A controller can never answer: `parseControllerMessage` refuses
  `type:"answer"`, so `source:"tap"` only ever comes from a page socket.
- Friends: `--to <email>` asks a friend in their own thread (they must have
  chatted once). They never see the owner's asks and cannot answer them; their
  answers reach listeners tagged with their `thread`.
- The card greys out after the tap, shows the choice, says "Expired" past the
  deadline ("Withdrawn" once the agent takes it back, below), and stays in the history. A page from before this change (no
  `onAnswer`) falls back to sending the choice as a typed line — that is
  **not** a tap-grade answer.

### Withdrawing an ask

An ask that became obsolete (the question was settled another way) can be
taken back, so the owner no longer has to tap it (owner, 2026-11-03):

```bash
bun scripts/dev/eval.ts withdraw 054357d6-db3 --no-pair   # by askId or message id
bun scripts/dev/eval.ts withdraw --last                  # latest open ask, owner's thread
bun scripts/dev/eval.ts withdraw fa1 --to friend@x.com   # a card sent to a friend
```

- Wire: `{type:"withdraw", id, to?}` (`id` is the askId or the line's id,
  validated in `lib/dev-eval.ts`); the hub answers and broadcasts
  `{type:"withdrawn", id, askId, thread, withdrawnAt}` to that thread's
  pages and the approved listeners (`eval.ts chat` prints it).
- Hub rules (`withdraw()` in `workers/push/src/debug.ts`): a live chat grant
  (never a pairing for a friend); only the thread named (`to`, as for `ask`:
  the owner's by default, else the friend's the card was sent to; a card is
  never found from another thread); only an agent line carrying an ask; only
  while open — answered, expired or already withdrawn is refused. It stamps
  `ask.withdrawnAt` on the kept line (an agent's own `ask` can never preset
  it: `parseAsk` drops it), so `askState` says `"withdrawn"` and a later tap
  is refused (`ask … is withdrawn`). `ask --wait` on that ask fails.
- Page: the card collapses to a greyed "Withdrawn" (`askWithdrawn`, 已撤回)
  with no options. It is never read aloud (speak-rules.ts rule 3): a line
  missed while hidden is not read on return, a reading under way stops, and
  the after-reload resume skips it. Compact mode drops it (only open asks
  show there).

**Security:** a hub-stamped `source:"tap"` answer from the owner's thread is
a high-confidence approval — a deliberate touch on the owner's signed-in
page. A voice line (stt) is **never** enough to approve anything sensitive:
it can be misheard, overheard or played from a speaker. A typed line is no
approval either. Ask with a card and act on the `answered` event.

### The up-arrow to a question above

Owner, 2026-11-06 15:32 JST: "liagent 提问滑过屏幕，如果上面有未回答的问题，我们要显示一个向上箭头按钮，点击跳到未回答提问".
While an open ask card has scrolled off above the log's view, a round up-arrow
(`debug-chat-ask-jump`) floats just over the bar; with several it shows their
number. Each tap goes to the nearest above and it is gone when none is. Rules:
`ask-above.ts`; DOM: `ask-above-dom.ts`.

- **Which count.** `askState` "open" only. An answer from any device arrives as
  the hub's `answered`, DebugEval stamps the line, and the card stops counting in
  that render. An expiry is read at the next render or tap: no timer for it, so
  a card past its deadline can stay counted until then, and a tap never goes to it.
- **Above.** One IntersectionObserver rooted at the log, its region running from
  the top edge (less `ABOVE_INSET_PX`, the fade) down past any history's end. With
  the plain view as the region, a card jumped from below the view to above it in
  one frame never intersects and is never reported. A card whose pills still show
  is not above.
- **Place.** Left of scroll-down's slot, shown or not: a jump brings that button up,
  and a second tap on the same spot must not land on it. While it shows, the newest
  run of lines keeps room beside it (`jumpRoom`: its end padding is the button's
  width and slot, its height at least the button's, its text at the bottom), so it
  covers no line or pill and the newest line still sits at the log's bottom. Never
  an empty row under the last line: that row (#641, `JUMP_ROW_PX`) grew the resting
  log from 70 to 106 px with 43 px blank under the newest line, the owner's
  2026-11-07 18:10 JST "滚动不在正确的位置，它的下面半个窗口是空的". Hidden under a
  panel, the + menu and the inbox. When a tap hides the arrow (or changes its
  count) the room goes or narrows and the run reflows; a card inside a long run
  of one sender's lines then moved up past the top, so for 1.5 s after a tap
  (`REALIGN_MS`) the tapped card is put back at the top in the same frame.
  The run goes to its room's bottom as a ROW (`flex-wrap` + `align-content:
flex-end`), never by `align-items: flex-end`: that sent the avatar to a long
  run's last line, away from its first (owner, 2026-11-09 13:42 JST, desktop).
  `bun scripts/dev/debug-chat-avatar-qa.mjs [--shots <dir>]` checks the newest
  run's avatar is on its first line (±2 px) and clear of the ETA bar, from Li and
  from the owner, short and long, with and without the arrow, at 1440×900 (panel,
  sidebar) and 390×844 (panel, full screen), light and dark.
- **At rest** the log is 3 lines, too short for a card, so a tap holds it open
  (`held: "open"`, via `wireLogHold`'s `onReady`), glass and all, until a press
  outside the chat, as a press on the history while typing does.
- **Not in compact mode.** The log is hidden there and the compact view shows the
  newest two open asks itself; a third and older has no arrow.

Checks: `bun scripts/dev/debug-chat-ask-jump-qa.mjs --shots <dir>` (silent browsers,
Chromium and WebKit, 390×844, light and dark); the rules in
`unit/chat-ask-above.test.ts`. `bun scripts/dev/debug-chat-newline-qa.mjs [--shots <dir>]`
checks that each new line (the agent's and the owner's) lands at the log's bottom,
readable, with at most a few px under it, with and without the arrow, and that the
arrow covers no line's text or pill (text rects), at 414×848 and 320×568, both engines
and themes, at rest and typing.

When the log looks wrong on his phone, `bun scripts/dev/chat-scroll-diag.ts` reads it
once through `eval.ts --no-pair` (read-only, never pairs): the log's box and scroll,
paddings, the newest line and the blank under it, the arrow, the bar, the open asks.

## Full screen

Owner, 2026-11-07 (speech, confirmed by repeating it): "给我的伙伴全屏". The open
chat can fill the whole app, on the iPhone home-screen app and on a desktop.
Rules: `packages/debug-chat/src/full-screen.ts`; unit tests:
`unit/chat-fullscreen.test.ts`.

- **Who.** Flag **`partner.fullscreen`** (`/dev/flags`, default off): on, every
  chat user gets it; off, only the owner's pages (`flag || owner`, the hub's
  verified `owner`). The root layout reads the flag once per request and passes
  it down (`OwnerBoots` → `DebugEval` → the widget's `fullScreen` prop). Never
  on another site (`embedded`: the userscript's widget, `/embed/partner`).
- **In by a drag, no button** (owner, 2026-11-09 18:25 JST: "no dedicated
  fullscreen button; it should happen when the input box is dragged to the very
  bottom"). **Drop zones** (owner, 2026-11-27; spec docs/chat-drag-ux.md): the
  moment a drag of the chat passes `chat.dragThresholdPx` (5 px), every zone a
  drop would act on shows, faint, with an icon and a label (`SnapOverlay.tsx`,
  `data-testid="debug-chat-snap"`), and the zone under the **pointer** shows
  its result as translucent seal-red glass growing out of the window (FLIP,
  `chat.snapHintMs` ≤ 200 ms, none under reduced motion; a `chat.snapHapticMs`
  tick on entry). One pure function decides both the drawing and the drop,
  `snapTargets(viewport, …)` (snap-targets.ts, unit/snap-targets.test.ts), on
  one viewport definition (snap-viewport.ts: the visual viewport plus the
  safe areas; 随身Li measures the host page). Zones: the **bottom strip →
  full screen**, the whole visible area at every width (`fullMode: "screen"`);
  the **right strip → the right sidebar** (≥ 35em; `fullMode: "side"`, at the
  saved dock width); the **bottom-right corner → Minimize**, the pill put in
  that corner; anywhere else, the top edge included, a free move. Sizes:
  `chat.snapZoneEdgePx`, `chat.snapZoneCornerPx` (shrunk on small screens).
  The menu and the double tap keep `fullMode: "auto"` (a sidebar when wide, as
  before). **Cancel** (codex review): the drag's start is a snapshot (place,
  open, full screen and its mode, dock width); Escape, pointercancel, a resize
  or rotation mid-drag, or a release off-screen put exactly that back and save
  nothing. Only the bottom and the right: the top edge would hide the history
  (18:26 JST). Inside 随身Li's lianki.com frame the chat does not drag
  (`movable={false}`): the userscript's shell (src/partner-frame.ts) moves it on
  the host page, with the same zones (only Minimize there). The grip also moves
  by the keyboard: arrows 16 px, Shift 48. The grip menu's **Dock right** row
  (wide screens) docks it without a drag.
- **Press, drag, release menus** (owner, 2026-11-27; press-menu.ts): pressing
  the +, right-pressing the grip (or a touch hold on it), or right-pressing a
  line (its details, where the browser opens a context menu on the press)
  opens the menu at once and follows the pointer: sliding over a row
  highlights it, letting go on it picks it (its own click), letting go
  elsewhere closes the menu, Escape cancels. Without a slide it is a plain
  tap or right-click: the menu stays for a separate click, and a + tap still
  toggles. A menu press never starts a window move (unit/press-menu.test.ts,
  unit/support/press-menu-mount.tsx). In full screen a drag on the grip
  or the bar's edge that goes `chat.fullLeavePx` (48 px) up leaves it
  (`dragLeavesFull`): the panel comes back, its own size, and follows the finger
  from there; a smaller wobble, sideways or down, stays. Without a drag (the
  keyboard, a screen reader): the menu's **Full screen** row (a double tap on the
  grip), `fullScreen` in 16 locales. The row is a switch showing both states,
  `[ On | Off ]` (`SealStamp`, the current half filled seal red; words
  `menuSwitchOn`/`menuSwitchOff` in chat-ui-locales.ts), `FullScreenMenuItem.tsx`.
- **The agent can flip it, visibly** (owner, 2026-11-15: "全屏时你帮我把菜单点开…
  高亮全屏按钮区域"): `lianki-dev ui fullscreen --on|--off` (eval.ts `ui`) sends
  `{type: "ui", op: "fullscreen", on}`; the hub relays it to that thread's pages
  like a wake (not stored) and answers `ui-done` with the delivered count.
  DebugEval passes it on as the window event `lk:chat-ui`; the chat restores
  itself if minimized (for `--on`), opens the menu, outlines the row in seal red
  and pulses it once (`CUE_MS`, 0.6 s; the outline alone under reduced motion),
  then flips it as a tap would (same `full` choice) and closes the menu
  (`ui-cue.ts`; unit/chat-fullscreen-menu.test.tsx). Ignored where full screen
  is not offered. The old ⤢ toggle over the panel's top
  corner is gone; the Gantt's own ⤢ is unrelated.
- **The way out** (owner, 18:25 JST: "an exit button is still needed"): a pill,
  ✕ and the words `fullScreenExit`, at the top corner under the notch, 40 px tall
  with the 40 px tap area (`tap-40`), focusable, AA in both themes
  (learning-partner.content.ts, 16 locales with context; `ui-strings.ts`
  en/zh/ja for hosts with no strings). Left by it, Escape or the menu row, the
  panel is as it was, where the drag dropped it (on the bottom edge).
- **Ways back.** The exit button, a drag up, Escape (after the tree's and the + menu's own
  Escape; it never turns the mic off), and Back: entering by a tap pushes one
  history entry through the host's `backToClose` (Lianki: `openBackToClose`,
  docs/ui-state.md "Back closes an overlay"), same URL so `?live=` stays.
  Full screen restored by a reload takes its entry at the first press or key
  (the browser may skip an entry pushed with no gesture), and reopened from the
  pill at once, so Back leaves full screen first there too (owner, 2026-11-08;
  `fullScreenBack`, unit/chat-fullscreen-back.test.ts). Left by the exit button, a drag up or
  Escape, the entry is consumed: no orphan, no double back. Minimizing to the
  pill leaves it; reopening comes back full screen, since the choice is kept.
- **Nothing remounts.** The same section, log, input and mic are restyled in
  place, so the thread, the draft, its focus and caret, and the mic are as they
  were. The line being read keeps its place on screen across the switch (as far
  as the log's scroll allows); at the end it stays at the end. The panel's own
  position is untouched, so the way back lands where it was.
- **Kept per device**: `lk:pref:chat-view` `full` (`chatPrefs`), never synced;
  other tabs on the device follow it through the `storage` event, as compact does.
- **Layout.** The box is the visual viewport, from `visualViewport` resize and
  scroll events (no polling): with the on-screen keyboard up (iOS shrinks and pans
  only the visual viewport) the box shrinks to the visible area, so the composer
  stays above the keyboard and the bottom safe area is not padded (`data-kb`).
  Pinch-zoomed, it is the layout viewport. The notch and landscape sides pad with
  `env(safe-area-inset-*)`; no horizontal scroll at 320 px. The log takes the
  height the bar leaves and always takes the touch.
- **Phone or sidebar** (owner, 2026-11-07 20:31–20:34 JST). Narrower than
  `SIDEBAR_QUERY`, `(min-width: 35em)` (his number, in em), full screen is the
  whole screen. Wider, it is a full-height sidebar docked to the right edge,
  `SIDEBAR_W` = `clamp(20rem, 32vw, 28rem)` wide by default (409.6 px at
  1280 before resizing), with a 1 px oklch
  left border. The page beside it stays usable: while it is up the page's root
  is padded on the right by its width (`--lk-chat-side`, `sidebarReserve`), so
  the page reflows clear of it and scrolls as ever. A host's own fixed bars do
  not reflow by themselves; they can read `--lk-chat-side`.
- **Resize the docked sidebar** (owner, 2026-11-14). Only `full && sidebar`
  exposes a vertical resize separator on the inner/left border; narrow phone
  full screen and floating panels do not resize. Dragging horizontally keeps
  the right edge fixed and clamps the width between the established 20rem
  composer minimum and the current visual viewport (the viewport wins if it
  is smaller). The border uses Pointer Capture, prevents focus transfer, and
  does not reach the grip's move/fold handlers. Pointer cancel, lost capture,
  blur, hiding the page or leaving the sidebar discard the preview; a tap
  alone does not save a fixed width. The release saves only the desired width
  in `ui-store.ts` `chatDock`, device-local `lk:pref:chat-dock`, never synced.
  Shrinking the viewport temporarily clamps its display without overwriting
  that preference; the page's right reserve follows the displayed width.
  Keyboard: focus the separator, Left widens, Right narrows, Shift uses a
  larger step, Home/End choose the bounds. The 40px hit area stays away from
  the composer, and is inset beyond the system back strip when the sidebar
  reaches the viewport's left edge. Existing grip move/fold behavior remains.
  Pure rules: `dock-resize.ts`; tests: `unit/chat-dock-resize.test.ts`;
  silent actual-widget check: `bun scripts/dev/debug-chat-dock-resize-qa.mjs`.
- **The bar spans it** (owner, 2026-11-07 20:30 JST: the input across the full
  width). On a phone the bar is the screen's width less the safe areas and the
  panel's own 0.5rem gutter (`fullBarSpan`); in the sidebar it is the
  sidebar's width, as the log. The cluster `[grip | + | mic]` is at its left
  (also on a left-edge, mirrored panel) and the input takes the rest.
- **Glass.** The typing glass with the sheet's tint and blur, covering the chat's
  area, which in full screen is the screen; nothing outside the chat is blurred.
  The bar keeps its own box there, and the `@/…` completions get theirs, since the
  glass behind them is the log.
- **Everything else as ever.** History scroll, scroll-down, the up-arrow to an
  unanswered ask (#641) and the cards, markdown, the mic, the + menu. Compact mode
  waits while full screen is up (it is for reading the whole chat) and applies
  again on the way back; the drag-on-the-bar full-screen log is not started (the
  drag only scrolls).

Checks: `bun scripts/dev/debug-chat-fullscreen-qa.mjs [--shots <dir>]` (silent
Chromium and WebKit, 414×896, 390×844, 320×568 and 1280×800, light and dark; the gate,
drop on the bottom edge (not the top, not short of it), the drag up out of it, the exit button (✕ and words, 40 px, AA, keyboard focus), the menu row, no enter button, the sidebar, the bar's and input's widths, overlaps, the page beside the
sidebar, draft, the same elements, the newest line on entering, side scroll, Escape,
Back, reload, an emulated keyboard, scroll-down, the arrow and a card). Not
covered by emulation: a real iPhone home-screen app's keyboard, its pan, and the
safe areas.

## Compact mode: only the last message while not typing

For talking to the chat by voice with less on screen (owner, 2026-11-01:
"相当于最小化模式或者只显示最后一条消息", "让他减少干扰"). While the input
does not have the focus, the open chat shows only its last message, one line
of at most two rows with the avatar (never the name), as the minimized
chat's floating lines do. The bar, the input, the mic and the live interim
transcript are unchanged and keep working.

- **The setting** is per device: the chat's menu → "Only the last message
  while not typing" (zh 不打字时只显示最后一条消息), kept in localStorage
  `lk:pref:chat-view` (`chatPrefs` in `ui-store.ts`), off by default and never
  synced. Turn it on in the window where you want it (the installed /words
  app), and it stays off everywhere else.
- **Whole chat back**: a tap on the input (focus) or on the compact line, or
  a vertical drag on the empty input (the full-screen log). The mic is push to
  talk now (docs/voice-mode.md, "Push to talk").
- **Folding again** (`compact-view.ts` `foldIn`): after the latest hold —
  1.5 s after the input's blur, 8 s after a tap on the line, 3 s after the
  last scroll or touch in the log, and a new reply's reading time
  (`dwellMs`). Never while typing, while the log is scrolled up, or with the
  menu, the tree or the full-screen log up. One timer, re-armed when it
  fires; scrolling only moves a ref, so nothing re-renders per scroll.
- **Ask cards** (above) that are still open show in full above the line (the
  newest two), their pills tappable; an ask that is the last message is the
  line itself, in full.
- **State tree**: when the tree has the log's place, it stays.
- **New lines shimmer** (owner, 2026-11-10; `shimmer.ts`): a reply that
  arrived live (not the history loading in, not the user's own line) gets
  one soft band sweeping across its text — in the log, the compact line and
  the minimized floating lines — lasting exactly its reading time
  (`float-lines.ts dwellMs`, the one source the minimized chat uses), then
  it is plain text. A mask, alpha only, so the colour and halo are kept.
  While ↑/↓ on the mic scrubs the minimized history, the lines shown pulse with
  the same band, ending `SCRUB_PULSE_MS` (two long-presses) after the last
  step. Off under prefers-reduced-motion and the app's "Turn off
  animations". Tests: `unit/chat-shimmer.test.ts`.

Checks and screenshots: `bun scripts/dev/debug-chat-compact-qa.mjs --shots

<dir>` (silent browsers, getUserMedia refused, 390×844, light and dark);
the rules in `unit/chat-compact.test.ts`.

## Folding: open, pill, tucked into the edge

The owner reviewed the fold redesign in Slack on 2026-11-04 (storyboard:
`stories/chat-fold`). The rules are in `packages/debug-chat/src/fold.ts`,
and the unit tests are in `unit/chat-fold.test.ts` and `unit/anchor.test.ts`.

- **Open → pill.** The mark (left of the input) folds the bar toward
  itself into the pill, and stays under the pointer. Unchanged.
- **Floating lines follow the pill.** They start at the pill's own side,
  so the side follows the way the bar folded. The screen third no longer
  decides it, which fixes "folds left but lines right-aligned". The
  floating box is still clamped on screen (`anchor.ts`).
- **The third level, tucked, is removed for now** (owner, 2026-11-07
  20:32 JST: "第三级别", the edge-snapped fold, useless, to be rethought).
  The mark steps open → pill → tucked no more: on the pill a tap on the
  mark opens the chat again, and a pill dragged flush against an edge stays
  a pill there. A device that saved `tucked` shows the plain pill and the
  saved value is cleared. The handle code below stays dormant until it is
  rethought; nothing reaches it.
- **The grip** (owner, 2026-11-07 20:34 JST: the handle did not look
  draggable). The mark is a six-dot vertical grip (its own SVG, `GripDots`),
  `cursor: grab`, `grabbing` while held, labelled `dragGrip` (16 locales,
  with context). Its 44 px touch area and place are unchanged. A primary mouse
  press drags immediately; right-click opens the existing menu anchored beside
  the grip. A touch/pen hold (config `chat.gripHoldMs`, default 500 ms) opens the
  same menu, cancelling the drag and suppressing the release click. Movement
  cancels hold-to-menu. A single click/tap still folds or opens; a double click
  or double tap now toggles the existing app-screen fullscreen layout. The
  standalone external iframe host's outer grip is separate and unchanged.
  `grip-gesture.ts` keeps these decisions and menu viewport bounds pure and
  tested with injected timers; no native browser fullscreen request is made.
- **Pill → open.** The pill's Li (part of the pill, not a new button) opens
  the chat again, as does the grip, the menu's Restore row or `chat.open`.
- **The handle (dormant).** Tucked, the chat left one thumb-sized handle. Its shape
  is set by `HANDLE_SHAPE` in fold.ts: `"half"` (a half circle bulging from
  the edge, the default) or `"square"` (a rounded square). The owner has
  not picked one yet. The handle's touch area starts `TOUCH_INSET` in from
  the edge, because on Android a horizontal swipe that starts at the edge
  is the system's Back. A tap brings the pill back, and so does a
  press-and-drag that starts on the handle (the pill then follows the
  finger). Nothing relies on pulling from the edge.
- **New messages while tucked.** A dot shows on the handle while anything
  is unread, and the newest line peeks beside the handle for its dwell. A
  tap on that line brings the pill back.
- **Left edge: everything mirrors.** After each drag the chat keeps to the
  edge nearest the box's centre. On the left edge the row runs right to
  left: the mark sits on the inner side, the bar folds right, the lines
  end at the pill's right edge, and the chat tucks into the left edge.
  When the mirroring changes, the box shifts so the pill stays put.
- **Kept per device**: `lk:pref:chat-fold` (`tucked`, `edge`) in
  localStorage, never synced. Open or minimized stays in `lk:debug-chat-open`.

Browser checks: `bun scripts/dev/debug-chat-fold-qa.mjs [--shots <dir>]`
runs them in silent browsers at 390×844, with getUserMedia refused.

## Always findable

Owner, 2026-11-14 (~01:00 JST): for a signed-in user with the Learning
Partner (`partner.ai-reply` on), the chat can fold but never disappear.
The rules are in `lib/partner-entry.ts`; the tests are in
`unit/partner-entry.test.ts`.

- **Nothing closes it.** The chat has no close button. The menu's Minimize,
  the grip and a drag all fold it to the pill at most, so the pill's Li is
  always on screen (`foldNext` never steps past the pill; the tucked handle
  stays dormant, see "Folding"). Should a close or hide control ever be
  added, it folds the chat instead of removing it.
- **Debug mode does not decide it.** `chatWanted(debug, partnerOpen)` is
  DebugEval's `chatOn`: turning debug mode off with the hidden 7/10-tap
  toggles never takes a partner user's chat away. Those toggles still turn
  the developer parts on and off, and for a `dev` holder (who gets the chat
  only in debug mode) they stay his switch.
- **A row in the sidebar.** "Learning Partner" (the `learning-partner`
  name, 16 locales) sits at the top of the desktop sidebar and of the phone
  drawer (Menu on the bottom island), above Pinned and Recent. A tap opens
  the chat, unfolding it as the pill's Li does (`openChat`, `chat.open`).
  It shows for every partner user, and for any other signed-in user in
  debug mode. A guest never sees it, and with `partner.ai-reply` off nothing
  changes for users.
- **How the nav knows.** The root layout puts `data-chat-viewer` on
  `<html>`: `partner` (flag on, signed in, no `dev`), `member` (signed in
  otherwise), absent for a guest. The `nav.drawer` island reads it
  (`usePartnerEntry`), so its contract is unchanged.

## Typing glass: the chat box frosts while typing

Owner, 2026-11-02 on /home: "帮我背景玻璃化，在我在这里打字的时候"; corrected
2026-11-03: "打字时的背景模糊应该只用于聊天框那一小块区域，不要全屏背景模糊".
While the chat's input has the focus (the `typing` state), the chat box's own
area gets a glass background (`data-testid="debug-chat-typing-glass"`, a child
of the box at `-z-10`, `-inset-1.5` past its edge, rounded): a light oklch tint
in the page's tone under `blur(12px) saturate(1.4)` (`-webkit-` too, for iOS
Safari), with a 1px oklch hairline ring. It covers the whole panel, the
shown messages and the input together ("包括输入框和显示的消息"). Only the box: the page around it
stays sharp, and nothing catches taps (`pointer-events: none`), so the page
stays usable while typing. Rules and look in `typing-glass.ts`.

- **Not full-screen.** #425 first shipped a full-screen frosted layer with a
  tap-catcher; the owner corrected it the next day. Do not bring it back.
- **Fade** 150 ms both ways; none under reduced motion. It stays mounted and
  goes `visibility: hidden` after the fade, so at rest it is not painted.
  Without backdrop-filter, or under reduced transparency, the tint goes
  near-opaque (0.9).
- **Backdrop root:** the box sits at `opacity-60` at rest, and an ancestor
  under opacity 1 would stop the blur from seeing the page. While typing
  `focus-within` makes it opaque, so the glass blurs the page as it should.
- **One frame** (owner, 2026-11-03: "点进输入框、对焦之后……里面那个框框就没必要继续显示了";
  "尽量减少视觉上的嵌套数量"). While the glass is up it is the frame: the
  bar's own box is not drawn inside it (`barInGlass`: border transparent with
  its 1px width kept, no tint, no blur of its own), so caret, placeholder,
  mic and + do not move and the concentric geometry is unchanged. It fades
  with the glass; at rest the bar's resting border is back. In the same
  spirit nothing inside the glass draws a second box: the `@/…` completions
  are plain rows on the glass, the attached-selection chip keeps only its
  rail (`AttachChip flat`), the + menu has no border (its shadow is its
  edge), and its "soon" tag is plain text. Kept: the target chip's border
  (its colour names the node) and round buttons (their shape is the
  affordance).
- **The full-screen log, too** (owner, 2026-11-03 20:50 JST: "在输入框上拖动的这个全屏背景模糊").
  A vertical drag on the mic or the empty input no longer puts a sheet over
  the whole page. The same glass stays up and grows with the log: from the
  mic it is the panel (the log grown upward, and the bar); from the empty
  input, where the log leaves the flow for its own box, it is that box plus
  the same few px of edge (`glassAroundLog`). While it spans the log it takes
  the old sheet's stronger tint and blur (`SHEET_SCRIM`, `SHEET_FILTER`; the
  contrast checks in `unit/sheet-contrast.test.ts`), and the box goes opaque
  so the blur sees the page. Beside the log the page stays sharp.
  With the mic on, the bar never steps aside (owner, 2026-11-13): the box
  ends above it (`fullLogBox barTop`), so the mic button stays in sight to
  turn it off while he scrolls.
- **Under the finger** (owner, same evening: "开始拖动之后的输入框/聊天内容老是不在一个位置").
  Under the touch slop (`AXIS_LOCK_PX`) nothing moves, so a tap is still a
  tap. Past it, the switch to the full-screen log runs at once
  (`flushSync`), before the first move scrolls the log: its layout effect
  holds the line he was on where it was at the press, and when it ran after
  that first scroll it undid it, so the log lagged the finger by the slop
  for the rest of the drag. Now the lines keep their offset from the finger
  from the press to the release (inside the joystick's dead zone). Scrolled
  up, the release lands where he left it; at the end, a short drag springs
  back to the newest line (#443).
- **Not** minimized. Also
  on other sites (the userscript): it covers only the box, so the host page
  is untouched. Only on focus; glass while a draft waits unfocused would be a
  follow-up.

Checks and screenshots: `bun scripts/dev/debug-chat-typing-glass-qa.mjs
--shots <dir>` (silent browsers, 390×844, light and dark); the rules in
`unit/chat-typing-glass.test.ts`. The drag: `node
scripts/dev/debug-chat-drag-qa.mjs --shots <dir>` (iPhone 390×844 and
Android 412×915, light and dark): no backdrop-filter past the chat panel
during or after a drag on the input or the mic, and the finger-to-line
offset constant within a pixel from the press to the release. `shot.ts` cannot show it (no
backdrop-filter in DOM-to-image); use the QA script's shots.

**The + menu counts as typing** (owner, 2026-11-05 01:39 JST). While the +
menu, or the file picker it opened, is up, the panel leaves its faint idle
look (opacity 60%) and the glass is up, exactly as for a focused input. One
condition, `inputInUse` in `typing-glass.ts`, feeds both `showTypingGlass`
and `panelOpaque`; the menu closing (or the picker answered or dismissed)
ends it, as a blur does.

**The history drags while typing** (owner, 2026-11-05 01:52 JST, iPhone
PWA on /words). The log is click-through at rest, so with the keyboard up a
drag on the history went to the page behind it. While the input has the
focus or the mic is on, the log takes the touch (`LOG_TOUCH` in
`log-surface.ts`: `pointer-events: auto`, `touch-action: pan-y`,
`overscroll-behavior: contain`); the input keeps the focus, so the keyboard
stays. At rest it is click-through again (a press-and-hold engages it too:
"The history is glass until it is engaged" below). Checks: `bun
scripts/dev/debug-chat-typing-scroll-qa.mjs` (WebKit and Chromium, 390×844
touch).

## Markdown, safe HTML and links in a line

Owner, 2026-11-06 00:05 JST. Every line (log, compact, floating, a polished
line, its raw text) goes through `rich-text.ts`: `marked` to an HTML string,
the browser's inert `DOMParser` to a tree, an allowlist walk to a plain data
tree, and `RichText.tsx` to React elements. There is no
`dangerouslySetInnerHTML` and no HTML string reaches the page, so only an
allowed tag with allowed attributes can come out. No `style`, `class`, `id`,
`on*` or `data-*` attribute ever passes; script, style, iframe, object, form
and the like go with all that is inside them; another unknown tag gives way to
its text. With no `DOMParser`, or if anything throws, the line is plain text
with its links.

**Tiers** (`lineTier`), from what the hub stamps, never from the text:

| Tier       | Who                                                                                     | Gets                                                   |
| ---------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `html`     | an agent line with the hub's `ownerGrant`, in the owner's thread, not embedded          | markdown, the HTML subset, images from `IMAGE_ORIGINS` |
| `markdown` | everyone else: friends, the partner AI, his agents in a friend's thread, his own typing | markdown; raw HTML shows as text, an image as its alt  |

`ownerGrant` is set only in the hub's `say`, when the thread is the owner's:
that is, by a pairing he approved. A sender cannot set it: the hub builds each
line field by field. The partner AI's lines and friends' lines never have it, and
AI output is untrusted because a prompt can inject into it. A line kept from
before this has none: markdown. It stays on a stored line after the pairing ends.

**Links.** `chat-links.ts`: http(s) and bare `lianki.com/…` only. Punctuation,
closing brackets and scripts written without spaces end a URL; a host that is not
ASCII is not a link, so none reads as ours. A tap or context menu on a chat
link opens `ChatLinkMenu`: Open, Copy link, System menu. The last action calls
`navigator.share({url})` when available; otherwise it is a normal anchor to
press and hold for the browser's options. Selecting text by dragging a link
opens nothing. Actions never open the surrounding message's details.

On preview.lianki.com, `sameOriginHref` (`link-destination.ts`) maps production
Lianki URLs to the current origin with the path, query and hash intact. An
explicit `?site=prod` or `#prod` keeps production as the first destination.
Preview Lianki links also offer Open on production; external URLs have only
the three normal actions. Production and other origins do not rewrite URLs.
The menu displays/copies/shares the effective URL. The message itself keeps
its address as written: a labelled `[docs](https://…)` shows `docs (https://…)`.

Open routes through `onOpenPage` for this origin, or a temporary normal anchor
outside the message tree: the app's existing ExternalLinkGuard still sees
external navigation and applies its account policy. This is not a bypass.
All new menu words live in `chat-ui-locales.ts`, mirrored by chat-ui.content.ts,
in 16 locales with context. Links elsewhere on the page are unchanged.
The link carries `pointer-events-auto` because the history is click-through
at rest (log-engage.ts); the text around it stays glass. A table or code block
scrolls in its own box and takes the pointer only while history is engaged.

**Read-aloud** reads `spoken`, not `m.text` (`spokenOf`; DebugEval's `speakReply`
and the resume): the words without markup, a link's label not its URL, table cells
joined with commas, code blocks left out (a line of only code says nothing). A bare
URL is read as it always was. Each text keeps its offset in `spoken`, so the sentence
highlight (`sentenceRanges` over `spoken`) lands on the same words the voice reads,
across bold and links.

Tests: `unit/link-destination.test.ts`, `unit/chat-links.test.ts`, `unit/chat-rich-text.test.ts` (the sanitizer
corpus, tiers, read-aloud; happy-dom's parser), the stamp in `unit/debug-hub.test.ts`
and `unit/partner-ai.test.ts`.

## Message widgets: buttons, a calculator, a slider, a table

Owner, 2026-11-14 23:2x JST: a message can carry a calculator, buttons and the
like. An agent in his own thread (a pairing, or one of his own lane tokens)
writes a fenced block:

    ```lianki-widget
    {"type": "buttons", "title": "Which first?", "options": ["Review", "New words"]}
    ```

and the chat draws it with its own components (`message-widget.ts`,
`MessageWidget.tsx`). The spec is JSON, checked field by field; nothing in it
runs. Kinds: `buttons` (`options`, up to 8, one segmented row), `calc`
(`expr`, an editable box with a live result from a small arithmetic parser,
never `eval`), `slider` (`label`, `min`, `max`, `step`, `value`, `unit`),
`table` (`columns`, `rows`, up to 30). Every control only puts text into his
reply box (after what he has typed); he sends it himself. A widget is not
read aloud and not in the one-line views.

An invalid spec, a line in a friend's or household thread, his own typing, an
embed (`widgetLine` in rich-text.ts), or the flag `chat.message-widgets` off: the block shows as the code it is.
Script widgets (a sandboxed iframe, granted per lane) are the mini apps'
(docs/mini-apps.md), not this. Tests: `unit/message-widget.test.ts`.

### HTML widgets: inline by default, a sandbox only for script

Owner, 2026-11-25: JSON is too narrow, use HTML; it can be self-contained.
The same agent lines (`widgetLine`) may carry a ` ```lianki-html ` block.

- **No script: drawn inline** (`html-inline.ts`, `HtmlInline.tsx`). An
  allowlist walk like rich-text's: layout and text tags, tables, `details`,
  and form controls (`form`, `label`, `input` minus password and file,
  `select`, `textarea`, `button`, `output`, `progress`, `meter`). Dropped:
  `script`, `style`, `iframe`, `object`, `embed`, `link`, `meta`, `base`,
  `svg`, `math`, every `on*`, `class` (the page's utility classes could cover
  the chat), remote images (data: images only), and any style property outside
  a short box-only list (no `position`, `z-index`, `transform`, `url()`).
  ids are prefixed per widget, so `label for` works and nothing collides.
- **Forms as written.** `action`, `method`, `formaction` and `formtarget` are
  kept as data, never as real attributes: a submit never navigates, opens a
  window or makes a request. It becomes his line in his own thread,
  `↳ <action>: name=value, …` (`formLine`), so the posting agent gets it with
  the action string as its routing key. If he is typing, it joins his reply
  box instead. `formtarget=_blank` opens nothing.
- **Script: off.** A widget with script in any form (`<script>`, an `on*`
  handler, a `javascript:` URL or form action) is drawn inline like the rest,
  its script stripped, under a short note (`widgetScriptsOff`). It never gets
  an iframe. Review 2026-11-26: a `srcdoc` frame with
  `sandbox="allow-scripts allow-forms"` and a CSP of `'none'` could still
  navigate itself (`location.href = …`) and so send data to any server; CSP
  does not cover a frame's own navigation. `html-widget.ts` / `HtmlWidget.tsx`
  are kept (tested, not rendered) for that work. Re-enabling script widgets
  needs proven no-network containment in every browser, for example a frame on
  a separate sandbox origin that blocks every navigation by a response header.

Tests: `unit/html-widget.test.ts` (his form example as the first fixture, the
usual XSS vectors, sandbox attributes and CSP, the thread boundary).

### Voice fill: filling a form widget by speaking

Owner, 2026-11-26: he speaks into the normal mic ("first name Sam, last name
Sample"); the agent that posted the form fills it for him to check. The agent
answers with a patch in his thread:

    ```lianki-fill
    {"line": "<the form's line id>", "fields": {"fname": "Sam", "lname": "Sample"}}
    ```

The chat (`widget-fill.ts`, `FillChip.tsx`) applies it once to that line's
form by field name and shows the patch as a chip, "Filled 2 fields · show
form": a tap scrolls to the form and outlines the filled fields. Same boundary
as widgets (`widgetLine`): both lines are agent lines in his own thread. A
patch never adds a field and never touches hidden, disabled, read-only or file
inputs, including those inside a disabled fieldset. A fill never submits:
sending is always his own tap on the form's Submit button; a `"submit"` key
in a patch is ignored, on every page and every replay. Values go in through the native setter and an input event, so
the page's uncontrolled inputs and Android keyboards agree. Tests:
`unit/widget-fill.test.tsx`.

## Copying a message

Owner, 2026-11-05 01:34 JST, iPhone PWA on /reader: "这里复制不了". The chat
box is click-through (`pointer-events: none` on the section, so the page
under it stays usable) and the log inherited it. iOS will not long-press
select text that does not take the pointer, so there was no Copy. #537 made
each line take the pointer; that made the lines catch the wheel and clicks
meant for the page, so since the owner's 13:00 JST note below the lines are
selectable (`LINE_SELECTABLE` in `copy-line.ts`: `user-select: text` with
WebKit's prefix, the touch callout on) but take the pointer only while the
history is engaged. Long-press (or a mouse drag) and the platform's Copy do
the rest: a per-line copy button shipped in #537 and was dropped the same
night (owner, 2026-11-05 02:00 JST: selectable text is enough). The reader's
combo-click selection (`use-reader-select.ts`) ignores taps and selections
inside `[data-debug-chat]`, so copying in the chat never opens the reader's
card or clears what is selected there.

### The history is glass until it is engaged

Owner, 2026-11-05 13:00 JST, Mac Chrome on /books: with the input not
focused, a wheel or a click over the history must reach the page under it.
One rule, `logEngaged` in `log-engage.ts`: the history takes the pointer
(`LOG_TOUCH`: wheel and drag scroll it, its lines select) while

- the input is in use (focused, or the + menu / its file picker up), or
- it is **held**: a **press-and-hold on the history** (500 ms, the
  platform's long-press, within 10 px) engaged it and selected the line
  under the finger ("rest": the log keeps its height, so the line stays
  under the finger); or a press on the history while typing ("open": the
  press blurs the input, and the log stays open, glass and all, with no jump
  to the newest lines, so the drag selects what it started on); or a
  selection is open in the chat. A press anywhere outside the chat drops it.

The mic being on does **not** engage it (owner, 2026-11-10, iPhone on
/reader): with the input not focused, a drag over the history scrolls the
page underneath. At rest the log is no scroll box either
(`overflow-y-hidden`; code still scrolls it to the newest lines, and a wheel
over the bar moves it), so a drag that starts on a link or a card in it pans
the page, while a tap on that link or card still works. Full screen, the log
takes the touch as when typing.

At rest nothing in the history takes a pointer (the polish mark, sent files,
links and ask-card buttons keep theirs), so a wheel scrolls the page and a click
lands on it. **How to copy now:** press and hold a message (mouse or
finger): it is selected; ⌘C / Copy. Or tap the input first, then
long-press / drag a line as before. On the phone a second long-press on the
selected line brings up iOS's Copy menu if it did not show by itself.

The hold is seen at the window (`log-hold-dom.ts`), since the log takes no
events at rest: a pointerdown inside the log's box starts one `HOLD_MS`
timer; a move past the slop, the release, a cancel or a scroll stops it.
No polling. While a touch hold may be under way (and for the rest of a fired
one) `data-lk-chat-holding` on `<html>` turns the page's text selection and
touch callout off outside the chat, so the platform's own long-press does
not select the page under the finger; a mouse press is left alone until the
hold fires, so a drag-select on page text under the history still works.
The click that ends a fired hold, and its context menu, are swallowed: the
hold never presses the page's button under it.

Checks: `bun scripts/dev/debug-chat-passthrough-qa.mjs --shots <dir>`
(silent, Chromium and WebKit 1280×800 mouse, light and dark, a tall page
with a button under the history: at rest the wheel scrolls the page and a
click reaches the button; focused, the wheel scrolls the history, the page
stays, the input keeps the focus, a drag selects part of a line and the log
stays open; the hold selects the line without clicking the button; a click
outside makes it glass again; Chromium 390×844 touch hold over CDP). `bun
scripts/dev/debug-chat-copy-qa.mjs --shots <dir>` (390×844 touch: computed
`user-select` and `pointer-events` on a line at rest and focused, its text
selecting, no copy button, + menu opacity); the rules in
`unit/chat-log-engage.test.ts` and `unit/chat-copy.test.ts`.

### A selection started in the chat stays in the chat

Owner, 2026-11-05 11:05 JST, Mac Chrome: a drag from a chat line that went
past the box selected half the page. `select-fence.ts` (decisions, pure) and
`select-fence-dom.ts` (listeners, installed once per page by each mounted
`DebugChat`), event-driven only:

- A press on a line's text (the history engaged: see above) arms the fence and puts `data-lk-chat-selecting`
  on `<html>`; a style rule then makes every element outside the chat (not
  its ancestors, not an embed's shadow host) `user-select: none`, so the drag
  has nothing out there to take. It stays up while the selection that press
  made is open (iOS's handles move it with no press of their own), and drops
  on the first press outside the chat, before the page's own selection
  starts. A tap on the chat's buttons never sets it.
- On every `selectionchange`, a selection anchored in the chat whose focus
  has left it gets its focus put back at the chat's first or last selectable
  text: the way the pointer left (above or below the box, or the line it
  started on), else document order.

WebKit keeps a scripted focus in non-selectable text as it is in the DOM but
selects none of it; Chromium moves it and the clamp puts it back. Selections
outside the chat are untouched; the reader's hook already ignores ones
anchored in the chat. Checks: `bun scripts/dev/debug-chat-select-fence-qa.mjs`
(silent, Chromium and WebKit, mouse drags up and down out of the chat over
page text, a handle-like scripted move, then a drag on the page);
`unit/chat-select-fence.test.ts`.

## Quiet lines

Every agent line is shown; what changes is whether it is also read aloud.
There is no time of day in it, and no setting
(owner, 2026-11-01).

**Which `say` to use** (agents, read this):

| Line                                                                     | Command                   | Read aloud                     |
| ------------------------------------------------------------------------ | ------------------------- | ------------------------------ |
| FYI, progress, "deployed", "PR opened", deploy notices, anything unasked | `eval.ts say --quiet "…"` | never                          |
| the answer to what he just said or asked                                 | `eval.ts say "…"`         | yes, by the page's usual rules |
| an ask card (approval needed; `eval.ts ask`, PR #384)                    | `eval.ts ask …`           | yes, like a plain line         |
| a withdrawn ask card (`eval.ts withdraw`)                                | `eval.ts withdraw …`      | never (nor read on later)      |

Default to `--quiet` whenever the line is not a reply to him. `--loud` is
deprecated: `eval.ts` still accepts it and prints a note, and the line goes
as a plain `say`.

**Wire.** `{type:"say", text, quiet?: true}`. The hub
(`parseControllerMessage` in `lib/dev-eval.ts`) keeps `quiet` only as
boolean `true` and drops anything else (an old `loud` included). It copies
it onto the `ChatMessage`, so pages get it live and in history, and logs it
in `debug.say`.

**On the page** (`packages/debug-chat/src/speak-rules.ts`, gated in
`voice.ts` `gateVoice`), on top of the usual rules (speaker toggle on, plus
the mic on, a phone, the mic used on this device, or the input focused):

- **Manual mute while listening:** the read-aloud menu row stays usable with
  the microphone on. Turning it off immediately stops the current and queued
  replies and silences new replies, while microphone capture continues.
  Its saved setting remains off after a microphone restart. Hot-loading a new
  widget guards the existing shared voice session without replacing capture.

- **A phone: the toggle alone** (owner, 2026-11-10): on a touch device
  (voice-bg.ts `isDesktop` false) every reply is read with the speaker
  toggle on, focused or not: the focus rule needed the keyboard up, so a
  reader on /reader heard nothing. The menu row says "Replies read aloud"
  (`ChatStrings.readAloud`).
- **Mic used here, sticky** (owner, 2026-11-04: "最近用过 mic 输入的话，回我的打字消息也要用语音"):
  once the mic has been on, replies are read with the toggle on whether
  the input has focus or not, typed lines included (localStorage
  `lk:agent:voiced`; it was sessionStorage, which an iOS PWA relaunch
  clears). There is no time window: it lasts until he turns "Replies read
  aloud" off, which clears it; his mute always wins. On a computer the menu
  row says "Replies read aloud (mic used)" while it holds, "Replies read
  aloud while typing" (`ChatStrings.readAloudTyping`) when only the focus
  rule applies.
- **iOS unlock, any tap on the page** (owner, 2026-11-10 23:48 JST: on
  /reader his replies were silent again): iOS WebKit drops every
  `speechSynthesis.speak()` with no event until the page has spoken once
  inside a user gesture, and each page load starts locked, including a
  debug device's reload after a deploy. The chat unlocked only on a press on
  the chat itself, and the dropped sentence held the queue forever, so that
  reply and every later one stayed silent. Now any tap or key on the page
  unlocks it (`speech-unlock.ts`; a touch's pointerdown is no activation, so
  its pointerup or click is the one used), and a sentence that has neither
  started nor is speaking or pending after `SPEECH_REFUSED_MS` (1 s) counts
  as refused: logged `{ev:"voice-refused"}`, the reading waits as "blocked"
  and the next tap anywhere reads on from it. Tests:
  `unit/speech-unlock.test.ts`, `unit/voice-session.test.ts` ("iOS dropping
  speak()"). Playwright's WebKit on macOS has no such restriction, so no
  browser check can show it.
- **Reconnect**: replies sent while the socket was down come back only in
  the `history` frame; the newest agent line past the last one this page
  saw is read (speak-rules.ts `missedReply`). The first connect of a page
  reads nothing: old history is never read aloud.

1. **Quiet** (`quiet: true`): never spoken, even with the mic on.
2. **Hidden page or locked screen** (`document.visibilityState` "hidden"),
   **on a phone**: never spoken (the browser would not let it). On a
   computer this rule is off: see "Background tab on a computer" below. Hiding the page also stops a
   reading under way. When the page is visible again, the newest line that
   arrived while it was hidden is read once (not a backlog); the lines left
   unread show a small note, "not read aloud: the page was in the
   background" (`ChatStrings.notReadHidden`, `data-testid="debug-chat-unheard"`).

A line kept silent is logged as `{ev:"voice-silent", why}` (quiet, hidden)
on the voice session's log, and a missed line read on return as
`{ev:"voice-missed"}`. Quiet lines carry `data-volume="quiet"` in the log,
for tests; they look the same.

**Background tab on a computer** (owner, 2026-11-04: "pc页面切走不要马上停语音";
`packages/debug-chat/src/voice-bg.ts`, unit/voice-bg.test.ts). A computer is
a fine primary pointer that can hover (`(hover: hover) and (pointer: fine)`).
There, switching to another tab or window stops nothing, with no grace
period: the mic keeps listening and the reading goes on until he stops it.
The paths that used to stop it, all now phone-only on a computer:

| Path                                    | What it did on hide                                          |
| --------------------------------------- | ------------------------------------------------------------ |
| `voice.ts` `gateVoice` visibilitychange | `voice().stop()`: the reading and its queue                  |
| `speak-rules.ts` `silenceHere`          | every new line silent while hidden                           |
| `DebugChat.tsx` hide effect             | stopped the reading (mic off)                                |
| `DebugChat.tsx` reading-left mirror     | froze the "read on next page" queue                          |
| `DebugEval.tsx` hub socket `wanted()`   | disconnected 30 s after hide: no lines out, no replies in    |
| `local-stt.ts` `visible()`              | a dropped STT socket waited for the page to be visible again |

The hub socket now stays while the voice is busy (mic on, speaking, or
queued; `keepHub`), and the local STT socket reopens on its close event
while hidden (`sttMayReopen`): events only, the existing backoff, no polling.
Audio frames go out from the audio callbacks, not timers, so timer throttling
in hidden tabs does not hold them back; Chrome on a computer keeps a running
AudioContext and speechSynthesis going in a background tab (Safari may
interrupt it). Echo cancel is the mic track's own and is unchanged.

**The title hint.** While the voice runs in a tab he is not looking at
(hidden, or the window unfocused), the tab title starts with
"🎙 Lianki voice on · " (🔊 when only reading; `voiceBgWords` in
ui-strings.ts, en/zh/ja), besides the browser's own mic indicator; it goes
when the voice stops or he is back (`app/components/useVoiceTitleHint.ts`).

**One tab listens.** Another Lianki tab turning its mic on takes the voice
over (`debug-chat-tabs.ts` `onTakeover("mic")`): this tab turns its mic off,
stops reading, and so shows no hint. A tab he newly focuses takes over a
hidden tab's reading with the mic off (`onTakeover("focus")`); a mic tab
keeps the voice whichever tab is focused.

**Phones** keep the old behaviour: hiding stops the reading and silences
lines, and the hub socket idles out; mobile browsers suspend background
audio and the mic anyway.

**No voice on the device.** With the output on "speech" (the default), a
reply in a language speechSynthesis has no voice for (some Android Chromes
report `getVoices()` = 0) is read through the cloud (`/api/words/tts`,
`voice-out.ts`) instead of staying silent; it is logged with
`fallback: "no-voice"`. The cloud's `<audio>` element is unlocked in the
first gesture on such a device.

**Hot-loadable.** The gate wraps `reply` on the shared voice session
(`globalThis.__lkVoice`), so a hot-loaded widget applies these rules even
under a deployed DebugEval that still calls `speakReply(text)` without the
line.

**Cleanup.** An older build kept a time-of-day setting under
`lk:agent-quiet-hours`; the gate removes that key once on load
(`dropRetiredKeys`), so nothing of it is left on his devices.

Tests: `unit/speak-rules.test.ts` (the rules, the gate, the missed line, the
cleanup), `unit/voice-session.test.ts` (the no-voice fallback),
`unit/debug-hub.test.ts` ("say --quiet"), `unit/dev-eval.test.ts`,
`unit/node-args.test.ts`.

### Supersede and interject

Owner, 2026-11-13 23:5x JST: a later line often makes the earlier ones moot,
or more urgent, so he wants to hear it first. A `say` can cut into what his
page is reading aloud, in one of two ways (`say --supersede` or
`--interject`, eval.ts, `lianki-dev say` and `lianki chat say`; one of the
two, never both). It is stored on the line as `cut: "supersede" |
"interject"`; both hubs (`parseControllerMessage` in `lib/dev-eval.ts`, the
token `say` in `workers/push/src/token-chat.ts`) refuse any other value.

| flag                 | use it when                                      | on his page                                                                                                                                  |
| -------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `--supersede` (打断) | the new line makes your earlier ones moot        | your lane's line being read stops; your lane's unread lines are dropped; the new one is read. Other lanes' lines are untouched.              |
| `--interject` (插嘴) | it is urgent, but the earlier lines still matter | the line being read (any lane) pauses at its sentence; the new one is read next; then the paused one goes on from there. Nothing is dropped. |

Rules (`voice.ts` `reply`, `cut`, `speakerOf`): only a line that arrives
**live** (DebugEval's chat frame passes `{live: true}`) cuts in; a line from
history, a missed line read on return, or a reading resumed after a reload
never does. "Same lane" is the line's `lane` (or its `【lane】` prefix), else
a lane token's name, else its agent id, else main. A line already read is
untouched, and every line stays in the log; only the reading changes.
Interjections in a row are read in arrival order before the paused line. A
quiet superseding line still cuts its lane's reading but reads nothing; a
quiet interjection does nothing. The read-progress mirror follows both
(`onDrop`, `onInterject`; read-progress.ts `drop`, `insert`). Tests:
`unit/voice-cut.test.ts`, `unit/dev-eval.test.ts`, `unit/debug-hub.test.ts`,
`unit/token-chat.test.ts`, `unit/lianki-dev-cli.test.ts`,
`unit/lianki-cli.test.ts`, `unit/node-args.test.ts`.

## Lanes and voices

Several agents talk in the owner's chat — the chat lane (main), codex and
agy — and he tells them apart by ear and by eye (owner, 2026-11-07). One
table holds all of it as data: `packages/debug-chat/src/voices.ts` (`LANES`,
`VOICES`). A lane has a voice id, a name tag and a mark (a small SVG on an
oklch disc, `LaneMark.tsx`); main has no mark, so its lines look as before.

**Which lane.** A line's `lane` field (`eval.ts say --lane codex`, default
`$LIANKI_LANE`), else a leading `【codex】` / `【agy】` in its text. The prefix
is then taken off what is shown and read (the name tag says it). A line
with neither is main, exactly as before. `say --voice main|calm|bright`
reads one line in another voice (or one of its own: "A line's own voice"
below). The hub checks both ids and stores them with the line.

**Device voices** (speechSynthesis). Main, the chat lane, is cute: a
young, bright voice with a cat-girl feel (owner, 2026-11-07 20:34 JST) — the
first natural voice it prefers (Meijia, Lili, Nicky, Samantha, O-ren, …),
else today's pick (`pickVoice`), always at pitch 1.1. The others each take a different installed voice _model_ — another name,
never a Compact/Enhanced variant of one already in use — in four passes: a
natural voice the lane prefers by name, any natural voice, a preferred
Eloquence voice (Apple's Reed, Flo, …: robotic, but a different model), any
Eloquence voice. Novelty voices (Bahh, Zarvox, …) are never used. Only when
nothing is left does the lane reuse main's voice at its own pitch and speed.
A language's other locales that read it the same way are data
(`SIBLING_LOCALES`: zh-TW for zh-CN, not Cantonese zh-HK; en-GB/AU/… for
en-US).

| lane  | voice  | prefers (any language)                     | last resort        |
| ----- | ------ | ------------------------------------------ | ------------------ |
| main  | main   | Meijia, Lili, Nicky, Samantha, O-ren, Sora | (pitch 1.1 always) |
| codex | calm   | Li-mu, Daniel, Otoya, … then Reed, Rocko   | pitch 0.8, ×0.92   |
| agy   | bright | Lili, Tingting, Karen, Kyoko, … then Flo   | pitch 1.4, ×1.06   |

**Cloud voices** (`lk:voice-out` = cloud). Where an engine has several
voices for the language the lane gets its own speaker: Workers AI Aura-2,
English (main `luna`, codex `orion`, agy `thalia`) and Spanish (`celeste`,
`nestor`, `carina`),
asked as `/api/words/tts?…&speaker=` (the route keeps only speakers the
table names; a recording is skipped; an Aura-2 failure answers with MeloTTS,
never nothing). Everywhere else the cloud has one voice (MeloTTS), so the
clip plays at the lane's own speed — `shift` main 1 (his reading speed as it
is), codex 0.88, agy 1.2 — always with its pitch kept, the last resort. No
pitch shift (2026-11-07): on the owner's iPhone a pitch-free clip through the
voice context stalled mid-word (currentTime frozen ~200 ms, "续续" dropped),
and he does not want pitch tweaks. The pre-rendered Kokoro/VOICEVOX/Piper clips are fixed texts and are
not used for live lines.

The owner's mute, quiet lines and the hidden-page rule are unchanged: a
lane changes which voice reads a line, never whether.

Tests: `unit/voices.test.ts` (lane resolution, voice picks on fake voice
lists including this Mac's, fallbacks, the cloud speaker and shift, the
route's speaker, `say --lane/--voice`).

### Agent avatars

Owner, 2026-11-14: an agent that joins his chat (an API token, `lianki mcp`,
the remote MCP) gets an avatar automatically, or sets its own as plain SVG,
never an image link.

- **Known lanes** (`LANES`: codex, agy) keep their marks.
- **Any other token** gets a generated mark (`svg-avatar.ts autoMark`): an
  oklch disc whose hue is FNV-1a of the token's name (trimmed, lower case)
  mod 360, with one of `AUTO_GLYPHS` (triangle, square, ring, plus, diamond,
  bars, hexagon, chevron, cross) picked by the same hash. Same name, same
  mark, on every device.
- **Its own SVG**: `op: "avatar"` on the token chat API (`chat:write`;
  `lianki chat avatar`, MCP `lianki_chat_avatar`). lianki-push sanitizes it
  (`sanitizeAvatarSvg`): ≤ 4 KB (`AVATAR_MAX_BYTES`) before and after; no
  DOCTYPE/ENTITY/CDATA/processing instruction; one `<svg>` root, ≤ 200
  elements, ≤ 16 deep; elements `svg g path circle ellipse rect line polyline
polygon text tspan title` only (any other is dropped with its subtree:
  script, style, foreignObject, image, use, a…); attributes only from
  `AVATAR_ATTRIBUTES` (geometry, `d`, `points`, `viewBox`, `transform`, `fill`,
  `stroke`, `stroke-*`, `opacity`, `fill-opacity`, `font-size`, `font-weight`,
  `text-anchor`, `dominant-baseline`), each with a strict value shape; colours
  are keywords, hex or colour functions of numbers (no `url()`, no `var()`);
  no `&` in any attribute value; text only in text/tspan/title, only the five
  XML entities and numeric ones. The output is written fresh (`xmlns` added,
  every value escaped), kept once as `avsvg:<sha256>` in the DebugHub's
  storage, and named on the token's record (`part:<tag>`). Lines carry only
  the reference (`avatar`), never the markup. `svg: null` clears it.
- **Drawn** by reference: the page fetches `GET /api/version/chat-avatar/<sha>`
  (content-addressed, immutable, `image/svg+xml` with a `default-src 'none'`
  CSP), sanitizes it again, and draws it as an `<img>` of a `data:` URL (an
  image never runs script or loads anything). While it loads, or if it
  fails, the generated mark.
- **MCP badge**: a call whose `x-lianki-client` is `mcp/<ver> tool=…` or
  `mcp-remote/<ver> tool=…` marks its line `client: "mcp"`; the name tag shows
  a small "MCP" badge after the name (`LaneMark.tsx McpBadge`).
- A token line whose lane is not in `LANES` shows its name as a tag and loses
  the `【name】` prefix in the log (`withTokenName`); what is read aloud keeps it.

### Who is here

Owner, 2026-11-14: right of the connection chip (the link icon, over the
input), small overlapping avatars of everyone in this thread
(`PresenceStack.tsx`). Simplified 2026-11-16 ("为什么我们有好几个方框头像…能不能给它简化一点？";
then "按钮和「实时监听」这种文字太多了"):

- **The stack** draws avatars only for those who can answer now (live
  listener lanes, tokens, people): most recently active first,
  `chat.presenceShown` (default 3, `/dev/config`) of them, then "+K". Every
  lane-registry row in state `reader` (listed even when it has not read
  lately, `presentList`) is **not** an avatar: they are one small chip
  "+N read-only" (`peopleReadersChip`) at the end. The summary / label reads
  "小克, coco +1 · +3 read-only".
- **The panel**: one row per live participant — avatar, name · role
  (`roster.ts laneRole`: config `chat.lanes`, else `LANES`), and a strip of
  state icons in place of words like "实时监听" (`icons.tsx`, Phosphor-like,
  drawn here):
  - listening, one segmented group with all three states visible, the one in
    effect filled seal red: **ear** hears live (all lines, or his only),
    **bell** woken only when named (reader), **closed eye** not listening
    (muted). Drawn only when the lane registry gives a mode.
  - then two abilities (owner, 2026-11-16: three groups in all, listen / talk /
    act, in words a 13-year-old knows, no "eval", "code" or "scope"): **speech
    bubble** can read and answer you (one icon: answering means it reads, so
    there is no eye), **hand** may operate the page for you (the eval grant).
    Not allowed = the same icon struck through and grey (`Icon slash`). Only
    what the page knows (`presence.ts knownState`): talk = the hub's
    `perms.post`, else posted a line (muted: no); act only from `perms.eval`.
    Unknown = no icon, never a guess.
  - **busy**: a slow turning seal-red ring around the avatar, in the stack and
    in the panel (`BusyRing`), while its agent works; with reduced motion a
    still, full ring; stuck = a still amber dashed ring. From the lane row's
    `busy` / `stuck` (lane-registry.ts), which the lanes manager sets from the
    agent's live output (docs/lane-listen.md, "Who is busy"). The "…" details
    say it in words (`peopleBusy`, `peopleStuck`).
  - a tap on any icon shows its one-line meaning under the row (also its
    hover title / label).
    The read-only lanes fold into one row "3 read-only lanes"
    (`peopleReadersRow`) that opens to plain names (no avatar, role or icons).
    Each row's **"…"** holds the rest: activity ("reading now", "here since"),
    and for the viewer's own tokens Rename, Picture and Remove (below); a
    reader that is the viewer's own token keeps a "…" for the same. Invite is
    one quiet row at the bottom. Every control is ≥44px tall.

- **Who counts** (`presence.ts presentList`, built in the hub): a token with a
  listening socket open (`lianki chat listen`, an MCP wait on a socket); a
  token that read the thread (`op: "read"`, or a wait that reads) within
  `chat.presenceReadMin` (default 5); anyone whose agent line is within
  `chat.presenceSpeakerMin` (default 30) — known lanes with their marks, main
  as the host's agent. A revoked token never shows again.
- **Pushed, never polled**: the hub sends `{type:"present", list}` to the
  thread's pages on every join (socket auth, a read), leave (socket close,
  revoke), post, owner change, and when a window ends (the Durable Object
  alarm, set for the next expiry). Each page gets its own list: the token's id
  only on the pages of the account that owns it.
- **Look and touch**: hover (mouse) or one tap (touch) shows a one-line summary
  ("agy, codex, mcp-bot +2"); a click, a double tap or Enter opens the panel:
  the rows above (activity behind each "…").
- **Managing**: for the viewer's own tokens a row's "…" offers Rename,
  Picture (one segmented choice: Generated / Its own / Paste an SVG, sanitized
  on the page and again in the hub) and **Remove**, which asks once, then revokes the token through
  `/api/token` (the same path as /my/preferences; another account's token is a
  404), so its socket closes at once and it leaves the list. The owner's name
  and picture are kept on the token's record and win over the agent's own
  (`effective`); the panel shows which is in effect. **Invite** links to the
  token form prefilled for a chat-only agent (`/my/preferences?new-token=chat-agent`:
  name, chat:read/write/ask, 7 days; nothing is made until he taps Create) and
  shows the connect snippet (the MCP URL with `Authorization: Bearer <token>`,
  and `npx -y lianki mcp`).
- Lanes on eval.ts listeners (no token) show once they post; they have no
  Remove (their grant is ended from the connection chip).

Tests: `unit/agent-avatars.test.tsx` (sanitizer, generated mark, presence
order/expiry/cap, the read-only chip, `knownState`, the state icons, the hub's
avatar op, presence pushes, owner override, Remove closing the socket,
rendering) and `unit/presence-stack.test.tsx` (the panel in a DOM: "…" menus,
icon states and their meanings, the folded readers row).

### A line's own voice

Owner, 2026-11-07 22:34 JST: one line can name the exact voice it is read
in, so he hears candidates for Li by just receiving them. `say --voice`
(eval.ts and `lianki-dev say`) takes, besides `main|calm|bright`:

| id               | what plays                                                                                      |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| `device:<name>`  | that voice of the phone (speechSynthesis), as it is; **even when his output is cloud**          |
| `melo:<lang>`    | the cloud's MeloTTS voice of `en es fr zh ja ko` (the clip asked in that language)              |
| `aura:<speaker>` | a Workers AI Aura-2 speaker of the table (`luna orion thalia` en, `celeste nestor carina` es)   |
| `eleven:<id>`    | an ElevenLabs **public preview clip** (its own words, not the line's), straight from ElevenLabs |
| `local:<name>`   | reserved for Mac-local engines (Kokoro, VOICEVOX): refused until one is built                   |

One strict parser (`voices.ts parseLineVoice`) is used by the CLI, the hub
and the page: an unknown kind, speaker, language or ElevenLabs id is
refused, never guessed. A device name is checked only for shape (letters,
digits, spaces, `()（）._'’-`, ≤ 64), since each device has its own; it matches
the exact name, then any case, then the same model at its best grade
(`device:Meijia` finds "Meijia (Enhanced)"). **Never silence:** a device
voice this phone lacks reads the line in its lane's voice by the usual
route; a cloud voice with no cloud output, or an ElevenLabs preview that
cannot play (refused before a tap on iOS, gone), reads it in the lane's
voice too. The same words in another voice are a new line (the 10-minute
re-delivery check keys on voice and text), so a demo in three voices plays three
times.

**Finding ids:** `eval.ts voices --no-pair` (or `lianki-dev voices`) reads
each open debug page's `speechSynthesis.getVoices()` once over the eval
channel (read only, never a loop) and prints them as ids, zh, ja and en
first, with the cloud's list; `--cloud` prints the cloud's list without
asking any page.

**ElevenLabs.** Paid voices, not wired into Li: no key, no generation, no
copy in R2. Only the premade voices ElevenLabs lists to anyone
(`GET /v1/voices`, no key) with a preview on its public storage are in
`ELEVEN_PREVIEWS` (Jessica, Sarah, Bella, Matilda, Alice, Lily, River, all
English). The community library the chat lane found (Lulu zh-TW, Kaori,
Pipi, Kano ja, Auri en) lists voices and previews only to a signed-in
account (checked 2026-11-07: "You must be logged in to use filters" / "to
fetch more than 3 voices"), so none of those is here. Their storage sends no
CORS headers, so a preview plays on its own element, not through the voice
context (which would play it as silence); `unlock()` primes that element in
the same tap. The app sets no `media-src` CSP, so nothing needed opening.

**On a box** (docs/box-oauth.md) the chat reads lines the same way: the
line's `lane` and `voice` reach `speakReply` as on lianki.com, and
`/api/words/tts?…&speaker=` goes to lianki.com through the box's fetch. Two
differences, found 2026-11-07: the gate's CORS answer exposed no app header,
so the page could not read `X-Voice` and took every lane clip as fallen back
to the one voice (fixed: `access-control-expose-headers: X-Voice,
Retry-After, Content-Disposition`; and a missing X-Voice no longer counts as
a fallback); and `lk:voice-out` is per origin in localStorage — it is the
synced pref `chat-voice.out` (docs/prefs-sync.md), so the box takes his
account's value after its first prefs pull, and until then reads with
speech. A `device:`/`aura:`/`melo:` voice ignores the output mode either way.

## The + menu: add to Lianki, attach the page selection

The round **+** at the start of the chat input (owner, 2026-11-03) opens one
menu in three groups (`packages/debug-chat/src/AttachMenu.tsx`, `attach.ts`):

- **Add** — the app's Create actions (add a link as a card, words from an Anki
  deck, import cards, AI words). The bottom island registers them with
  `setAddItems`; while a chat input with a + is on the page
  (`announceChatAttach`, event `lk:chat-attach`), the island's own ＋ is not
  shown. Anyone without the chat (not in debug mode, a blocked friend) keeps
  the island's ＋. Search still lists the same actions.
- **Attach to message** — a registry (`ATTACH_KINDS`), one entry per kind, so
  each new kind lands in its own change. **Page selection**; **File** and
  **Photo, video or audio** upload to the inbox (below, "Attachments and the
  inbox"; "Coming soon" where the host gives no uploads). URL import is the
  Add group's "Add a link as a card".
- **View** (查看) — **State tree** (状态树): toggles the state tree, as the
  bar's tree button did (owner, 2026-11-03: "状态树功能藏到加号里"; the bar
  has no tree button now, so it is `[mark | + | mic | input]`, and minimized
  `[mark | Li | mic]`). A `menuitemcheckbox`, checked while the tree is open, with
  the eval/preview sessions' count; while there are any, the + shows a small
  dot (pulsing when code just ran), so they are not lost with the button. The
  button's sideways drag through detents is gone; a tap on a chip opens it,
  and ←/→/↑/↓ on a focused tree row move the focus. Minimized there is no +:
  the mark's menu (double tap) has Tree. In the cross-site iframe (no attach)
  or while the chat is unavailable, the + is still there, holding only View.

**Page selection.** A phone clears the page's selection the moment the chat
input takes focus, so the widget remembers the last non-empty selection made
outside the chat (`createSelectionMemory`, on `selectionchange` and a
capturing `pointerdown`): an empty selection after a press in the chat keeps
it; a press anywhere else on the page lets it go; it also goes after 30 min,
when the chip's × is tapped, and when the line is sent. Never captured: a
selection inside the chat (`[data-debug-chat]`, the embed's shadow host
`[data-lk-chat-host]`), password and one-time-code/card fields, and anything
inside `[data-sensitive]` / `[data-lk-sensitive]` (any page may mark a part).

Choosing it puts a quote chip above the input (one line; a tap shows it whole;
× drops it). It is kept with the draft in `lk:ui:chat` (`attached`), and sent
with the **next line only** as `context: {selection, path, title, host?, location?}` —
`selection` ≤ 2000 characters, `path` without query or fragment, `host` only
on another site (`cleanContext` in wire.ts, applied by the page, the hub's
`parsePageMessage` and the session store). The hub stores it on the line in
the sender's own thread — a friend's selection stays in their thread — and
logs only its length. The log shows it as a small quote above the line;
`eval.ts chat` prints it in the JSON line as `"context"`.

**Selection location.** Captured with the selection, before focusing chat:
the nearest heading, a unique bounded block selector, offsets in that block's
UTF-16 text, up to 160 characters before and after, and a document-coordinate
rectangle plus the viewport/scroll snapshot in CSS pixels. Fields carry their
locator and value offsets only, never their unselected value. Broad page
containers and blocks containing private, chat, field or hidden content do not
provide surrounding text. Coordinates describe that moment; text context is
more useful after the page moves. Missing metadata stays absent (including
unsupported selections); it is never inferred. Identical text at two locations
updates the remembered anchor. The listener receives the structured location,
and the built-in partner receives the same bounded reference data in its prompt;
its characters count towards the credit reservation. Query strings and fragments
remain excluded. Chat-history storage still omits the entire page context.
The attachment chip and sent quote display only the selected text, including
when expanded; page and location metadata do not appear in hover tooltips.
The structured context sent to listeners and the partner is unchanged.

## Attachments and the inbox

Every signed-in account can paste, drop or pick files of any kind into the
chat. They are uploaded at once, kept in that account's private **inbox** in R2
`lianki-blobs` (no other bucket), and the agent reads them from there.

**In the widget** (generic: `packages/debug-chat/src/files.ts`,
`FileChips.tsx`; nothing product-specific). The host passes `files`
(`ChatFiles`): `upload(file, onProgress, signal)`, `url(ref)`, and optionally
`maxBytes`, `list()` (items + usage), `remove(id)` and `actions(ref)` (host
buttons on a file). Without `files`, File and Photo/video/audio stay "Coming
soon" and paste/drop do nothing.

- **Paste** a screenshot or a copied file into the input; **drop** files
  anywhere on the chat box (while files are dragged into the window, an
  overlay over the whole box takes the drop, so a file never lands in the
  input as its name); or pick with **+ → File** / **Photo, video or audio**.
- Each file is a chip above the input: thumbnail (images, a local object URL)
  or its extension, name, size, a progress bar, × to drop it before sending
  (aborts the upload). Too big for `maxBytes`: refused before upload.
- A line waits for uploads still running and goes when they are done; files
  alone send after the usual pause, with their names as the text. The line
  carries `attachments: [{id, name, type, size}]` (`cleanAttachments`, at
  most 10) — refs only, never bytes.
- In the log, an image of a safe type (png, jpeg, gif, webp, avif) shows as
  an `<img>` from the host's URL; anything else is a download chip. Names are
  text; nothing a user sent is rendered as HTML.
- **+ → Inbox** (View group) lists the stored files, newest first, with the
  usage line at the top ("12 MB stored · 3 files"), a **Delete** per file
  (confirmed: "Delete for good?"), and the host's actions — here an Anki
  package (`.apkg`/`.colpkg`) gets **Import as a deck** (导入为卡组), which
  opens `/words/import?inbox=<id>`; the import page fetches it with the
  owner's session and opens it as if dropped (the usual import into his own
  word list). The same action shows under the line that carried the file.

**On lianki.com** (`lib/inbox/`, `app/api/my/inbox/**`). Every signed-in
account has its own inbox; guests get 404 and keep coming-soon file actions.
The chat passes `files` for every authenticated `account`, not only `dev`.
Changing accounts aborts pending uploads, removes their names/thumbnails,
closes the old inbox and ignores late callbacks. No other `/api/dev` gate changes.
The old `/api/dev/inbox/**` URLs are exact thin forwards, preserving existing
widgets and the agent's single-use ticket downloads.

**Every user's lines carry their files** (owner, 2026-11-26). The page sends
`attachments` for every signed-in account. On a non-owner thread the hub keeps
a ref only after the main Worker (`DebugSessions.threadFiles`,
`lib/inbox/thread-files.ts`) confirms the id is that thread's account's own
stored file, with name, type and size from the row; another account's id, an
unknown one or no answer is dropped (the line still goes). A lane token
(`chat:read`, never eval) can read a file on a line of its own thread with
`lianki chat attachment get <id>`: the hub checks the id is on a line of the
token's thread, the main Worker (`DebugSessions.threadTicket`,
`lib/inbox/thread-ticket.ts`) checks the file is that thread's account's and
mints a single-use 60 s ticket (scope `thread`, hashed apart from an agent's).
No listing of a user's other files.

| route                       | what                                                                                                 |
| --------------------------- | ---------------------------------------------------------------------------------------------------- |
| `POST /api/my/inbox`        | raw body, `x-file-name` (URI-encoded), `content-length` required; streamed to R2 (hashed on the way) |
| `GET /api/my/inbox`         | his files and usage (settles accrued storage cost)                                                   |
| `PATCH /api/my/inbox`       | `{ids, line}`: the chat line they were sent with                                                     |
| `GET /api/my/inbox/<id>`    | the file: his session, or an agent's or a chat token's ticket in `x-inbox-ticket`                    |
| `DELETE /api/my/inbox/<id>` | his own session only; the object and the row go                                                      |

- **Keys**: `inbox/<user id>/<yyyy>/<mm>/<id>` (`lib/inbox/keys.ts`); the name
  never goes into a key. D1 `inbox_item` (id, owner, name, type, size,
  sha256, created, processed, line id, ticket hash/expiry) and
  `inbox_usage` (`db/migrations/0035_inbox.sql`).
- **Sniffing** (`lib/inbox/sniff.ts`): the stored type comes from the first
  512 bytes, never the browser's claim; HTML/SVG/XML are stored as
  `text/plain`; PE/ELF/Mach-O/`#!` are flagged. An `.apkg` is a zip.
- **Serving**: `Content-Disposition: attachment` for everything but the safe
  image types, `nosniff`, `CSP: default-src 'none'; sandbox`, private `no-store` responses (including account switches).
  No public URL: his session, or a single-use 60 s ticket.
- **Caps** — live `cfg()` keys in `lib/config.ts`: `inbox.maxFileBytes`
  (public, also `publicCfg()` in the picker), `inbox.maxDayBytes`,
  `files.quotaBytes`, `inbox.uploadsPerMinute`. Defaults: 20 MB per file,
  200 MB per rolling 24 h per account, 5 GB stored per account (the account's
  file space at /my/files, every source together; owner 2026-11-26), 30
  uploads/min per account per isolate. Over the space, an upload answers 413
  `storage-cap` with `used` and `max`, and the chat says both. Accounts do not
  spend each other's rate window. D1 checks stored/day caps atomically with
  the item/usage write, so concurrent uploads cannot bypass either cap.
  `0077_inbox_upload_log.sql` keeps only id/account/size/time: deleting a file
  does not refund the rolling upload cap. Expired entries are pruned on that
  account's next upload; pre-ledger items still count without double-counting.
  Concurrent deletion only decrements storage usage once.
- **Writes** are same-origin (the existing sameOriginWrite guard), and all
  list/read/link/remove operations get the account from the session, never
  a request-supplied user id. R2 keys stay under that account's prefix.
- **Cost, by usage** (owner, 2026-11-04: "按用量扣莲（上传和存储）"):
  `lib/inbox/charge.ts` `chargeInbox`, the same seam as the AI gloss's
  `chargeAi` — it records the real R2 cost in USD (list prices in the
  config: Class A per upload, Class B per download, storage GB-month); the
  debit goes there once the credit unit is final. Storage accrues as bytes
  stored × time since `inbox_usage.settled_ms`, settled at every upload and
  delete and when he opens the Inbox view — nothing polls.
- **Retention**: none automatic. A file stays until he deletes it.

**Next dev / R2** (`lib/inbox/body.ts`). Workers retain streaming via
FixedLengthStream. Bun Next dev lacks that upload primitive and cannot transfer
Miniflare's workerd response stream (`DataCloneError: invalid transferList`;
Next's error formatting obscures it with a readonly-property rejection).
Only there, bounded uploads become ArrayBuffer and downloads call the R2
object's own `arrayBuffer()` method, executing in workerd rather than reading
the proxy stream. A 1.6 MB local R2 regression reads the complete bytes repeatedly
without that rejection; production does not buffer downloads.

**The agent** remains restricted to chat files of accounts holding `dev`,
including when spending a ticket after a grant was revoked. A normal account's
private files cannot be listed, downloaded or marked processed by the agent.
`bun scripts/dev/eval.ts inbox …`, with the saved grant:
`inbox` lists `{id,name,type,size,sha256,at,processedAt?,line?}`; `inbox get
<id> [--out dir]` asks the hub, which calls the main Worker's
`DebugSessions.inbox` over its service binding for a single-use ticket, then
downloads into `$TMPDIR/lianki-inbox/<id>/` and checks the sha256; `inbox
done <id>` marks it processed. `inbox rm` only says that deleting needs his
own session. Chat lines from `eval.ts chat` carry `"attachments"`.

## The state tree, live

The chat's Tree view (menu → Tree; `docs/state-tree.md`) normally shows the
copy bundled at commit time, from `GET /api/dev/state-tree`. While the widget
is hot-loaded, the same dev server also serves the working tree's
`docs/state-tree.md` at `/state-tree.md` (CORS for lianki.com) and sends a
`tree` event on `/events` whenever it is saved (`fs.watch` on `docs/`, no
polling). `DebugChatHost` then hands the chat a feed
(`pickTreeSource` / `hotTreeSource` in `debug-widget.ts`) that fetches it on
open and on each `tree` event, so an edit reaches the owner's open page in
about a second, with no commit or deploy. A green dot next to "Tree" means the
data is live; if the dev server cannot serve the file, the feed falls back to
the bundled copy and the dot is gone.

`treeSource` accepts a URL, a function returning markdown or nodes, or
`{subscribe(onUpdate) → unsubscribe}`: the WebSocket progress feed
(`feat/live-roadmap`, parked) will be another such feed.

## ETA bar

Flag `chat.eta-bar` (owner only; the root layout reads it and passes
`etaBar` down to DebugChat). Every live state-tree node with an estimate
(`progress.ts --eta 25m`, its `etaAt`; docs/state-tree.md, "ETA pings") is a
timed task (`eta.ts etaTasks`, read from the overlaid tree). Above the input,
one line (`EtaBar.tsx`): a small clock drawn in place, the open task whose
deadline comes first and how it stands, and the percent (owner, 2026-11-15
22:58 JST: "它的 deadline 是最早的一条任务，它的名字和它超时的时间就可以显示在这里，
滚动播报"). `eta.ts byDeadline` orders the open tasks (done ones left out) by
`at`, overdue ones included, and the bar names the first (the title's name
part) with `etaDeadlineLate` "Box ETA · 超时 20M" (its ETA passed; the words
and time in `ETA_COLORS.late`) or `etaDeadlineLeft` "Docs · 还剩 35M", in
compactTime. `chat.etaBarCycle` (public, default 1, 1–10) rolls through that
many earliest deadlines in turn, `chat.etaTickerSec` seconds each
(`deadlinePick`, `useRollStep`; no timer with one). A change the ticker
announces (below) still takes the line for its seconds first. The summary,
"3 tasks · 1.5H · next in 5M · 82%", is the bar's tooltip (`title`) and the
second half of its accessible label, and the line itself once no task is
open ("3 tasks · done"). The folded chat's compact bar still shows only the
nearest time. A tap opens the state tree, whose top lists each task as a
Gantt row (`EtaList`). There is no separate meter (owner, 2026-11-08): the summary
line's own background is filled from the start edge to the progress
(weighted by each estimate), blue running, red past its estimate, green done.

Time labels (owner, 2026-11-08 20:34 JST), everywhere — bar, list, minimized
line: one language-neutral form, `eta.ts compactTime`: under an hour "<n>M"
(whole minutes, rounded up), from an hour hours to one decimal ("1H", "1.5H"
for 1 h 29 min, "2.5H"; never "1h20m"); past due negative ("-5M", "-1.5H")
and drawn red (`ETA_COLORS.late`, AA on every background of a row).

The list is a Gantt chart (owner, 2026-11-08 20:24 and 2026-11-09 01:38–01:39
JST). All rows share one axis (`ganttWindow`): the left edge is the earliest
start of a shown task, the right edge the latest end (estimate, or when a done
one finished, queued tasks at their computed ends); it rescales whenever the
tasks change. A row's background is its bar (`ganttRow`): from when the work
started (the node's first "doing", `startedAt`) to its etaAt, the agent's pct
a deeper fill inside it, and past the estimate a red overrun on to now. Running
tasks overlap freely; queued ones (status waiting: for an agent slot or the
gate) run one after another in order of creation (`ganttPlan`): the first
from when the soonest running task is due (or now), each next from the end of
the one ahead, each as long as its estimate as posted. A red vertical line
marks now on every row, labelled "Now" (language-neutral) on an axis strip
under the rows, clamped to an edge outside the range; it moves with the page's
one clock. No estimate, start, end or actual numbers are drawn — only each
row's time left. Rows are full width, so it fits 360 px. The colours are
opaque `light-dark()` pairs (`ETA_COLORS`): text, the muted description and the
red at WCAG AA (4.5:1) on the track, the bar, the fill, the overrun and done,
which unit/eta.test.ts computes. Like everything in the chat, the line is dimmed with
the whole panel at rest (`opacity-60`) and full while the chat is in use.
On the owner's box it works the same (docs/box-oauth.md, "The state tree on
the owner's box").
The floating buttons above the input (scroll-down, ask jump) sit the bar's
measured height higher (`etaH`, a ResizeObserver on its slot), so they never
cover it (owner, 2026-11-08, Android); `scripts/dev/debug-chat-eta-overlap-qa.mjs`
checks it at 412×915 and 390×844, light and dark, scrolled up, in and out of
full screen.

**One glass strip** (owner, 2026-11-10): while the bar shows, it and the
input row are one bottom strip with one frosted surface. The bar's slot sits
right over the input row; a layer behind both (`data-testid="debug-chat-strip"`,
absolute inside the row's grid, reaching `etaH` up) carries the input row's
own glass (`INPUT_BG`, blur 12 px, saturate 1.5, hairline edge), the input
row drops its own (`barInGlass`), and the bar drops its track (`EtaBar glass`).
It is a layer, not a wrapper, because a backdrop-filter on an ancestor would
become the box of the fixed menus and floating lines inside the row. With no
bar the input row looks as it always did (it already wore that glass). Off
while the typing glass is the frame, and full screen. While a task is in
progress the fill shows activity: a soft light sweeps along it
(`ETA_SHIMMER_CSS`, its own keyframes since the hot widget has no app
stylesheet); none when all are done, and none under prefers-reduced-motion.

**Hiding the bar** (owner, 2026-11-13): a small ▾ at the bar's end hides it
(`EtaBar onFold`), leaving only a ▸ with the clock where it was, so more of
the chat shows; a tap on that brings the bar back. The toggle names what a
tap does (`etaHide` / `etaShow`) and carries `aria-expanded`. The choice is a
device preference, `etaFolded` in `lk:pref:chat-view` (`chatPrefs`), shown by
default, never synced. The mic's note above the bar (the wake word waiting
for Wi-Fi, a mic error) is lifted by the strip's measured height
(`DebugMic noteLift={etaH}`), so it sits over the strip (or its ▸), never
on it.

**Change ticker** (owner, 2026-11-15 20:1x JST: "agent 对我们的甘特图，有任何一个任务
进行更新的时候，你就在这里播报一下"). Each new snapshot of the timed tasks
(a progress event over the owner's reader socket re-lays the tree, so
`etaTasks` changes) is compared with the last (`eta-ticker.ts etaChanges`),
and each change is announced in the bar in place of its summary: a new task,
done, done early ("done 20M early"), its ETA pushed later ("20M later", under
a minute is not news), blocked, waiting for the owner, and ETA reached (the
page's own clock passing it, `lateCrossings`, or the hub's `sent`). Each has
its mark (`Icon` plus, check, sparkle, an arrow, pause; the red clock for
late) and its string (`etaNews*`, every locale with its context line), with
the lane that made it (the node's last ETA event's `by`) in front. One item
shows for `chat.etaTickerSec` seconds (default 6), the most recent
`chat.etaTickerKeep` (default 1: only the change an agent just made, no carousel — owner, 2026-11-15 22:32 JST) in turn, newest first, then the earliest deadline is
back; a new change starts the pass over (`tickerPush` / `tickerShown`).
Config keys, public (`publicCfg` in DebugEval → DebugChat `etaTicker`). A new
change lights the bar once in its gold (`ETA_FLASH_CSS`, an overlay fading
out; none under reduced motion); the height never changes, and the percent
stays. A tap does what the bar always does (the full-screen Gantt). Not
announced: the first snapshot (the page loading), and anything whose last
event is by "owner" (his own check-off from his page). The folded chat's
compact bar shows only its time, no announcements.

### Full-screen Gantt

A tap on the ETA bar (or ⤢ on the state tree's list) opens the Gantt full
screen (`GanttFull.tsx`, owner 2026-11-09 13:37–13:38 JST); ✕ or Escape
closes it, and the compact list in the tree stays as it is. It is portalled
out of the chat's box and fills the viewport, phone and desktop. One native
scroller: vertically through every timed task the tree has (open ones first,
then the done history, the latest first: `gantt-view.ts ganttRows`), the time
axis header sticky at its top; horizontally through time. Each row's name is
pinned at the left edge of what is visible (`position: sticky; left: 0`),
whether its bar starts far to the left or ended long before. A row's bar is
its background and see-through (`GANTT_COLORS`, oklch with alpha), so the grid
and the red Now line show through; the text is AA over every bar composited on
the panel (unit/gantt-view.test.ts composites in sRGB as the browser does).
Overdue stays red with a minus; queued bars are fainter and dashed.

**ETA ticks, ranges and the original plan** (owner, 2026-11-10;
docs/state-tree.md, "ETA history"). The hub's ETA events for each node
(`etaEvents`, mapped to `TreeEta.ticks` in lib/progress-tree.ts) are drawn
as short vertical ticks on the bar at their time (`ganttTickX`): a change
12 px, a confirm 7 px, a status change dotted, all `GANTT_COLORS.tick` (AA
over the bars). Events of one action share a `changeId` and one time, so
their ticks line up across rows. A tap on a tick (a 16 px hit area) marks
that change's ticks on every row and opens a note at the bottom:
"-25M · main / moved up: A; postponed: B, C" (`tickGroup`,
`tickGroupText`: each row sorted by its old → new estimate into moved up,
postponed, estimated (the first), confirmed, status changed). ✕ or Escape
closes the note first. A range (`--eta 12m-63m`: `TreeEta.min` is the P5,
`at` the P95) draws the bar solid to the P5 (`GanttBar.solid`) and a tail
fading out to the P95 (`TAIL_CSS`, a gradient; hatched under reduced motion
or "Turn off animations"); overdue and the red "-5M" count from the P95. The
label reads "12–63M" until the P5 passes (`eta.ts etaLabel`, `rangeTime`;
minutes at both ends up to 99), then the time to the P95. Behind the bar a
very faint grey ghost (`GANTT_COLORS.ghost`) shows the original plan, the
first start and estimate (`TreeEta.plan`), when it differs by 2 px or more
(`ghostShows`). The progress underline and arrow stay as they are. The
legend line adds `etaGanttLegendTicks`.

A tap on a coloured status phase uses the same bottom note to show its task,
status, duration and local start/end times. This works on task rows, open
category roll-ups and folded slices; a slice still opens its category as
before. Close or Escape dismisses the note before closing the chart.
While the chart is open, the surrounding chat's capture key handlers yield
to it: closing a note or the chart never changes the chat's full-screen
preference or dismisses its tree. After the chart closes, the chat's own
Escape behavior resumes.
Completed tasks without recorded status transitions keep only their base
done colour. With history, the last working/review/waiting phase lasts until
the actual completion time; completion does not recolour that earlier time.
Parked tasks retain recorded phases, while parked tasks without history stay
hollow.

**The home view** (owner, 2026-11-10; `gantt-view.ts homeView`, on open,
on reopening, and on the Now button), on either axis: the rows are sorted
by end time, expected or actual (`ganttRowsByEnd`); the red Now line is at
the horizontal centre, past left, future right; the open task closest to
ending (soonest expected end still ahead; with none, the row ending nearest
now: `focusRow`) is at the vertical centre (`centreRowTop`). The time axis
(horizontally only; row height never changes) is zoomed so the
`GANTT_FIT_PERCENTILE` (95%) duration of that row and its
`GANTT_FIT_NEIGHBOURS` neighbours either side (`fitSpan`) fills the visible
width and no more — linear: that span across the width; log: that span
centred on Now from edge to edge — within the axis's zoom limits. Blank
space at the head and the tail of the rows (`GANTT_END_SPACE`, half the
view) gives the scroller's own bounce room before the edge and lets the
first and last rows be centred; these three are named defaults ready for
the config store. **Pinch on iPhone**: the touch pinch alone zooms, about
the fingers' midpoint, which also pans the view as it moves; steps are
batched to one per frame; two fingers down stop the native pan
(`touchstart` prevented), and Safari's gesture events, which fire with the
touches there, only stop the page zoom (before, both zoomed: a double, jumpy
step). On a Mac trackpad the gesture events still zoom.

The first meaningful spread change locks that gesture to horizontal,
vertical or both axes. Later diagonal motion does not switch the lock.
Vertical disclosure restores its scroll anchor only after the updated
category and row layout commits, including when row height is already at a
zoom limit.

The fitted zoom's two defaults (owner, 2026-11-10): `GANTT_FIT_PERCENTILE`
0.95 and `GANTT_FIT_WIDTH` 0.75 — the P95 duration spans 75% of the width.
A device can override them in `lk:pref:gantt` (`fitPercentile`,
`fitWidth`; ui-store.ts ganttPrefs), ready for the config store; no UI sets
them yet. Compact times pick their unit by size, one formatter for the axis
and every ETA label (rgui `compactSpan`): Y from a year, then Mo, W, D, H,
M ("1.1Y", never "400D").

**Categories** (owner, 2026-11-10 23:13–23:14 JST: too many small rows).
The tasks fold into eight parent rows (`gantt-groups.ts`), the same in the
full-screen Gantt and the chat's task list: 聊天与语音 Chat & voice, 甘特图与进度
Timeline & progress, 单词页 Words page, 列表与界面 Lists & interface, 导入与文件
Import & files, 账号与设置 Account & settings, 发布与 CI Release & CI, 架构与长期
Architecture & long-term (strings `etaGroup*`, 16 locales, each with its
context line). Which task goes where is data: `gantt-groups.json` maps
state-tree path patterns to a category — a path ("/words": it and what is
under it) or a prefix with "\*" ("/chat/gantt\*"); the longest match wins, so
"/chat/gantt\*" and "/chat/eta\*" take the Gantt's own tasks out of "/chat";
an id nothing matches lands in the `fallback` category (架构与长期). Today:
/chat, /voice, /li, /partner, /vibe, /stt → chat; /chat/gantt\*, /chat/eta\*,
/chat/waiting\*, /research/gantt\*, /gantt, /plan, /progress, /state-tree,
/roadmap → timeline; /words; /web, /design, /i18n, /reader, /ui, /dev, /mail,
/home → lists & interface; /import, /self-intro, /books, /connections, /files,
/read → import; /my, /profile, /prefs, /links, /membership, /payments, /auth →
account; /ci, /deploy, /release, /research/affected\*, /gate, /ship, /qa →
release; /arch, /research, /backlog, /box, /infra, /brand, /legal and the
rest → architecture. The table is ready for the config store
(`GANTT_GROUPS_KEY` "gantt.groups", the same JSON, checked by `parseGroups`;
GanttFull and EtaList take it as `groups`); a category added there without a
string key shows its `label`. An empty table lists every task as before.

A parent row spans its earliest start to its latest end (a range's P95) and
reads "Name ×N", the time to its last open end (red, negative past it), and
its progress: the children's reported pct weighted by each estimate
(`rollup`). It carries a red "!" when any child waits for the owner ("?" for
a decision only). **Folded** (the default) it draws every child's bar on its
one row, each with its own start and end, P5–P95 tail, progress underline,
done/queued/parked looks and red mark; overlapping bars split into lanes
(rgui gantt `packLanes`: greedy by start, as many lanes as bars overlap at
once, no fixed number). The lanes share the usual row height until each would
be under `GANTT_LANE_MIN_PX` (6 px), then the row grows. A tap on a slice
opens its category and centres that task's row, outlined for 2 s. **Open**,
the parent shows its roll-up bar and the children follow as their own rows,
indented. The ▸/▾ at the left is a real button (`aria-expanded`, label
`etaGroupToggle` "Tasks in {group}", `.tap-40`). What is open is session UI
state (`lk:ui:gantt-groups`, ui-store.ts `ganttGroupsUi`), shared by the
Gantt and the list. Rows sort by end time as before: the categories by their
last end, the children within. The home view's zoom still fits the tasks
themselves (`fitSpan` over the flat rows); the vertical centre is the line
holding the focus task: its folded parent, or its own row. ETA ticks are drawn
on task rows only (a folded slice is too thin for them); a tick's note still
reads every task. `scripts/dev/debug-chat-gantt-qa.mjs` checks the folded
rows (one per category, slices, lanes, buttons, the focus category centred),
a slice tap, ▾ folding back, and then runs its checks with every category
open; the open set is kept when the Gantt opens again.

**Done tasks are drawn as they really ran** (owner, 2026-11-11 01:08 JST:
tasks with long estimates that finished fast still ran to the estimate). A
done task's bar runs from its start to when it finished (`doneAt`, the
node's endedAt), all solid and full, with no separate overrun, early or late
(rgui `ganttBar`; the list's `ganttRow` likewise). Its estimate shows only
as the faint ghost of the plan (the recorded plan, else start → estimate).
Parent rows, lanes, the axis range, the sort and the home view's zoom use
the actual end for done tasks; open tasks keep their P5–P95 tails.

**Parked tasks** (owner, 2026-11-10: "9.1H remaining" on a parked item read
as running): a node blocked, or waiting for the owner (status
waiting-owner, or an open decision or approval nobody works on;
lib/progress-tree.ts `parkedOf`), is `parked` on its ETA. In the Gantt and
the chat's task list its bar is hollow and hatched (`parkedBar`) with no
progress fill or overrun, its time reads "reminder in 9.1H"
(`etaReminder`), and one waiting for the owner has a red "!" before its
name ("?" for a decision), labelled "Waiting for you" (`etaWaitingYou`,
the late red, AA on the track in both themes). A parked task is never the
row the home view centres on.

The axis math (scales, ticks, bars) is our component library's gantt module,
`@snomiao/rgui/gantt` ([rgui.md](rgui.md)); `gantt-view.ts` re-exports it.
The axis (`gantt-view.ts`): x = (t − lo) · pxPerMs. On open now sits a quarter
from the left and the tasks fit the screen, but never under 120 px per hour
(`MIN_PX_PER_HOUR`): a long range scrolls. There is no hard limit either way:
within a screen of an end the range grows by two screens (`extendAxis`, the
scroll compensated when the left grows), the far side is trimmed past 12
screens, and ticks are drawn only around the view, so the DOM stays bounded.
"Now" (button) jumps back (`axisToNow`). Pinch on a phone, ctrl+wheel (a
trackpad pinch) or Safari's gesture events on a desktop zoom the time scale
about the fingers or pointer (`zoomAxis`: the time under them stays put), from
10 minutes to 14 days per screen; the page itself never zooms there
(`touch-action: pan-x pan-y`, the two-finger move prevented). Tick labels are
relative to now in the compact form, re-picked as it zooms: "-30M", "Now",
"2H", "1.5D" (`tickStep`, `axisLabel`).
**The logarithmic axis is the default** (owner, 2026-11-09 15:27 JST): a
time t is drawn at u = sign(dt) · L · ln(1 + |dt| / T) px from the Now line,
dt = t − now (`gantt-view.ts symlog`, `symexp` its inverse): linear within
about T of Now (L / T px per ms), further out every e-fold of distance takes
the same L px, past and future alike. So a 5-minute task near Now is wide and
a task two days out still fits the screen. On open T is the narrowest window
that fits the open tasks (the done history scrolls into view), at least 2
minutes, and L about an eighth of the width (24–240 px); Now sits a third from
the left. The content spans a thousand years either side of Now, which is a
few screens at most, so nothing grows or trims; Now stays at the same x while
time passes and the bars move. Each bar's start and end are projected
separately (`ganttBar` over either axis). Zoom (`zoomLogAxis`) multiplies L by
√f and divides T by √f, so near Now the scale changes by f and far out by √f;
the time under the fingers stays put. Ticks (`logTicks`) stand at round M/H/D
distances (`LOG_TICKS`): from Now outward on each side the next one whose
label box clears the last by 10 px, at the measured text size, so labels never
overlap at any zoom; the linear axis's step is also at least its longest label
wide (`tickMinPx`). A small "Linear | Log" switch (线性 | 对数) in the header
switches the axis, remembered per device (`lk:pref:gantt`, ui-store.ts
`ganttPrefs`); strings `etaGanttScale`, `etaGanttLinear`, `etaGanttLog`.
The QA script checks the log axis first (opens on it, Now a third from the
left, the 12-hour task on screen, a 45-minute task readable, no tick labels
overlapping on open, panned and zoomed, names in view, zoom anchored, Now
button), then switches to linear and runs the checks below, and checks the
choice is remembered when the Gantt opens again.

`scripts/dev/debug-chat-gantt-qa.mjs` checks it at 1440×900, 1512×770 and
390×844, light and dark: the panel fills the viewport, the axis stays at the
top after a vertical scroll, Now is in view on open, every name is in view
after panning both ways, the axis grows to the left with the DOM bounded,
zoom keeps the anchor, no horizontal page scroll.

Task titles are "name: description" (ASCII ':' or full-width '：';
`eta.ts splitTitle`): the bar and the minimized chat show the name, the list
shows the name in bold and the description muted (`ETA_COLORS.muted`, AA on
every fill too). Minimized, while any timed task is open, the in-progress line
is the two ends instead of the ≈ summary (`etaEnds`, `etaParts`): the nearest
open leaf and the open task due last, "Fill line 5M · Box ETA 1.5H"
(compactTime; red and negative past due). Each name truncates, the
nearer one first; the times never do; the full line is the title. With no
timed task the ≈ summary shows as before. The summary's progress is time
against the estimate (a done task is full and leaves after 8 s). Strings: `eta*` in
learning-partner.content.ts, each with its context line.

One timer per page (`etaClock`), armed to the soonest of an estimate, a done
task leaving, or a label's next minute (past due too, as "-1M" counts on); re-armed on every tree update; no
interval, no polling. When an estimate passes unsent, the page sends
{type:"eta", id} on the progress socket (once per estimate per page); the hub
also has its own alarm, marks the node sent and posts at most one line, so
two devices never ping twice and no page needs to be open.

## UI state across a refresh and a hot swap

The chat's session UI state is one store, `chat`, made with the shared
UI-state factory (`@lianki/ui-state`, `docs/ui-state.md`;
`packages/debug-chat/src/ui-store.ts`). It is zustand `persist` over
**sessionStorage**, under `lk:ui:chat`. It holds:

- the draft, its caret, and whether the draft is still pure dictation, so a
  restored voice line still sends as `source: "stt"`;
- whether the tree panel is open;
- the state tree's place: the focused node, the opened nodes and their
  depths, and the minimized tree's scroll.

The tree's place is kept by **title paths**, not index ids
(`tree-keep.ts` `keepTree` / `restoreTree`). A node added above it does not
move the focus, and a node that is gone falls back to its nearest ancestor.

How it is stored and restored:

- The factory's storage never throws (it falls back to memory).
- `migrateChatUi` checks every stored value (as the factory's `clean`, and
  as `migrate` for an older version), so a damaged entry falls back to the
  defaults.
- The factory keeps one store per page on `globalThis.__lkUiStores`, so a
  re-imported widget (a hot reload, or the built-in chat taking over) uses
  the same store.

Only UI state goes in it, never business data (messages, grants, tokens).
Device preferences, including the bar's position, stay in localStorage.
Not kept, on purpose:

- the log's scroll: the resting compact log always shows the newest lines;
- the full-screen log: it only lasts as long as a drag;
- the mic: it never turns itself on after a reload.

**zustand and the page's React.** zustand's `import React from "react"`
made Bun wrap the React shim as CommonJS with its ESM exports empty. So the
shim (`hostModule` in `scripts/dev/debug-widget-build.ts`) is now CommonJS
outright: `module.exports = globalThis.__lkReact.React`.

## Page audio owner: one sound at a time

Owner, 2026-11-05 03:05–03:06 JST: opening the reader's word review pauses
the paragraph being read aloud, and Li speaking pauses any reader or word
read-aloud. Each one goes on where it was once the other is done: the
reader from the same sentence, /words from the part it was saying.

Ranks, highest first (`AUDIO_PRIO`):

1. `li` (3): Li's voice-out (`voice.ts`, claimed before each sentence,
   released once nothing is speaking, after the tail). When Li speaks is not
   changed by it: `shouldSpeak` and the focus rule are the same.
2. `card` (2): a word or card read aloud. That covers /words' sequencer
   (`lib/words/sequence.ts`, so the review inside the reader as well) and the
   reader's word review while it is open (`ReaderV2.tsx`, which has no sound
   of its own and holds the page only to keep the paragraph paused).
3. `para` (1): the reader's paragraph read-aloud (`lib/read/speaker.ts`).

The widget bundle can be hot-loaded with its own copy of every module, so the
two sides share no module state. The contract is two window events
(`packages/debug-chat/src/audio-claim.ts`, used on both sides):

| event              | detail         | meaning                                                                                                                                                                                                                     |
| ------------------ | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lk:audio-claim`   | `{ id, prio }` | cancelable, "I am about to play". An owner holding or waiting with a higher `prio` calls `preventDefault()`, and the claimer waits. One holding with an equal or lower `prio` pauses and waits (the newest of equals wins). |
| `lk:audio-release` | `{ id }`       | "I am done". Each waiter claims again. A higher waiter cancels a lower one's claim, so the highest goes first.                                                                                                              |

- Only an owner that is holding or waiting listens. An idle one needs no
  cleanup.
- A waiter that leaves (stop while paused) sends no release, and cancels
  nothing on the speech engine, because that would cut Li's voice.
- A claim is made before the sound starts. The paused side is silent before
  Li's first utterance reaches `speechSynthesis`.
- Nothing polls: every change is one of these two events.

Tests use a fake audio clock and fake elements, with no sound:
`unit/audio-claim.test.ts`, `unit/read-speaker.test.ts` ("pauses for a
higher sound") and `unit/voice-session.test.ts` ("Li owns the page's audio").

## Eval tokens: code without the tap

Owner's decision by tap card, 2026-11-07. Besides the pairing (a tap on a page,
8 hours, renewed while his page is open), a sender can connect with an **eval
token**. That is an API token with the `eval` permission, which only a site
owner can make, for at most 30 days ([secrets-and-auth.md](secrets-and-auth.md),
"Eval tokens"). **Whoever holds it can run code on his open pages, lianki.com and
his box, with no tap.** Making the token is the grant.

- `LIANKI_TOKEN=lk_… bun scripts/dev/eval.ts '<code>'` (and `lianki-dev serve`)
  sends it as `Authorization: Bearer` on the control socket. The hub asks the
  main Worker (`DebugSessions.evalToken`) at connect and before every eval. Each
  use is audited (`api-token.eval`). A refusal closes the sender (4498).
- It is an eval session in the owner's thread, listed on his pages like any
  other, labelled `token <name>`. It reaches every owner page, and a box page
  only while that box holds `box:eval`. It never reaches a friend's pages.
- Revoke on the token page closes it at once. End on a page closes only that
  socket.
- Without a token the pairing flow is unchanged. A lane's chat-only
  `LIANKI_TOKEN` is refused for eval, and `eval.ts` then falls back to the saved
  grant.

## Page errors

The owner's pages report their own errors to the agent, so it can watch them
and fix them without being told (owner's order, 2026-10-31).
`packages/debug-chat/src/page-errors.ts` hooks the page, and
`app/components/DebugEval.tsx` wires it to the debug socket.

**What is caught:** window `error` and `unhandledrejection`; every
`console.error` (still logged as usual); same-origin `/api/*` fetches
answering ≥ 400 (`fetch`, e.g. `/api/words/tts` 503, `/api/debug/stt` 502)
or failing on the network (`network`; an abort is not an error);
`<audio>`/`<video>`/`<img>`/`<source>` load errors (`media`, listened for in
the capture phase on `window`); and the local STT socket closing on its own
(`socket`, reported by `local-stt.ts` through `reportPageError`).

**Who reports:** the hooks go in when the debug socket is first wanted
(debug mode on), and errors are queued (at most 10) until the hub's `state`
arrives with no `friend-status` first — the owner's page. Then the queue,
and every later error, goes over the socket. A friend's page drops its queue
and removes the hooks at `friend-status`; ordinary users never open the
socket, so never hook. The hub ignores a page-error from a friend's page
anyway. Debug mode off removes the hooks.

**Wire.** Page → hub `{type:"page-error", kind, message, stack?, path,
status?, at, rev?}` — `kind` one of error, rejection, console, fetch,
network, media, socket; `path` the page's (or the failed request's) path,
never a query; `rev` the build (`NEXT_PUBLIC_BUILD_ID`, `dev` under next
dev). The hub (`workers/push/src/debug.ts`) adds the socket's own `label`
(the page's path and user agent; a label in the message is ignored) and
`hubAt`, and sends it live to the owner-approved listeners only — not
heartbeat sockets, not a friend's preview pairing, never a page. It is never
stored. Log: `debug.page-error` (kind, path, status, first 80 characters).

**Scrubbing (on the page, before anything is kept):** emails →
`<email>`; `Bearer …`/JWTs → `<token>`; `token=`/`password:`/`cookie`/
`session`/`api_key`/`sig`… values → `<redacted>`; cookie strings →
`<cookie>`; query strings and fragments → `?…`; opaque strings of 32+
letters and digits → `<token>`. Text the user typed or said is cut out as
`<typed>`: the current values of every input, textarea and contenteditable,
and the chat's latest 50 lines (owner, friend and agent; so chat and STT
text never leave). Arguments to `console.error` that are objects are never
serialized (`[Object]`, `[Array]`); Errors become `Name: message`. Message
≤ 500 characters, stack ≤ 12 lines and 1500 characters (the hub caps the
same).

**Dedupe and rate.** The same kind + message + path is sent once per 5
minutes; at most 10 errors a minute go out (the rest are dropped, and are
not even scrubbed).

**Listening.** `eval.ts chat` prints them as `{"type":"page-error","kind",
"message","stack","path","status","label","rev","at"}` lines (and appends
them to `--out`). A dedicated watcher, printing only those:

```bash
# In the background (run_in_background); the main lane watches the file with Monitor.
bun scripts/dev/eval.ts errors --no-pair --out /tmp/lianki-page-errors.jsonl
```

It holds the saved chat grant like `chat` (same reconnects, no polling);
`--no-pair` never asks the owner — with no grant it prints
`{"type":"error"}` and waits for one to be saved.

## Testing

`bun test unit/debug-widget.test.ts` covers the URL rules, the module checks,
the React stubs and a real build. That build must hold no React of its own,
must export `DebugChat`, and must ship CSS and a stable rev.

The debug chat cannot show in local QA, because the page's socket goes to
lianki-push, which `wrangler dev` does not run. The loader is therefore tested
end to end on `/harness`, which renders the real `DebugChatHost` with made-up
messages. It shows every kind of avatar: the agent's (an element, the
liagent mark, standing in for the host's logo), the viewer's picture, and
two friends' initials (one picture that fails to load, one with none);
`?nopic=1` drops the viewer's picture, so their lines show the initial too.
It also shows node-path lines: two nodes' agents, one agent addressing
another, and the owner's line to a node. Typing `@/` there offers its nodes,
and `?target=/words/prefetch` starts with that chip.
Run it by hand with Playwright: open `http://localhost:5180/harness`
(`?working=1` shows the spinner) and set the localStorage key to
`http://localhost:5180/debug-chat.js`. Then check `[data-debug-widget]` (its
value is the rev) and edit `DebugChat.tsx`: the rev changes and the new UI
renders. `?min` (or `?open`) starts minimized (or expanded), `?notree` and
`?nofrontier` leave out the static tree and frontier, and
`globalThis.__push(text)` adds a live message.

`bun scripts/dev/debug-chat-bar-qa.mjs [--shots <dir>]` does that on its
own: it starts the server on a free port, loads the hot widget into
`/harness`, and checks the chat bar expanded and minimized (one container,
focus order, 16px input, 40px targets (44 px since the mic joined the cluster), the inert input, the mic clickable and
its drag gestures, floating lines). getUserMedia is stubbed, so nothing is
recorded. `--shots` also saves light/dark × expanded/minimized at 390px.

The bar's round corner controls are concentric with its border by
construction (`bar-geometry.ts`): the nested-radius rule, inner radius =
outer radius − (border + padding), as Apple's iOS 26 `ConcentricRectangle`
does. The bar's radius is `--lk-bar-r = border + padding + line/2`. Folded,
the mic is the pill's last control and its circle is the line-sized square in
the inner bottom-right, so the pill's right end is a semicircle around the
mic; open, the same circle sits beside the input on the bottom line (see "The
mic keeps its place" below), and a taller draft keeps the controls on the
bottom line. Text size does not scale it (only
text scales). The geometry is inline styles, never new Tailwind classes: a
stylesheet that has not generated a new class (the whole-page dev server's
stale CSS on 2026-11-03) left the bar with no radius and no border. `bun scripts/dev/debug-chat-concentric-qa.mjs [--shots <dir>]`
measures both centres (getBoundingClientRect) at 390×844 and 412×915, light
and dark, one line, four lines, text at 150% and minimized, and fails over
0.5px. A control added in a corner (a + at the left end) takes its circle
from the same variables.

### The mic keeps its place

Owner, 2026-11-07 19:27 JST: "我们把麦克风跟另外几个按钮排到一起吧……这样折叠的时候，它位置就不会变".
The mic is in one cluster with the chat's other buttons: `[mark | + | mic |
input]` open, `[mark | Li | mic]` folded, the pill's Li in the +'s slot. Every
slot is `CONTROL_W` (44 px) and the bar's padding is the same folded and open
(`bar-geometry.ts`), and the fold keeps the mark where it was, so the mic does
not move as the chat folds. Full screen spans the bar across the screen
(owner, 2026-11-07 20:30 JST; see "Full screen"): the mic keeps its height
and its offset in the bar (the bottom pad includes `--lk-bottom-reserve`, as
the panel rests above it) and moves sideways only to where the bar now starts,
the panel's own 8 px gutter. The cluster's touch areas
are 44 px each way (`TAP_44_CSS`, a `<style>` of the bar's own, so another
site's page has it too). The up-arrow and scroll-down sit over the bar's other
end and never cover the mic.

Where it still moves, and why:

- **A panel dragged up the screen** (`lk:debug-chat-pos` with a y offset): in
  full screen the bar goes to the bottom, as the log fills the screen above it.
- **Restoring a pill dragged near the right edge**: the open bar is wider, and
  `fit` slides the box back on screen, so the cluster shifts with it.
- **Entering full screen**: the bar spans the screen, so the mic goes left to
  the 8 px gutter: measured, 78 px at 414, 54 px at 390, none at 320 (the
  panel already spans it), and 72.6 px into the sidebar at 1280 (it starts at
  the sidebar's left). From a panel dragged sideways it lands at that same
  place; the way back returns it to the panel's.
- **The keyboard**: the panel lifts by `--lk-kb-lift` and full screen follows
  the visual viewport; both put the bar above the keyboard, but only emulation
  has checked that they agree.

`bun scripts/dev/debug-chat-mic-place-qa.mjs [--shots <dir>]` measures the mic's
rect at rest, typing, scrolled up with the up-arrow and scroll-down, back
from full screen, folded by the mark, open again by the Li, and back to a
panel dragged sideways, and fails on a move over 0.5 px; in full screen it
checks the mic at the bar's start, the bar's width and the grip, at 414×848,
390×844, 320×568 and 1280×800, Chromium and WebKit, light and dark.

`bun scripts/dev/debug-chat-scroll-qa.mjs` checks the log's scroll on an
Android-sized touch viewport (412×915). A drag on the empty input scrolls
the log 1:1 with the finger. A log at its end stays there through drags,
box moves and the keyboard, and lands back on the newest line on release
while that line is still in view. A log he scrolled up keeps the lines he
was reading. On fold-back the line kept is the one at the resting log's own
place, not the tall view's centre: keeping the centre was the 2026-11-03
jump to old chat. `unit/chat-scroll-pin.test.ts` covers the pure rules in
`log-surface.ts`.

## Screenshots

`scripts/dev/shot.ts` takes a PNG of the owner's open debug pages (the PWA on
the phone, say) over the eval channel, and prints the path:

```bash
bun scripts/dev/shot.ts                          # every open debug page
bun scripts/dev/shot.ts --target iPhone          # or Android, /words, any part of the label
bun scripts/dev/shot.ts --out /tmp/words.png     # a file, or a directory
bun scripts/dev/shot.ts --burst 5 --every 400    # 5 shots, 400 ms apart, by the page's clock
bun scripts/dev/shot.ts --selector "main ul"     # one element instead of the viewport
```

It needs a **live eval grant**. It resumes the saved one
(`.debug-eval-token.json`, as `eval.ts` does), so under a live grant there is
no prompt. With none, it pairs once, which prompts the owner; `--no-pair`
fails instead. Paths go to stdout, one per line, and timings go to stderr. The
default folder is `.shots/` at the repo root, which is gitignored. A burst
adds `-<n>` to the name, and every page after the first adds `-p<n>`.

**On the page.** The code (`scripts/dev/shot-page.ts`) imports
`modern-screenshot`, pinned in `scripts/dev/shot-lib.ts`, from jsDelivr once
and keeps it on `window`. It then renders the DOM through an SVG
`foreignObject` onto a canvas at the device pixel ratio, capped at 2. It
renders the whole layout viewport, so the safe-area insets are in it, at the
document's scroll offset, and inner scrollers keep theirs. It crops to the
visual viewport and fills in the page background. An image it cannot fetch
(cross-origin without CORS, or gone) is left blank instead of failing the
shot. Each PNG goes back with `$lk.send` in 128 K-character chunks, which
the CLI joins and writes as they arrive. With `--burst`, the page's own timer
spaces the shots (`burst` in `shot-lib.ts`). A slow shot delays the next one,
never overlaps it.

**Speed, measured locally.** These were measured with Playwright Chromium on a
Mac (iPhone 13 emulation, 390×664, rendered at 2×), against the real
`DebugHub` behind a local Bun server:

| Shot                             | Render on the page | Command, end to end |
| -------------------------------- | ------------------ | ------------------- |
| simple page, 75 KB PNG           | 80–120 ms          | 110–200 ms          |
| full-screen noise, 2.6 MB PNG    | 150–165 ms         | 190–255 ms          |
| first shot on a page (CDN fetch) | +45–55 ms import   |                     |

A burst of 3 every 500 ms took 1.1–1.2 s. A real phone has not been
measured: no test runs against the owner's devices. On one, add the network
(the resume handshake and the PNG upload) and a slower renderer. The aim is
2–3 s a shot.

**Limits.** DOM-to-image is a re-render, not a capture of the screen pixels,
so these may come out wrong:

- `<canvas>` and `<video>`: only their current frame, and only when it is readable.
- Cross-origin `<iframe>`s: blank.
- `backdrop-filter`: not applied, so glass bars show the content sharp behind them.
- Cross-origin images without CORS: blank.
- Fonts that are not reachable: fall back.

The browser's own UI (the status bar, the keyboard) is never in the shot.

**Deploys.** The page needs `$lk` (DebugEval) and the hub needs to forward
`chunk` messages (lianki-push). Both ship with `main`. A page from before them
answers that it needs a deploy and a reload.

## Voice clips and the STT bench

To pick a speech-to-text model on the owner's own voice, the dev server can
keep the mic's utterances on this machine, and `stt-bench.ts` can replay them
through every model. Nothing is kept unless the owner turns it on. The clips
stay in a local folder and never go into the repo or onto the Worker.
`/api/debug/stt` and the models are in [workers-ai.md](workers-ai.md),
"Speech to text".

**The sink** (`scripts/dev/clip-sink.ts`, mounted by the dev server):

```bash
bun scripts/dev/debug-widget-server.ts --port 5180 --tailnet /lianki-widget [--clips-dir <dir>]
```

The folder is `--clips-dir`, else `LIANKI_CLIPS_DIR`, else
`lianki-voice-clips` in the home directory.

| Request                      | Does                                                                                                                                                                                                |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /clips`                | multipart: `audio` (the blob) and `meta` (JSON `{at?, mime?, durationMs, label, transcript, model?}`). Saves `<ISO time>-<seq>.<ext>` and a `.json` sidecar with the same fields. Answers `{name}`. |
| `GET /clips/index.json`      | `{clips: [{name, file, at, mime, durationMs, label, transcript, ref?}]}`, oldest first                                                                                                              |
| `GET /clips/<file>`          | one clip's audio                                                                                                                                                                                    |
| `POST /clips/bench?run=<id>` | the bench's raw results, written once as `bench-raw-<id>.json`                                                                                                                                      |

A clip is at most 5 MB, and webm, ogg, m4a, wav or mp3. Cross-origin
requests are allowed from `https://lianki.com`, plus each exact https origin
listed in `LIANKI_DEV_ORIGINS` or `LIANKI_CLIPS_ORIGINS` (comma-separated, no
wildcards: the whole-page dev server's `https://<mac>.<tailnet>.ts.net:8443`,
a widget preview origin). The answer echoes that origin, with
`Access-Control-Allow-Private-Network`. Any other `Origin` gets 403. Nothing
deletes a clip: the sink has no delete route and nothing cleans up. Ask the
owner before removing any.

**Keys.** An allowed origin is not enough. Every request carries
`authorization: Bearer <key>`, with one of two random keys in
`~/.config/lianki/clip-sink-keys.json` (0600, made on first use;
`LIANKI_CLIP_SINK_KEYS` overrides the path). The **write** key is for
`POST /clips`. `eval.ts clips on` hands it to the hub, which gives it only
to the owner's pages of a recording session. The **read** key is for
`GET /clips/*` and `POST /clips/bench`, and only the agent and `stt-bench.ts`
use it (it travels to the page inside the bench's eval code). A request
without the right key gets 401: another account's page on lianki.com, or a
client with no Origin, can neither read nor add.

### Recording: a window session held by the hub

Owner, 2026-10-31: the switch is not in any origin's storage, and it follows
the window across URLs and origins (lianki.com, the :8443 dev server, the
widget previews). It is session-scoped, like sessionStorage. The rules are in
`packages/debug-chat/src/clips.ts`, the hub's side in `workers/push/src/debug.ts`
("Voice-clip recording"), the page's in `clips-store.ts` (zustand, through
`@lianki/ui-state`) and `ClipsBadge.tsx`.

- **Ids.** Each window has a session id in sessionStorage (`lk:ui:clips`).
  Each origin has a device id in localStorage (`lk:pref:clips-device`). The
  first page on an origin makes one. When the hub puts a page in an existing
  session, its answer carries that session's device id, and the page keeps
  it. The page sends both on its hub socket (`?ws=&dev=`).
- **The hub keeps** `clips:<sid>` only while recording: device, since,
  optional auto-stop, sink and its write key, the owner's origins, the hash
  of a one-time handoff token, and since when no page has been connected. It
  also keeps `clipsink`, the sink the agent last set up, so that a tap can
  reuse it. Every page of the session hears `{type:"clips", sid, device, on,
until?, left?, sink?, sinkKey?, origins?, handoff?, paused?, resumable?,
canStart?}` on connect and on each change.
- **Across origins.** The session moves only between the owner's origins,
  matched exactly: lianki.com plus the list `eval.ts clips on` passes. That
  list is the sink's own allowlist (`LIANKI_DEV_ORIGINS`,
  `LIANKI_CLIPS_ORIGINS`), or `--origins a,b`. Any other host never sees the
  token, including another person's tailnet host or another port. A tap on a
  link to one of these origins gets `?lkws=<token>` added as it is followed. The new page takes it out of the address bar and knocks with
  `&hand=<token>`, and the hub puts it in the same session. The token works
  once and rotates on every join. `__lkClips.go(url)` does the same from
  eval. An address typed by hand carries no token: the page of the same
  device continues a session that just lost its page; on another device it
  is only offered ("Continue recording", a tap).
- **When it ends.** Stop on the badge, the agent's `clips off`, the optional
  auto-stop, or no page of the session for `CLIPS_GONE_MS` (2 min: a closed
  window). A page reports `hidden` (screen off, app in the background)
  before its socket drops, and `leaving` on pagehide. A hidden session lasts
  `CLIPS_HIDDEN_MS` (12 h). When the screen comes back, the same document
  says so (`cont=1`: it was recording when its socket dropped, and it never
  went through pagehide), and recording resumes with no tap. The badge then
  shows "paused N min" for a minute. Other pages rejoin silently only after a
  quick reload or navigation (not hidden, within 2 min). That excludes a tab
  closed while hidden and restored later, and a page back from the bfcache:
  a document that went through pagehide knocks with `back=1`, and the hub
  never joins it by itself, not even within those 2 min. Those pages are
  offered "Continue recording" and need a tap.
- **Stop is local first.** A tap on Stop turns recording off on the page at
  once (`stopPending`, kept in sessionStorage), whether or not the hub can be
  told. Each clip checks at send time that its session still records. The
  page sends `clips-off` again on every reconnect, and a hub state saying
  that same recording (same `since`) is on never turns it back on. Only a new
  tap, or a new `clips on` from the agent, does.
- **Wake lock.** While recording and visible, the page holds
  `navigator.wakeLock.request("screen")` ("Screen kept on" on the badge). It
  asks again when the page is visible after the system dropped it, and
  releases it when recording stops. Without the API, the badge says it
  pauses when the screen sleeps.
- **The badge** ("录音中 / Recording") is a glass pill at the top of every
  page of the session, with a one-tap Stop. It always shows how many clips
  the sink acknowledged. A failed post turns it to "Saving failed" in red,
  and the page logs `clip-post-failed` (status and sink host only, never
  audio or text) to `/api/dev/log`.
- **The sink URL has one source**: the hub. `eval.ts clips on` sets it,
  defaulting to `https://<this Mac's tailnet>/lianki-widget`, and checks
  first that it answers with the read key. A tap in the menu reuses the
  sink the agent last set up; the menu item shows only when there is one
  (`canStart`). No origin's localStorage key is read any more, so a stale
  `lk:agent-clip-sink` cannot win (it once sent every clip to a dead host).
- **On and off.** The agent: `bun scripts/dev/eval.ts clips` (list),
  `clips on --device <text> [--minutes N] [--sink <url>]`, `clips off
[--device <text>]`. `<text>` matches a session or device id prefix, or text
  in a page label ("Android"). The page: the chat menu's "Record voice clips"
  (with an "Auto-stop after 60 min" switch, off by default), and Stop on the
  badge. Turning it on is always a tap or the agent, never the voice.
- **Off the critical path.** The upload is built and sent in a later task,
  after the mic has its final transcript (`mic.ts sideClip`). It never delays
  recognition, and the VAD never waits on it. `unit/clips-session.test.ts`
  measures this: 20 utterances with a 200 ms sink take no longer than with no
  sink.

**Reference text.** To score a clip, put what was really said in
`<name>.ref.txt` next to it. The bench then adds a CER for each model.

**The bench** runs on the owner's debug page through `eval.ts`, so it uses
the owner's session and the owner's `?model=` override:

```bash
bun scripts/dev/eval.ts serve &   # pair once (or approve the prompt it shows)
bun scripts/dev/stt-bench.ts --sink https://<machine>.<tailnet>.ts.net/lianki-widget \
  [--models @cf/openai/whisper-large-v3-turbo,@cf/deepgram/nova-3] [--target /words] [--clips-dir <dir>]
```

The page fetches each clip from the sink and POSTs it to
`/api/debug/stt?model=<m>` once per model. It then posts the raw
`{clip, model, text, ms, language?, error?}` list back to the sink, because an
eval answer is too small for it and the run outlives eval's 20 s wait. The
script watches the folder for that file, so it waits on an event instead of
polling. It then writes `bench-<time>.json` and `bench-<time>.md` there.

The markdown has two tables. The first has one row per model: runs, errors,
mean latency, mean CER (over clips with a `.ref.txt`), mean agreement with the
other models (1 − normalised edit distance), USD per audio minute, and what
the run cost. The second is clip × model, with each transcript, its latency
and its CER. Scoring ignores case, width, spaces and punctuation
(`scripts/dev/stt-bench-lib.ts`, tested in `unit/stt-bench.test.ts`).

### Connection chip

On a developer's chat (a `dev` holder, as the server rendered the page or as
the hub found it when the socket opened; never a friend's), a small chip sits
left of the progress bar (`LinkChip.tsx`, states in `link-state.ts`), styled
like the attached-selection chip. It has two readings, each showing all its
states, the current one in seal red (`--lk-primary`), the others muted
(`--lk-seal-off`):

- **Remote code** — off · connecting · connected · disconnected. `off`: debug
  mode is off, or no eval grant is held. `connecting`: the hub socket is
  opening. `connected`: a grant in time reaches this page. `disconnected`: the
  socket is closed, or a grant is live but does not cover this page (an app
  restarted under a new page id: docs/monitoring.md, "After a reload").
- **Selection** — none · pending · seen · failed: whether the agent has the
  page selection attached to the chat. `pending`: attached, or sent and not
  yet seen; `seen`: an agent replied or beat after the line that carried it;
  `failed`: no agent listens and none saw it.

A tap opens the details: every state by name with the current one marked and
a sentence on it, and each eval grant (who, time left, which pages: all, this
page, not this page) with **End**, which deletes the grant at once, as End in
the menu does. Strings: UiStrings `link…`, `eval…`, `sel…` (16 locales, the
doc comments are their context).

Delivery nouns, one vocabulary for the chip and, later, the chat's message
marks (`DELIVERY`): sent → delivered → seen → handled; failed.

### Initial history and tail following

The chat log is a normal scrolling div and ordered list, not the page's
VirtualList. A fresh chat/account/thread starts following newest. That intent
survives cached history, every sequence-replay batch, repeated programmatic
scroll events, and passive image/card or viewport resizing. The content list's
ResizeObserver and asset-load capture correct the bottom after asynchronous
growth; there is no polling or extra history request.

`scroll-follow.ts` separates intent from geometry: a wheel/touch/key/scrollbar
move toward older text or a jump to an unanswered question interrupts following
before a queued resize/history callback can pull it back. History ending in an
owner line is not treated as a local send. While reading older lines, updates
keep the existing new-message indicator. Reaching the bottom or pressing that
indicator resumes following. Tests inject a scroll box and replay callback
orders without real clocks.
