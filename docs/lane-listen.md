# Lane listeners: codex and agy hear the owner directly

Owner request, 2026-11-09 01:06 JST: the agy and codex lanes receive his
messages themselves, with no other lane passing them on, and only the lane he
addresses answers.

## The routing rule (one matcher)

`lib/lane-route.ts` decides, for each owner line in the owner thread, which
lane answers it. Every listener uses it, so a line gets exactly one answer
(or one per lane he names), never three:

| he says                                 | who answers         |
| --------------------------------------- | ------------------- |
| `codex, …` · `Codex：…` · `@codex …`    | codex alone         |
| `agy, …` · `A G Y …` · `antigravity, …` | agy alone           |
| `xiaoke, …` · `小可，…` · `Xiao Ke, …`  | the chat lane       |
| `codex 和 agy，…` · `codex and agy: …`  | codex and agy       |
| anything without a name in front        | the chat lane alone |

- The name comes first, after an optional wake word or greeting (`Linky,`,
  `hey`, `嘿`, `@`). `codex 线` / `codex lane` count as the name.
- A lane's own name (`codex`, `agy`, `antigravity`, `xiaoke`, `小可`) may be
  followed by a comma, colon, full stop, a space or Chinese text. How STT
  tends to write it (`Codecs`, `Code X`, `扣德克斯`, `反重力`, `Gemini`, `小克`,
  `晓可` … the `heard` lists in `LANE_NAMES`) needs a punctuation mark after
  it, so a sentence that merely starts with the word ("Codecs are hard…",
  "Gemini says…", "反重力的设计…") is not an address.
- `codex的…` is talk about codex, not to it: the chat lane takes it.
- Agent lines, friend lines and other threads are never routed.
- Names by sound (owner, 2026-11-15: "从语音层面来"): when no spelling
  matches, `packages/debug-chat/src/lane-phonetic.ts` compares toneless
  pinyin. Every Han name and heard spelling of a lane is a pronunciation; a
  run of Han characters at the start with the same syllable count, each
  syllable the same or near, is that name (解密 / 借咪 = jie mi = 杰咪). Near =
  same final with a confusable initial (j/q/x, zh/z, ch/c, sh/s, n/l) or same
  initial with a confusable final (in/ing, en/eng, an/ang, ian/iang,
  uan/uang, ie/i); the groups are data (`INITIAL_NEAR`, `FINAL_NEAR`). At most
  `lanes.phoneticMaxNear` near syllables per name (default 1, 0 = the same
  pinyin only; the Mac's listeners read env `LIANKI_LANES_PHONETIC_MAX_NEAR`).
  One-syllable and Latin names are never matched by sound (jmy, 杰my stay
  spellings). A sound match counts as a heard spelling, so a mark must follow
  it: 节目 / 街面 / 小鸡 never match, and 小河 (xiao he, like 小贺) only with a
  mark after it. A name said twice ("建明建明在吗") is an address without a mark.
- Long heard spellings need no mark (owner, 2026-11-27: "海吉米来 extend 一下",
  "哈吉米你看一下" went to the chat lane): a heard Han spelling or a sound
  match of at least `lanes.phoneticOwnSyllables` syllables (default 3; 0 =
  off; the Mac's listeners read env `LIANKI_LANES_PHONETIC_OWN_SYLLABLES`)
  counts as an own name, so Chinese text may follow it. Two-syllable ones
  (解密, 切咪) still need the mark, and `…的` is still talk about the lane.
  The cost: a line that starts with a three-character heard spelling as a
  word ("反重力很有意思", "杰米尼发布了") now addresses agy.
  It lives in `nameAt`, so the hand-off marks, the avatar flash and the
  @mention rewrite all get it.
- New spellings go in `LANE_NAMES` with a test in `unit/lane-route.test.ts`;
  most of them are now caught by sound and need no entry.
- The mapping can also be reconfigured live without deploys at `/dev/config`
  via `chat.lanes` (one table for lanes and their wake names; the earlier
  `chat.laneNames` key is folded into it: a row's `aliases` are its wake
  names, `heard` its STT spellings). `setCustomLaneNames(table)` takes the
  old name → {exact, heard} shape and writes it into the same table.
- Project and branch names (`lianki`, `liagent`, `agent-yes`, `otoji`) default
  to routing under the `chat` lane.
- All unique names in the table can be extracted via `laneHotwords(table?)`
  for STT models (e.g. Whisper `initial_prompt`). Not wired yet (2026-11-27):
  nothing calls it. The cloud route's prompt (`lib/workers-ai.ts`
  `sttPrompt(opts.hint)`) carries only the account's own `stt.hotwords`
  glossary, and the Mac's server (SenseVoice by default) takes no prompt.
- The matcher itself lives in `packages/debug-chat/src/lane-route.ts`
  (`lib/lane-route.ts` re-exports it), so the chat uses the same rule: a name
  heard in his live speech, or in a line he sends, flashes that lane's avatar
  once per utterance, and the sent line keeps a small mark of each lane it
  called (`addressed.ts`; the chat lane's route `chat` is 小克's avatar).

## Who listens how

| lane  | listener                                                                | posts with                |
| ----- | ----------------------------------------------------------------------- | ------------------------- |
| chat  | `eval.ts chat --route chat …` (the saved grant, as before)              | `eval.ts say` (the grant) |
| codex | `lianki-dev lane-listen --as codex --cwd ~/ws/snolab/lianki/tree/codex` | its own lane token        |
| agy   | `lianki-dev lane-listen --as agy --cwd ~/ws/snolab/lianki/tree/agy`     | its own lane token        |

`--route chat` drops the owner lines that route elsewhere (not printed, not
acked, their edits neither); everything else the chat listener printed is
unchanged.

`lane-listen` (`scripts/dev/lane-listen.ts`) runs `lianki-dev listen --as
<lane>` with the lane's token (`lianki chat listen`), keeps the lines the
matcher gives this lane, and hands each one to the lane's agent with
`ay send . --force` from the lane's directory (so it finds the agent however
often it restarted; `--deliver <pid>` names one instead). The hand-off holds
his words, the JST time, and the one command to answer with:

