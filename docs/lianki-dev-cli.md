# `lianki-dev`: the agent lanes' CLI

One entry, `scripts/dev/lianki-dev.ts`, for every lane (main, chat-fast,
codex, agy, judge…). Each subcommand runs the script that already does the
job, so it adds no powers: the same saved grant, the same scopes.

Not to be confused with the npm **`lianki`** CLI (`packages/lianki-cli`):
that one is the users' (cards, settings, against the public API).
`lianki-dev` is the owner's dev tooling and takes that CLI's exit codes and
JSON envelope, so an agent reads both the same way.

| command       | runs                                                                                                                                                                                                                        | needs                                       |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `say`         | `eval.ts say`                                                                                                                                                                                                               | saved grant, network                        |
| `voices`      | `eval.ts voices` (`--cloud`: no page)                                                                                                                                                                                       | saved eval grant, network                   |
| `ask`         | `eval.ts ask`                                                                                                                                                                                                               | saved grant, network                        |
| `withdraw`    | `eval.ts withdraw <askId>\|--last`: an obsolete ask card greys out, untappable, never read aloud                                                                                                                            | saved grant, network                        |
| `edit`        | `eval.ts edit`: polish any of his lines (unrestricted, owner 2026-11-14), `--merge <ids> --text` a run of them into one passage, `--unmerge <id>`, `--summary`                                                              | saved grant, network                        |
| `inbox`       | `eval.ts inbox list\|get\|done`                                                                                                                                                                                             | saved grant, network                        |
| `listen`      | `eval.ts chat` (one JSON line an event)                                                                                                                                                                                     | saved grant, network                        |
| `read`        | `lianki chat read --json`: the latest lines of his thread (a digest's raw lines, by id)                                                                                                                                     | the lane's token, network                   |
| `lane-listen` | `lane-listen.ts`: his lines as digests (to the chat lane, and to a lane named in one), to its agent ([lane-listen.md](lane-listen.md), "Digest mode")                                                                       | the lane's token, network                   |
| `lanes`       | `lanes-manager.ts`: every agent on Lianki and its repos joins the chat as its own lane (全员入群, [lane-listen.md](lane-listen.md), "Every agent joins")                                                                    | `ay`, lane tokens, network                  |
| `support`     | `support.ts`: connect to, watch, or reply in a user's Li chat thread (`connect <email\|userId>\|--all`, `watch`, `say`, `ask`; `history` exits 2 until a scoped hub history op exists — use `/dev/friends?thread=<userId>`) | saved grant, network (never `LIANKI_TOKEN`) |
| `serve`       | `eval.ts serve`                                                                                                                                                                                                             | saved eval grant, network                   |
| `ui`          | `eval.ts ui fullscreen on\|off`: `ui fullscreen --on\|--off` opens his chat's menu, pulses the Full screen row (0.6 s), then flips it and closes the menu                                                                   | saved grant, network                        |
| `redact`      | the owner's own: `redact --id <id>` opens `lianki.com/chat/history?redact=<id>`, where he confirms the deletion with his passkey ([chat-history.md](chat-history.md), "Deleting a line"); sends nothing, refused for a lane | his browser session                         |
| `progress`    | progress.ts's modules (with `--eta`); a lane token holding `progress` stands in for a progress token                                                                                                                        | progress token, network                     |
| `subscribe`   | GitHub events from webhooks.snomiao.dev (`gh-events.ts`): PRs, issues, and (2026-12 hub) CI, reviews, comments, pushes; `--once`, `--pr N`, `--json`; run under Monitor                                                     | network (key only for private repos)        |
| `whoami`      | lane, checkout, hub, grant/token found                                                                                                                                                                                      | nothing                                     |
| `doctor`      | one line per missing piece                                                                                                                                                                                                  | nothing (checks the network)                |

```bash
lianki-dev say --as codex "PR #670 is green"        # → 【codex】PR #670 is green
lianki-dev say --voice device:Meijia "你好呀"         # one line in a phone voice (ids: lianki-dev voices)
lianki-dev voices                                   # the phone's device voices + the cloud's, as ids
lianki-dev say --play https://cdn.example.com/a.mp3 "listen"   # audio his phone plays (li-sound-hub.md, "Playing audio from an agent")
lianki-dev ask --as judge --node /dev/cli --q "Ship it?" --opt Yes --opt No --wait
lianki-dev progress --as codex --path /dev/cli --task "CLI: one entry for the lanes" --status doing --pct 40 --eta 30m
lianki-dev progress stats --as codex --since 7d    # your done tasks: estimate vs actual, median ratio
lianki-dev doctor --as codex                        # what is missing here
lianki-dev support connect friend@example.com       # bridge one user's Li chat (--dry-run by default)
lianki-dev support say friend@example.com "Hi!"     # reply in that user's thread as 【Support】 (grant-only)
lianki-dev <command> --help
```

## Lanes

- `--as <lane>` or `LIANKI_LANE=<lane>` labels each `say` line and each
  `ask` question `【<lane>】` (until multi-lane chat ships), and is the
  default `--agent` of a `progress` report (and of `progress stats`).
- A `progress --task` is "name: description" (':' or '：'): a name 1–20
  columns wide (a Chinese character or an emoji is 2, so about 10 of them),
  then what it is — the owner's ETA bar shows only the name, the list both.
  The hub refuses a new or renamed name that is wider (a node keeps the name
  it has); no colon and over 20 is a warning.
  [docs/state-tree.md](state-tree.md), "Live progress".
- **Receipts.** An "ETA reached" line carries a code: ack it at once with
  `lianki-dev progress ack <code>` (any report on the node counts). No ack in
  5 min → main is told; no reason and new ETA 5 min later → the owner, then
  again with backoff (10, 20, 40… min, at most every 4 h).
  `--status blocked --who owner|<lane> --needs "…"` = someone can act now (the
  hub nudges them with the same backoff); `--status waiting` = paused, no
  nudges, no overrun. `--done --verified "<evidence>"` or `--unverified` (a
  "verify: <name>" child is created for you); a plain `--done --pr N` is
  verified only if the PR is merged. [docs/state-tree.md](state-tree.md),
  "Receipts", "Blocked and paused", "Done kinds".
- **ETA overrun (standing rule).** A task past its `--eta` and not done
  must, within 5 minutes, tell the owner why and a new time:
  `lianki-dev progress --as <lane> --path <node> --task "<same>" --status doing --eta 20m --late "<reason>"`.
  The hub posts "<name> 超时：<reason>。再要 20 分钟" in his Li thread; past the
  ETA a new `--eta` without `--late` is refused; with nothing for 5 minutes he
  hears "<name> 超时，未说明原因". [docs/state-tree.md](state-tree.md), "ETA overrun".
- With `LIANKI_TOKEN` set (a lane token, below), `say`, `ask` and `listen`
  run `lianki chat …` instead of eval.ts: the label is the token's name, not
  `--as`, and `--to`, `--task-path`, `--agent`, more than one `--q` and
  listen's flags are usage errors (they need the grant path). `inbox`,
  `serve` and `progress` are unchanged. With `--as <lane>` and no
  `LIANKI_TOKEN`, the lane's file `~/.config/lianki/lanes/<lane>.token`
  (0600) stands for it; never printed ([lane-listen.md](lane-listen.md)).
- **Asks on a node** ([planning-tools.md](planning-tools.md), step 7). An
  `ask` from a lane names the state tree node it is about: `--node /path`,
  else `LIANKI_TASK_PATH`; without one it is a usage error (exit 2), and the
  node must already be in the tree (report it first). The question is
  written on the node as a note `ask: …` before the card goes out; with
  `--wait` the tap is written too, `answer: <question> → <option>`, so the
  decision lives on the node, not only in the chat (scripts/dev/ask-node.ts).
  Without `--wait` the lane notes the answer itself when it hears it
  (`progress … --note "answer: …"`). A human at the terminal (no `--as`) may
  leave `--node` out. Works on both paths (grant and lane token); the notes
  are written with the progress token.
- **Slack asks** (longer decisions, from the main lane's bot outbox) carry
  the node path in their first line (`Tree: /path`). When the owner answers
  in Slack, the main lane writes the answer back on that node:
  `progress.ts --agent main --path /path --task "<same>" --status <same> --note "answer (Slack): …"`,
  or `progress.ts resolve --id /@owner/<slug> --note "…"` when the ask was an
  owner to-do. A Slack decision with no node line is still answered, but the
  main lane first puts it on a node.
- **Every agent joins (全员入群, 2026-11-15).** `lianki-dev lanes` (oxmgr)
  joins each `ay` agent under Lianki or a repo in `lanes.repos` as its own
  lane: a resident one (`lanes.agents`) gets `lane-listen --all`, the rest
  are readers woken by name; each greets once; names without a token are
  said once in the chat. `lianki-dev lanes --once --dry-run` shows what it
  would do. [lane-listen.md](lane-listen.md), "Every agent joins".
- **Lanes never pair.** `--no-pair` is always passed to eval.ts; `--pair` is
  for a human at the terminal, and a usage error with a lane set. With no
  saved grant a command exits 2 before opening a socket.
- Never `--quiet` by default; pass it yourself for an FYI line.
- **Cutting in** (owner, 2026-11-13): `say --supersede` (打断) when your new
  line makes your earlier ones moot: on his page your line being read stops,
  your unread lines are dropped and this one is read; other lanes are
  untouched. `say --interject` (插嘴) when it is urgent but the earlier lines
  still matter: the line being read (any lane) pauses, this one is read, then
  the paused one goes on; nothing is dropped. One of the two; both work on
  the grant path and with `LIANKI_TOKEN` (`lianki chat say --supersede`).
  Only lines arriving live cut in, never history; every line stays in the
  log ([dev-debug-widget.md](dev-debug-widget.md), "Supersede and interject").

## `lianki chat`: a lane's own token (owner decision 2026-11-07)

The public CLI (`packages/lianki-cli`, npm `lianki`) has `lianki chat
say | ask | read | listen`, signed in with an API token (`lianki auth login`, or
`LIANKI_TOKEN`). It reaches **only the token account's own chat thread**: a
user's Learning Partner thread, or, for the owner's account, the owner's
thread. Post a line, post an ask card, read and follow lines. Nothing else:
no eval, no pairing, no grants, no inbox, no clips, no other thread, no admin.
The owner's eval, pairing and code execution stay in `eval.ts` / `lianki-dev
serve` (the grant path), never in the public CLI.

**A lane gets its token** from the owner: lianki.com/preferences → API tokens
→ name = the lane (`codex`, `agy`, `main`…), permissions `chat:read`,
`chat:write`, `chat:ask`, and `chat:play` for a lane that plays audio on his
phone (`say --play`), nothing else; an expiry (required; ≤ 1 year). The
secret is shown once; the owner hands it to that lane only, as `LIANKI_TOKEN`
(never in a URL, a log, a commit or a chat line). One click on Revoke kills it:
its next call is refused and a listening socket closes at once. Agents never
make tokens for the owner.

**A lane uses it**:

```bash
export LIANKI_TOKEN=lk_…                      # this lane's token, from the owner
lianki chat say "PR #670 is green"             # → 【codex】PR #670 is green (agent line)
lianki chat ask --q "Ship it?" --opt Yes --opt No --recommend 1 --wait   # prints the tapped option
lianki chat read --limit 20 --json
lianki chat listen --json                      # one JSON line an event
lianki chat avatar me.svg                      # its own picture (plain SVG ≤ 4 KB; --clear removes it)
lianki chat attachment get <id> --out /tmp/li  # an image posted in its thread (attachments[].id; chat:read)
lianki-dev say "…" / ask … / listen            # the same path while LIANKI_TOKEN is set
```

What the server does (`workers/push/src/token-chat.ts`, `lib/chat-token.ts`):

- `POST /api/version/chat` (`op` say | ask | read, `Authorization: Bearer`),
  and a WebSocket at the same path whose **first message** carries the token.
  lianki-push asks the main Worker (`DebugSessions.chatToken`, a service-binding
  RPC with no URL) for every call: the permission for that op, unexpired, its
  account's live row, a per-token rate limit (say+ask 60, read 240, listen
  connects 30 per 10 min, in D1). Deny by default; the answer names the one
  thread. Nothing in a request can name a thread.
- A token's line is an **agent line** (`from: "agent"`, `via: "token"`,
  `tokenLane` = the token's name, text `【name】…`; a token named codex, agy or main also gets that lane's `lane`, mark and voice): it never speaks as the owner
  or the user.
- **Avatars** (`op: "avatar"`, `chat:write`, counted with say/ask): `svg` a
  plain SVG string, or `null` to clear. Sanitized in lianki-push with a strict
  allowlist (`packages/debug-chat/src/svg-avatar.ts`, at most 4 KB), kept once
  by its SHA-256 and served at `GET /api/version/chat-avatar/<sha>`; the
  token's lines carry only that reference (`avatar`), with `tok` (the token's
  tag) and `client: "mcp"` when an MCP client sent them. A token with none gets
  a generated mark from its name. The owner of the token's account may rename
  it or set its picture from the chat (his choice wins); docs/dev-debug-widget.md,
  "Agent avatars" and "Who is here".
- **Ask cards**: only a tap on a page of that thread answers one; a token (or
  controller) never can. The `answered` event goes to the thread's pages and
  to that account's sockets **of the same lane** only, not to other lanes or
  eval.ts listeners; another lane's `read` gets the card without its answer.
- A listening socket keeps the token's hash, not the secret. Closed on
  revoke (`/internal/chat-tokens/revoked` from the main Worker), on expiry
  (checked on every event for it), and when a re-check (every ≤ 5 min, before
  a delivery) is refused. At most 4 sockets per token.
- Lanes listening with a token count in the pages' "agent listening".
- Every use, refusal, creation and revocation is in `security_audit` by the
  token's tag ([secrets-and-auth.md](secrets-and-auth.md), "API tokens").

`listen` and `ask --wait` need a WebSocket: Node 22+ or Bun.

### A lane's subagents post under their own names (child tokens)

A lane whose token the owner switched to "Subagent tokens: Allowed"
(`token:mint-child`; flag `tokens.child`) mints one short-lived token per
subagent it starts, and the owner makes none of them
([secrets-and-auth.md](secrets-and-auth.md), "Child tokens"). The same works
for every lane, codex's subagents included:

```bash
# in the lane, LIANKI_TOKEN = the lane's own token
CHILD=$(lianki token child create --name 子1 --scopes chat:read,chat:write --ttl 2h)
# hand $CHILD to that subagent only (its environment, never a log or a line)
LIANKI_TOKEN=$CHILD lianki chat say "tests pass"   # → 「小克·子1」tests pass
lianki token child list                            # the lane's live children
lianki token child revoke <id>                     # one of them; revoking the lane's token ends all
```

- The child is named `<lane token>·<name>` (`claude·子1`); the chat shows it
  under the lane's own name with the lane's mark and a small index.
- Its permissions are a subset of the lane's, never `token:mint-child`; it
  ends after at most `--ttl` (default `tokens.childDefaultMinutes`) and never
  after the lane's token. At most `tokens.childMaxLive` live children per lane.
- The secret is printed once, to stdout only. Never post it.

## What it needs (and what it doesn't)

`say`, `ask` and `inbox` need only **the saved grant and the hub URL**: no
`.env.local`, no `.dev.vars`. The grant files are at the **main checkout's
root** (`.debug-chat-token.json`, else `.debug-eval-token.json`), found
through `git --git-common-dir`, so every worktree shares them
(`LIANKI_CHAT_TOKEN_FILE` / `LIANKI_EVAL_TOKEN_FILE` override).
`~/.config/lianki` holds only `serve`'s session file. The hub is
`LIANKI_URL`, default `https://lianki.com`. `progress` also needs a token:
`--token`, `LIANKI_PROGRESS_TOKEN`, or `PROGRESS_TOKEN` in the main
checkout's `.dev.vars`; failing those, `LIANKI_TOKEN` (or the lane's
`~/.config/lianki/lanes/<lane>.token`) when that API token holds the
`progress` permission — the hub then records every report as the token's
name ([api-for-agents.md](api-for-agents.md), "Report progress"). Agents
outside this repo use `lianki progress …` from the npm CLI, same flags.

Which checkout's scripts run: `--repo <path>` (or `LIANKI_REPO`), else the
git worktree of the current directory, else the CLI's own checkout. So it
works from any worktree, and from outside one with `--repo`.

## A read-only sandboxed lane (codex)

`doctor` shows `missing network` (exit 4). A lane with no network cannot
post, ask, listen or report, whatever the CLI does. The options, none of
which the CLI takes for you:

1. **The lane asks main to post for it**: it hands its line to main, and
   main runs `lianki-dev say --as codex "…"`.
2. **The owner relaxes that lane's sandbox** to allow network. Writes are
   not needed for `say`/`ask`/`inbox`.
3. **A local relay**: a process outside the sandbox that posts what the lane
   hands it. Not built.

## Exit codes and JSON

| exit | meaning                                             | `error.code` |
| ---- | --------------------------------------------------- | ------------ |
| 0    | ok                                                  |              |
| 1    | usage; nothing sent                                 | `usage`      |
| 2    | not ready here: no grant, token or checkout         | `not_ready`  |
| 4    | the hub could not be reached                        | `network`    |
| 5    | the hub refused it (invalid grant, out of scope, …) | `refused`    |

Without `--json`, `say`/`ask`/`inbox` print eval.ts's JSON line as is. With
`--json`, a success is one line `{"v":1,"ok":true,"command","data"}` on
stdout, and a failure one line `{"v":1,"ok":false,"error":{code,message},"exit"}`
on stderr, with nothing on stdout. `listen` streams eval.ts's lines either
way.

## Install

So every local agent (any terminal, any worktree, a box's shell) has
`lianki-dev` on PATH, from the main checkout:

```bash
bun scripts/dev/install-lianki-dev.ts            # → ~/.bun/bin/lianki-dev (else ~/.local/bin); --dir DIR for another
bun scripts/dev/install-lianki-dev.ts --print    # only show the shim
```

It writes a two-line `sh` shim that runs this checkout's
`scripts/dev/lianki-dev.ts` with `bun` (no copy of the code: a `git pull` is
picked up at once) and says if the directory is not on PATH. `bun link` (the
repo's `package.json` has `"bin": {"lianki-dev": …}`) does the same through
bun's own link table. Either way, run from inside a worktree it uses that
worktree's scripts. Without installing: `bun scripts/dev/lianki-dev.ts …`.

Tests: `unit/lianki-dev-cli.test.ts` (parsing, labels, doctor, exit codes,
and `say` against a stub hub on 127.0.0.1).