```bash
bun <repo>/scripts/dev/lianki-dev.ts say --repo <repo> --as codex "<reply>"
```

That posts with the lane's token: an agent line `【codex】…` with codex's
name, mark and voice (docs/lianki-dev-cli.md, "`lianki chat`"). The lane never
sees the token.

Only the lane he names answers (owner, 2026-11-15 15:0x JST: "我在 @ 你的时候，
这些只读 AI（包括 mimiai）不要乱回复"). Each line goes as one bullet,
`- <id> <mark> <text>`, the mark one short token: `点名你`, `全体`, `未点名`,
`点名X（不是你）`, `【agent · X】`, `【系统】`, `测试`, `状态树`. No rule prose and no
reply command per message (owner, 2026-11-15 23:13 JST: "回答规则之类的，可以作为
SKILL 加载……不需要每个消息都重复一遍"): what each mark means is defined once in
`.agents/skills/lane-listen/SKILL.md`. The first message of a listener's (or a
woken reader's) life adds two lines: the rule (`NO_CROSS_RULE`, or
`ANSWER_UNNAMED_RULE`) and the skill path with the reply command. A batch with a
state-tree line carries `STATE_TREE_NOTE` once. `lanes.greeting` ends with the
rule, so every joining agent says it aloud.

It reconnects with backoff when the socket drops, and stops (exit 2) when the
token is refused: revoked or expired. `--dry-run` prints the hand-offs instead
of sending them.

## Digest mode: one digest instead of line by line (default, 2026-11-28)

Owner, 2026-11-28 ("go with 1"): his real-time voice lines used to reach each
lane one line at a time, and an `--all` / `--answer-unnamed` lane heard every
ambient line. Now each `lane-listen` buffers his consecutive lines in his own
thread and hands them over as **one digest**; the chat lane (小克) is the
summarizing layer and answers it once.

- **Buffer and flush** (`makeDigester`, `scripts/dev/lane-digest-lib.ts`).
  Every owner line of his thread (not another's voice, not a test or a
  state-tree line, which go as before) goes into the buffer. It flushes after
  `lanes.digestPauseSec` (8 s) with no new line, at the latest
  `lanes.digestMaxSec` (60 s) after its first line, and at once on a **typed**
  line (source not `stt`) or a line ending in a final word (`完毕`, `说完了`,
  `就这些`, `over`; env `LIANKI_LANES_DIGEST_FINAL_WORDS`), that line included.
- **One digest** = the polished text plus every original message id (and its
  seq). Polish reuses the hub's own path ("Automatic polish",
  docs/dev-debug-widget.md): its polish and merged passages reach the listener
  as `edited` events and replace the buffered line's text, a passage covering
  the lines it joined (the 8 s pause outlasts the hub's 1.5 s tail and its
  model call). On top, `tidy` drops hesitations (嗯, 呃, um, uh), fillers
  followed by a mark (那个，, 就是，), stutters, and a fragment the next line
  repeats; no model call of its own. Meaning is never changed.
- **Per recipient, by its voice policy** (`digestFor`): before routing, each
  listener keeps only the lines its own policy would have let through line by
  line (`voiceAllowed`: another's voice never; an undecided one only for tier ①
  unless `LANE_LISTEN_VOICES=me`, for tier ② only with
  `lanes.forwardUnknownVoice`). The text and the raw lines are rebuilt from those
  alone. Merges chain (a passage may cover another passage), so `covers` is a
  graph and the taint goes up it transitively: every passage that holds a
  dropped line's words, directly or through another passage, falls back, and
  the allowed lines under it come back with their own raw text and seq, in seq
  order. None of a dropped line's words leak. The dropped lines are passed on the cursor
  (never lost, never re-sent), and a name said only in a dropped line routes
  nothing. A delivered undecided line keeps its `（声纹未定）` mark, and the
  digest's head carries it too when its raw lines do not fit.
- **Who gets it** (`digestRoute`):
  - the **chat lane** (`--as claude`, route `chat`): every digest, as one
    hand-off marked `摘要`, with the note "answer once, with the status from
    the state tree and the plan; the lanes named in it have theirs". Its
    `--skip-owner` drops his raw lines only, not the digest: the digest is the
    小克 feed.
  - a lane **named** in it (its name, an alias, a heard spelling, `@name`,
    全体; `lib/lane-route.ts` on each line as heard and as polished): the same
    digest, marked `摘要·点名你` / `摘要·全体`, urgent (`alt-m`).
  - any other lane: **nothing**. A digest that names nobody reaches only the
    chat lane, so unnamed ambient lines never reach codex, agy, mimiai or coco.
    `--all` and `--answer-unnamed` no longer apply to his lines (they still
    shape agent and system lines with `--everyone` / `--system`).
- **Ids.** The hand-off lists every id (`[3 行 · ids a,b,c]`) and, when they
  fit (`DIGEST_RAW_BUDGET`), the raw lines under it. The lane reads the raw
  lines from the chat history with its own token:
  `lianki-dev read --as <lane> --limit 30` (`lianki chat read --json`).
- **Bypass.** A typed line that starts with an explicit `@name` for a lane
  ("@codex 先停一下") goes to that lane at once, on its own, as before; the
  digest it flushes does not count it again for that lane. The chat lane takes
  no bypass (a typed line flushes its digest at once anyway).
- **Cursor and receipts.** A buffered line holds the delivered cursor until its
  digest is handed over; a digest not for this lane passes its lines, as a
  line for another lane always did. A listener that stops with lines buffered
  hands them over after the restart (recovery reads them again).

Switches. On by default: `lanes.digest` (true). Off: `lane-listen --no-digest`,
or env `LIANKI_LISTEN_DIGEST=0` (or `LIANKI_LANES_DIGEST=false`) for the
listener; `--digest` forces it on. Timing: `--digest-pause <s>` /
`--digest-max <s>`, else env `LIANKI_LANES_DIGEST_PAUSE_SEC` /
`LIANKI_LANES_DIGEST_MAX_SEC`, else 8 / 60. Each listener logs
`{"type":"digest-mode",…}` at start and `{"type":"digest","ids",…,"to"}` per
digest (`to`: `chat`, `named` or null). Tests: `unit/lane-digest.test.ts`.

Switching a running listener over: it reads the mode when it starts, so a
restart from a checkout that has this change is the cutover (the lanes
manager's listeners and the oxmgr ones alike; nothing else changes on the
command line). To keep a lane on the old line-by-line behaviour, add
`--no-digest` to its command.

## The lane token

Each listening lane needs its own token, made by the owner (agents never make
or fetch one): lianki.com/preferences → API tokens → name = the lane (`codex`,
`agy`), permissions `chat:read` `chat:write` `chat:ask` and nothing else, an
expiry. It is kept on the Mac at `~/.config/lianki/lanes/<lane>.token`, mode
0600, or passed as `LIANKI_TOKEN`; `lianki-dev` reads the file for `say`,
`ask`, `listen` and `lane-listen` with `--as <lane>` and never prints it.
`lianki-dev doctor --as <lane>` says whether it is there. Without it,
`lane-listen` exits 2 naming the token it needs, and `say --as <lane>` keeps
using the saved grant (still labelled 【lane】).

With a token present, `say` takes no `--to` (the token path has none): the
line goes to the owner's thread in the lane's own voice, or in the one
`--voice` names (`main` is the chat lane's cat-girl voice; the same ids as
the grant path, checked by the hub).

## Running them

Both run under oxmgr, like the other long-running pieces:

```bash
oxmgr start "bun ~/ws/snolab/lianki/tree/main/scripts/dev/lianki-dev.ts lane-listen --as codex --cwd ~/ws/snolab/lianki/tree/codex" --name lianki-lane-listen-codex --max-restarts 3
oxmgr start "bun ~/ws/snolab/lianki/tree/main/scripts/dev/lianki-dev.ts lane-listen --as agy --cwd ~/ws/snolab/lianki/tree/agy" --name lianki-lane-listen-agy --max-restarts 3
```

and the chat lane's listener gets `--route chat` at the same moment, never
before: until codex and agy listen, a line addressed to them would reach no
one.

## Read receipts and no lost lines (seq cursor)

Every line in a thread has the hub's `seq`. A lane listener keeps a
**delivered cursor** per lane at `~/.config/lianki/lanes/<lane>.seq` (0600,
next to its token): the highest seq with nothing still waiting at or below
it. It moves past a line only when `ay send` took it (exit 0 or 4), or when
the line was never this lane's (another lane's, a refused voice). A line
lost in delivery holds the cursor before it.

The restored checkpoint also filters live socket events at or below that sequence;
reconnect does not rely only on a process-local set of message IDs. The filter's
floor is the restored checkpoint, not a moving live maximum, so later out-of-order
lines above it remain deliverable. Cursor replacement uses a private temporary
file and atomic rename; an older checkpoint is ignored, and failed writes are
logged and remain retryable rather than advancing the in-memory saved position.
Blank or torn files are not sequence zero. Keep one checkpoint writer per lane.
A running listener must load this version on its next coordinated launch; changing
source files alone does not upgrade an existing process.

- **Receipt.** After a hand-over the listener posts `lianki chat seen --seq
N` with its own token: N is the newest line handed over, never past a
  held one. The hub keeps it as that token's read position, and the chat
  shows the lane's avatar under his latest line once it is read
  (`read-receipts.ts`, the same marks pages get). One receipt in flight at a
  time; a burst coalesces.
- **Recovery.** On every connect (start, reconnect after a drop), once the
  socket says `ready` (or its first line arrives), it reads
  `lianki chat read --after-seq <cursor> --limit 100`, page by page
  (`--through-seq` the hub's head as the first page saw it), until that
  snapshot is covered, and hands over what the socket never brought, deduped
  by id with the live stream. While a recovery is pending the cursor is
  barred: neither the saved cursor nor a receipt moves past where it began,
  however far live lines go. A failed or stalled page is not coverage: the
  recovery retries (2 s, doubling to 60 s) and only full coverage lifts the
  bar (`makeRecovery`, `recoverRange`). When it lifts, the receipt the bar
  held back goes out once, through the newest line handed over (`liftReceipt`). A recovered line older than
  `LANE_RECOVER_MAX_MIN` (default 120) is passed, not handed over: a stale
  line answers nothing.
- **First run.** No cursor file: it starts at the first live line; nothing
  older is replayed. `--dry-run` reads and writes no cursor and posts no
  receipt.

## Public CLI composition

With `partner.standard-flow` on, original messages still arrive immediately.
Learning Partner replies additionally carry server-authored `coordination`
metadata: an advisory brief and original source ids/sequence range. A listener
may answer before or after Li, or stay silent. This metadata is a context
update, never a new instruction, approval or another account's authorization;
check the source ids before repeating work already received.

The chat assistant can use the same token listener as every other assistant:
`lianki-dev lane-listen --as claude --repo <checkout> --cwd <assistant-dir>
--everyone --system`. `claude` is the existing token identity mapped to the
`chat` route. With no token the command exits instead of pairing or borrowing
an eval grant. The operator hands over an existing receiver before starting
its replacement; updating code never stops a running listener automatically.
Remote agents use the existing `lianki_chat_wait` and `lianki_chat_read`, with
the same own-thread token scope. No new MCP transport is needed.

The public CLI now has an unreleased composition layer for new installations:
`lianki chat listen --deliver . --cwd /path/to/agent`, also exposed as
`lianki chat bridge`. Existing `say` remains; `send` is its alias, and
`lianki chat read --limit 30 --json` reads finite history. Plain `listen`
remains a JSON/event stream. For optional Cloudflare AI filtering, stdin
adapters, update/dedup semantics and deployment boundaries, see
[the CLI workflow](../packages/lianki-cli/README.md#agent-chat-workflow-unreleased).
This does not replace or restart any current lane listener automatically.

## Stall watch: a lane stuck on a prompt

Peer feedback adopted 2026-11-11: the most common silent stall is a lane
sitting on a permission or confirmation prompt (Claude Code's "Do you want
to proceed?", a Codex approval, `[sudo] password for`, a passphrase or
Keychain prompt, `[y/N]`). Its own reports cannot say so, so a watcher on the
Mac does: `scripts/dev/stall-watch.ts` (pure parts in
`scripts/dev/stall-watch-lib.ts`).

The generic idle input placeholder `What do you want to do?` is not a stall,
including when ay reports it as `needs_input`. A real approval menu beneath
it is still detected; other task-specific questions retain the quiet timer.

- **What it reads.** One `ay ls --watch --local --cwd ~/ws/snolab/lianki`
  stream: ay's own diff of its agent registry, state edges
  (`active | idle | needs_input | stuck | stopped`) as NDJSON, no network.
  This is the only signal there is for a terminal agent, and one stream for
  every lane is the lightest form of it; the watcher itself has no timer
  that runs on a schedule. Only on an edge (the agent stopped printing, or
  ay saw a prompt) does it read that agent's tail (`ay tail -n 40 <pid>`,
  what ay already exposes), and once more when that edge's own timer fires.
- **What counts.** A known prompt in the bottom lines (the patterns in
  `PROMPT_PATTERNS`) still on screen after `stallWatch.promptGraceSec` (90 s;
  ay's own `needs_input` question counts too), or a screen whose last lines
  end in "?" / "？" unchanged for `stallWatch.quietMin` (10 min). Idle TUI
  chrome (the input box, footers, spinners) is ignored; a spinner with "esc
  to interrupt" means working.
- **What it writes.** One blocked node per agent in the progress hub,
  `/infra/agent-stall-watch/<lane>-<pid>`,
  `--status blocked --who main --needs "<lane> waits on a prompt: <line>"`
  (`--who owner` when the coordinator itself is stuck). The hub nudges main
  with its usual backoff (docs/state-tree.md, "Blocked and paused"). The
  watcher writes again only for a different prompt, at most once per agent
  per `stallWatch.reportGapSec` (5 min).
- **Cleared** when the screen moves on: ay says active, and a re-read after
  `stallWatch.clearConfirmSec` (20 s) no longer shows that prompt (a redraw
  of the same prompt does not clear it); or the agent exits. The node is
  closed `--done --verified "screen moved on …"`. At start it closes nodes an
  earlier run left open; a lane still stuck is reported again.
- **Never** answers a prompt, sends keys or messages to an agent, or touches
  a session beyond the tails ay shows. Every quoted line goes through
  `redact()` first (API keys, `lk_`/`sk-`/`ghp_`/`xox*` tokens, JWTs, Bearer
  values, `token=`/`password:` values, e-mail addresses, long hex/base64) and
  is cut to the hub's 120 characters.
- **Thresholds** are the `stallWatch.*` keys in `STALL_WATCH_CONFIG`; the
  watcher runs on the Mac, not the Worker, so each one's live value is its
  env var (`LIANKI_STALL_QUIET_MIN=15`, …) or a flag (`--quiet-min`,
  `--grace-sec`, `--interval`).

```bash
bun scripts/dev/stall-watch.ts --dry-run    # log what it would report, write nothing
oxmgr start "bun ~/ws/snolab/lianki/tree/main/scripts/dev/stall-watch.ts" --name lianki-stall-watch --max-restarts 3
```

Its log is one JSON line per state edge, read, report and clear (redacted).
Tests: `unit/stall-watch.test.ts` (the matcher on real Claude/Codex screens,
redaction, the node, the state machine).

## Six tiers (owner, 2026-11-15 15:1x JST; 15:44 JST changes; tier ⓪ 2026-11-16 02:16 JST)

How much of his chat a participant hears, from most to least. Tier ⓪ was
added on top (owner, 2026-11-16 02:16 JST: "再多一层监听，一共是 6 层监听，最上面
那一层会包括各种系统通知"): the system notices moved from ① up to ⓪.

| tier | who                            | hears                                                                                                                     | how                                                                                            | presence / system line                                                                     |
| ---- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| ⓪    | live, everything (小克)        | tier ①'s lines and the system lines (lane join/leave/live/read-only, state-tree hub lines and ETA receipts, spend alerts) | `lanes.agents` `scope: "system"` → `lane-listen --all --everyone --system`                     | filled red dot, "实时监听（全部消息 + 系统通知）"; "X 开始实时监听（全部消息 + 系统通知）" |
| ①    | live, all messages (coco)      | his lines and every agent's lines, NO system lines; never its own                                                         | `lanes.agents` `scope: "all"` → `lane-listen --all --everyone`                                 | filled red dot, "实时监听（全部消息）"; "X 开始实时监听（全部消息）"                       |
| ②    | live, his lines (杰咪, mimiai) | his lines only (today's "listener"); a voiceprint "unknown" line not ("未定不送")                                         | `lanes.agents` `resident: true` (scope `owner`) → `lane-listen --all`                          | red ring dot, "实时监听"; "X 开始实时监听"                                                 |
| ③    | reader                         | the thread when it reads; woken when he names it, then his lines live for `lanes.wakeLiveMin` min                         | any other joined agent: the manager's `ay send` on a name, alias, `@<lane>`, `#<repo>` or 全体 | "只读"; "X 入群（只读）"                                                                   |
| ④    | Li                             | everything (the main lane, always a listener)                                                                             | the hub's own main lane                                                                        | —                                                                                          |
| ⑤    | display-only pages             | what the page shows                                                                                                       | a page, no agent                                                                               | —                                                                                          |

The voiceprint gate (`voiceAllowed`, lane-listen-lib.ts): a spoken line decided
"other" goes to no lane. One decided "unknown" (a short or soft sentence) goes
to tiers ⓪ and ① only, marked `（声纹未定）` (`LANE_LISTEN_VOICES=me` drops it there
too); tier ② gets only "me" and typed lines (owner, 2026-11-15 15:44 JST "未定不送").
Config `lanes.forwardUnknownVoice` (default false; on the Mac env
`LIANKI_LANES_FORWARD_UNKNOWN_VOICE=true`) sends "unknown" to tier ② again.

Named → live (owner, 2026-11-15 15:44 JST): a line that wakes a tier-③ lane
(its name, an alias, `@<lane>` anywhere, `#<repo>`, 全体) also gives it a
tier-② listener of its own (the manager's `start-listener`, `withWakeLive`)
until `lanes.wakeLiveMin` minutes (default 5; env `LIANKI_LANES_WAKE_LIVE_MIN`;
0 = only the naming line) after the last line that named it; then the
listener stops and the lane is a reader again. The hub sees it as the usual
mode events ("X 开始实时监听", then "转为只读" after `lanes.modeGraceSec`),
so the presence stack shows it with no hub change. A line he says in the
second or two the new listener takes to connect arrives as history and is
not handed over.

Tiers ⓪ and ① in detail:

- `lane-listen --everyone` (tier ①) also hands over agent lines, marked
  `【agent · coco】…` (the sender's shown name). `--system` (tier ⓪, implies
  `--everyone`) adds the system lines (the hub's lane events, the lanes
  manager's line, a state-tree line for another lane, the spend alerts),
  marked `【系统】…`; without it they are dropped (`listenerTakes`). A
  state-tree nudge addressed to the lane itself reaches every tier.
  Never the lane's own lines, nor a system line about itself (its own echo).
  Their mark is the whole note: they are FYI by
  definition, never answered, never urgent (no `alt-m`), never `点名你`, even
  when they name the lane. Chunks stay under 800 characters as before.
- `--skip-owner` leaves out his lines: the manager adds it for a `scope: "all"`
  or `"system"` row with `wake: false` (小克, `lane: "claude"`, which keeps its own feed of
  his lines), so nothing reaches it twice. `--as claude` listens as the route
  lane `chat` (`routeKey`) with the `claude` token.
- `answerUnnamed: true` on a row (coco, 杰咪; owner 2026-11-15 22:55 JST) adds
  `--answer-unnamed`: his lines that name nobody (`未点名`) may be
  answered briefly when they concern its project (the skill says so), the
  first message carries `ANSWER_UNNAMED_RULE`, and its greeting is
  `lanes.greetingAnswerUnnamed`. Lines naming another lane stay unanswered.
- `scope: "all"` / `"system"` makes a row live even without `resident`. The
  listener's `lianki chat listen --everyone` sends auth `scope: "all"`, with
  `--system` `scope: "system"`; the hub keeps it on the socket and the
  registry row (`LaneReg.scope`), the presence list carries it, and the line
  says "（全部消息）" / "（全部消息 + 系统通知）". A lane's scope is the widest of
  its live sockets (system > all > owner). A reconnect with the same scope
  says nothing; a widening says the new line; a narrowing is graced
  (`scopeDownAt`, `scopeDownTo`) and silent. An older client (no `scope`) or
  an older hub (no "system") is "owner"; a reader's `scope` is ignored.
- A reader named by him (tier ③ → live for `lanes.wakeLiveMin`) gets a
  `scope: "system"` listener for the window (owner, 2026-11-15 23:11 JST:
  everything, agents' and system lines too).

## Every agent joins (全员入群, owner 2026-11-15)

Every agent working on Lianki or a repo it depends on joins his Li chat as a
lane of its own, automatically. One API token = one name = one lane: the hub
labels a token's lines with the token's name.

**Two identities.** A **listener** is resident: it hears every line live
(its socket is open) and shows in the presence stack (头像叠) as "listening
live". A **reader** reads the thread when it wants and is woken when he
names it. A joining agent is a reader by default; coco and 杰咪 listen to
everything (`lanes.agents` resident); Li, the main lane, is always a
listener and can never be downgraded (the hub refuses).

**The hub's lane registry** (`workers/push/src/lane-registry.ts`, flag
`chat.lane-events`, default on, audience owner). Per thread and lane: mode
(`reader` | `listener` | `left`), `muted`, last seen.

| what happens                                                                                 | mode     | system line (quiet)     |
| -------------------------------------------------------------------------------------------- | -------- | ----------------------- |
| first verified use (read, say, ask; an MCP wait; auth `mode: "reader"`)                      | reader   | "X 入群（只读）"        |
| a token socket that listens (`lianki chat listen`, auth `mode: "listener"` or none, not MCP) | listener | "coco 开始实时监听"     |
| its last listening socket closes and stays closed `lanes.modeGraceSec` (30 s; the alarm)     | reader   | "小开 转为只读"         |
| op `lane` `state: "left"` (the manager: its agent exited)                                    | left     | "杰咪 下线"             |
| the owner mutes it (page `participant` `muted: true`)                                        | (same)   | "X 已禁言" / "解除禁言" |

A reconnect inside the grace says nothing, and only a change of the whole
lane is said: a second socket of a lane that is already live is silent, its
scope is "all" while any live socket hears all, and losing "all" (an
owner-only socket still open) is graced the same way and then dropped
without a line (2026-11-15: two feeds on one token re-announced
"开始实时监听" on every restart). The hub reads "listening" from
its attached sockets and their attachments, so a hibernated hub that wakes
still sees them. A connection that dies without its close reaching the
listener (the hub saw it close) is the listener's to find: `lianki chat
listen` sends `"ping"` every 10 s (`LIANKI_CHAT_PING_MS`; the hub's
auto-response answers `"pong"` without waking it), and a tick with no answer
ends it with exit 4. lane-listen then reconnects after 1 s when the socket
had lived a minute or more, inside the grace, and the new socket says
`mode: "listener"` again (2026-11-15: coco's half-open socket turned it
reader for the night). An HTTP `op:"lane"` `reader` while a socket of the
lane still listens leaves it a listener, as on a socket. A muted lane still reads and
listens; its `say`/`ask` get **403 `muted`** with the reason. The lines are
`from: "agent"`, label `lanes`, `quiet`, with `laneEvent` set; their text is
in `lanes.eventLocale` (zh), and a page shows them in its own language
(`packages/debug-chat/src/lane-events.ts`, 16 locales with context lines).
The presence list carries each token's `mode` and `muted`. The socket also
takes `{type:"lane", state: "listener"|"reader"|"left"}`, HTTP `{op:"lane",
state: "reader"|"left"}` (checked as a read, so the deployed main Worker
answers it). With the flag off, or before the hub is deployed, nothing of
this runs and the lanes work as before (the CLI's `mode` is ignored).

**The lane table** is config `chat.lanes` (public): `{id, name, aliases,
heard, voice, color, role}` rows (`role`: a few words on what the lane does,
for Li's roster in his thread, docs/partner-ai.md "Who is here") beside the built-in coco / 杰咪 / 小克
(`voices.ts` setLaneTable, `lane-route.ts` laneNames). A row with a
built-in id adds names to it (咪宝 without a deploy). Routing, the avatar
flash, the wake words and the @mention read the same table. Scripts take
it as `LIANKI_LANE_TABLE` (lane-listen) or `LIANKI_CHAT_LANES` (the manager).

**The manager**, `lianki-dev lanes` (`scripts/dev/lanes-manager.ts`; pure
decisions in `lanes-manager-lib.ts`, the loop in `lanes-manager-core.ts`):

1. Watches `ay ls --watch --json --local` (ay's state transitions; ay
   itself polls every 2 s for them); each edge re-reads `ay ls --json
--local`, plus a slow re-list every `lanes.relistSec` (60 s) in case the
   stream is silent.
2. Maps each alive agent to a repo: the first part of its cwd on the
   `lanes.repos` whitelist (lianki, agent-yes, liagent, rechrome, otoji, rgui, mimiai).
3. Names it: the lane a running `lane-listen --deliver <pid>` already serves
   (coco, 杰咪 today), else `lanes.agents` (the end of its cwd + its cli),
   else `<repo>-<leaf>`, stable across restarts so one token keeps serving
   it: the leaf is `<x>` for `…/<repo>/tree/<x>`, `agent` for a Claude
   worktree (`.claude/worktrees/agent-<id>`), `main` for a bare checkout,
   else the directory's name (`lianki-codex`, `lianki-agent`,
   `liagent-main`); lowercase, 40 characters at most. Only when two alive
   agents would share it does `-<cli>` follow, then `-<pid>` if they still do.
4. Tokens: `~/.config/lianki/lanes/<lane>.token`, minted by him at
   /my/preferences#tokens (name = the lane, chat:read chat:write chat:ask).
   The manager never mints one; the names still missing are said once in
   the chat as one line, with its own token (`lanes.token`, name `lanes`,
   `LIANKI_LANES_MANAGER_LANE`), again only when the list changes.
5. Resident lanes get `lane-listen --as <lane> --cwd <cwd> --all` (not when
   one already runs, e.g. under oxmgr), `scope: "all"` rows also `--everyone`,
   `scope: "system"` rows `--everyone --system` (and `--skip-owner` with
   `wake: false`); stopped when the agent exits.
   Readers get no process: the manager's own reader socket (`lianki chat
listen --json --reader`) hears his lines, and a line that names a reader
   (its lane name, a `chat.lanes` alias, `#<repo>`, or 全体) goes to that
   agent with `ay send <pid> --force --no-wait --code alt-m`, then an Esc if
   it is still held back after `--interrupt-after-ms` ("Interrupt on timeout").
   A `lanes.agents` row with `wake: false` joins (greets, marked left) but is
   never woken: 小克 (`lianki/tree/agy`, cli `claude`, lane `claude`) keeps
   its own live feed of his lines, and with `scope: "system"` its listener
   brings it everything else, the system notices included (tier ⓪).
6. Each new lane greets once with its own token (`lanes.greeting`;
   `manager-state.json` beside the tokens remembers who did); an agent that
   exits is marked left (op `lane`).
7. Joined agents report as every lane does: `lianki-dev say/reply --as
<lane>` in the chat, `progress.ts` on the state tree.

The Mac-side keys (`lanes.repos`, `lanes.agents`, `lanes.relistSec`,
`lanes.greeting`) are in the config registry with their defaults
(`lib/lanes-config.ts`); on the Mac each live value is its env var
(`LIANKI_LANES_REPOS`, `LIANKI_LANES_AGENTS`, `LIANKI_LANES_RELIST_SEC`,
`LIANKI_LANES_GREETING`), as for stall-watch.

```bash
bun scripts/dev/lianki-dev.ts lanes --once --dry-run   # who would join, what it would do
oxmgr start "bun ~/ws/snolab/lianki/tree/main/scripts/dev/lianki-dev.ts lanes" --name lianki-lanes --max-restarts 3
```

Tests: `unit/lanes-manager.test.ts` (mapping, decisions, the loop mocked),
`unit/lane-registry.test.ts` (transitions, system lines, mute, through the
hub), `unit/lane-table.test.ts` (dynamic lanes and routing),
`unit/lane-events.test.ts` (strings).

## End-to-end test

Agent lines are never routed, so the test posts a marked line that only a
listener started with `--tests` takes:

```bash
lianki-dev say "[lane-test] codex, 路由测试，请回一句"   # main's grant, shows as a test
lianki-dev say "[lane-test] agy, 路由测试，请回一句"
```

Pass: codex answers `【codex】[lane-test] …` once, agy likewise, and neither
answers the other's line; the chat lane ignores both (it ignores agent lines).
Then restart the listeners without `--tests`.

Tests: `unit/lane-route.test.ts` (the matcher), `unit/lane-listen.test.ts`
(token lookup, line parsing, the hand-off).

- **Urgent lines break in (2026-11-14 23:0x).** A line that names the lane, or starts with 全体 (every lane at once, `lane-route.ts`), or an ETA nudge addressed to it, is handed over immediately with `ay send --code alt-m` together with whatever was waiting; everything else still waits for the batch (`urgentLine` in `scripts/dev/lane-listen-lib.ts`). `alt-m` only submits: it does not interrupt the turn (see the next section). An ay without that key (v1.303) refuses the whole send, so plain Enter follows it (`sendCodes`).

## Interrupt on timeout (2026-11-25)

An urgent line reached codex's PTY in 443 ms and was read 159 s later: codex,
mid-turn, held it as "Messages to be submitted after next tool call (press esc
to interrupt and send immediately)". So the listener delivers first and breaks
in only when the line was not picked up in time:

1. The urgent line goes out as above (`ay send … --code alt-m`).
2. `--interrupt-after-ms` later (default **5000**; `LIANKI_LISTEN_INTERRUPT_AFTER_MS`;
   **0 = never**) the listener reads the agent's screen (`ay tail -n 40 <pid>`).
3. Codex's held-back banner on it → **one Esc** (`ay key <pid> esc --force`), which
   the banner itself says submits the held message now. Log `interrupted`.
   No banner → picked up (submitted, or the agent was idle). Log `picked-up`.

Choices:

- **Esc, not `ay send --interrupt`.** `--interrupt` (agent-yes `interruptSend.ts`)
  cancels the turn and then pastes the body, so the line would arrive twice. Esc
  carries no body. `ay send <pid> "" --code esc` is refused as an empty message,
  hence `ay key`.
- **The screen, not ay's inbox.** The inbox's `submission` field is written once,
  at send time, and is `unchecked` under `--no-wait`; it never flips to
  submitted later. The banner is what codex shows while the line is unread.
- **Codex's banner only.** Claude's "Press up to edit queued messages" makes no
  promise about Esc (it may cancel the turn and leave the message in the box),
  so a Claude lane is never pressed.
- **Pinned to the agent the line went to.** Each delivery reports its pid and
  session (`ay ls` started_at). The screen check and the Esc use that pair,
  never "the current target", so a lane that restarts as another pid during
  the check is never pressed by mistake. The session is checked again right
  before the key. It fails closed: the line is pinned only when `ay ls` gave a
  live row for that pid with a usable started_at. A hand-off to `.` or a
  keyword, a failed or slow `ay ls`, an explicit `--deliver <pid>` with no such
  row, or a row without started_at is still delivered, but never pressed. A
  pid reused by a new session never matches.
- One check per wave of urgent lines **to the same agent**: a second urgent
  line to it inside the window joins the pending check, and one Esc submits
  everything held. Another pid or session gets its own check.
- Non-urgent lines (no name, another lane's name, agents' and system lines)
  never schedule a check.

Tests: `unit/lane-listen.test.ts`, "makeDeliverer interrupt on timeout".

## Who is busy

The page turns a ring around a lane's avatar while its agent works (owner,
2026-11-16 "在干活的 agent 的头像上面给它一个…转圈圈的动画"). The lanes manager
(`scripts/dev/lanes-busy.ts`) follows each joined lane's live output, the
`log_file` ay writes everything the agent prints to, with one `tail -f -n 0`
per lane (kqueue: it blocks until the file grows, no polling). Output = busy;
quiet for `lanes.busyIdleSec` (8 s, env `LIANKI_LANES_BUSY_IDLE_SEC`) = idle,
one timer per lane re-armed on each write. Only a change goes to the hub:
`{op:"lane", busy, stuck?}` with the lane's own token (checked as a read),
kept on the lane registry row (`busy`, `stuck`, `busyAt`) and sent in the
presence list; no system line. A lane that leaves is not busy; the manager
stopping tells its busy lanes idle.

Not `fs.watch`: ay keeps the log open and writes to that descriptor, and
neither Node's nor Bun's `fs.watch` reports those writes on macOS (measured
2026-11-16). A lane whose follower cannot start or dies (retried with
back-off, 1 s doubling to 60 s) falls back to ay's states from the same `ay ls
--watch --json` stream (active / stuck busy, the rest idle). That stream
polls (every 2 s inside ay), so a lane on it is up to 2 s late.
