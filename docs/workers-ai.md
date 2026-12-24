# Workers AI

Every LLM and TTS call in the app goes to Cloudflare Workers AI. There is no
OpenAI dependency left at runtime — `lib/workers-ai.ts` is the only place that
knows about the provider.

The one exception is a user's **own** AI (BYOK, [byok.md](byok.md)): with it
on, the reader's selection translation and word meanings are called from the
user's browser to their own provider with their own key — never through
`lib/workers-ai.ts`, never charged, never written to the shared caches.

A second exception: Li's read-aloud in a **provider voice** (`google:` /
`azure:`, flag `voice.cloud-voices`) is synthesized by Google Cloud TTS or
Azure Speech in `lib/cloud-voices.ts`, paid from credits as `voice.cloud`
([li-sound-hub.md](li-sound-hub.md), "Provider voices").

Every other call is paid from the user's credits, held before the call and
settled after: [payments.md, "What costs credits"](payments.md#what-costs-credits)
(`lib/payments/metered.ts`, prices in `lib/payments/prices.ts`).

## Setup

```bash
CLOUDFLARE_ACCOUNT_ID=...   # dashboard → account id
CLOUDFLARE_AI_TOKEN=...     # API token with Workers AI read/run
```

`CLOUDFLARE_API_TOKEN` (the name wrangler already uses) is accepted as a
fallback, so a deploy token works — but prefer the AI-specific name, which can be
scoped to Workers AI alone. Without both, the AI routes return 500 with
`Workers AI is not configured: …`; the blog index degrades to untranslated text
instead, which is its documented behavior.

Models are env-overridable, so a model change needs no deploy of new code:

| Env | Default | Replaces |
| --- | ------- | -------- |
| `WORKERS_AI_MODEL` | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | `gpt-4o-mini` |
| `WORKERS_AI_MODEL_HQ` | `@cf/openai/gpt-oss-120b` | `gpt-4o` |
| `WORKERS_AI_TTS_MODEL` | `@cf/myshell-ai/melotts` | `tts-1` |

Speech to text is not env-overridable: its models are a whitelist in
`lib/stt.ts` (see "Speech to text" below).

| STT model | role | USD / audio minute | neurons / min |
| --- | --- | --- | --- |
| `@cf/openai/whisper-large-v3-turbo` | default | 0.000513 | 46.63 |
| `@cf/openai/whisper` | fallback | 0.000453 | 41.14 |
| `@cf/deepgram/nova-3` | owner's `?model=` / bench only | 0.0052 (REST); 0.0092 over websocket | 472.73 |

From [the pricing page](https://developers.cloudflare.com/workers-ai/platform/pricing/)
on 2026-10-29, at $0.011 per 1,000 neurons above the free 10,000 a day. The
page rounds both Whispers to $0.0005; the figures above are the neurons
worked out, and match `wrangler ai models --json` for turbo and Nova-3.

## Why REST and not a binding

Production runs on **Vercel** behind Cloudflare's proxy (`x-vercel-id` is
present on lianki.com), not on Workers — so there is no `env.AI` binding to bind
to. These are account-scoped REST calls, which work identically from Vercel, from
`wrangler dev`, and locally.

## Why no `workers-ai-provider`

The native AI SDK provider (`workers-ai-provider@4`) requires `ai@^7` and
`@ai-sdk/*@^4`; this app is on `ai@6`. Adopting it would drag a major SDK upgrade
into an unrelated change.

It is not needed anyway: Cloudflare exposes an **OpenAI-compatible** endpoint at
`/accounts/<id>/ai/v1`, so both the `openai` SDK and `@ai-sdk/openai` work with
nothing but a `baseURL` swap. That is why the chat migration is a one-line change
per route.

One catch with `@ai-sdk/openai`: since v2, `provider(model)` is the **Responses
API** (`/v1/responses`), not chat completions. Write
`workersAiProvider().chat(model)` for `/v1/chat/completions`, the endpoint this
layer documents. The blog translation (`/api/translate`) used the bare form
while signed-in readers sat on a blank post until 2026-12-24.
`app/api/roadmap/generate/route.ts` still uses it.

## TTS is the part that actually changed

The compatibility layer covers `/chat/completions` and `/embeddings` only — **not
audio**. Speech uses the native `/ai/run/<model>` endpoint, and MeloTTS is not a
drop-in for `tts-1`:

> **Cloudflare's model docs are wrong about the response, in two ways.** They
> say binary MP3 with `content-type: audio/mpeg`. Verified against the live API,
> it is actually a **JSON envelope** — `{"result":{"audio":"<base64>"},"success":true}`
> — and the decoded bytes are **WAV** (`RIFF`), not MP3.
>
> Both mattered: the first version of this client *rejected* a JSON
> content-type as an error envelope, so every TTS request would have failed in
> production while passing every test written from the docs. And the routes
> declared `audio/mpeg` for what is really RIFF. `workersAiSpeech` now decodes
> the envelope and returns `{ audio, contentType }`, with `sniffAudioType()`
> reading the container off the magic bytes so a future format change follows
> automatically. The binary path is kept, since the docs describe it and the API
> may yet behave that way.

- **No voice selection.** One voice per language. The six OpenAI voices
  (alloy/echo/fable/onyx/nova/shimmer) have no equivalent, so the voice picker in
  the self-intro UI was removed rather than left controlling nothing. Its i18n
  keys are still in `page.content.ts`, unused, in case voices return (Deepgram
  Aura on Workers AI has them, English only).
- **No speed control.** `speed` is still accepted and validated by
  `/api/self-intro/tts` so older clients keep working, but it does nothing. The
  native `<audio controls>` player still offers playback speed.
- **Language must be supplied.** `tts-1` inferred it from the input; MeloTTS
  takes a `lang`. Callers that already send `language` (self-intro) have it used;
  otherwise `resolveTtsLang()` guesses from the script — kana → `ja`, Hangul →
  `ko`, Han → `zh`. Supported: `en`, `es`, `fr`, `zh`, `ja`, `ko`. An unsupported
  locale falls back to the guess instead of being passed through, which the model
  would reject.
- **The TTS cache key now includes the provider.** Otherwise MeloTTS audio would
  be stored under a key naming an OpenAI voice, and cached `tts-1` clips would
  keep being served as if current — the same text sounding different depending on
  cache age, with nothing in the key to explain why. Existing cached entries are
  simply never hit again; they are not deleted.

## Speech to text

`POST /api/debug/stt` transcribes one utterance for the debug chat's mic
(`lib/stt-handler.ts`, `lib/stt.ts`, `workersAiTranscribe` in
`lib/workers-ai.ts`).

```
POST /api/debug/stt[?model=<id>][&lang=<bcp47>]
Content-Type: audio/webm | audio/ogg | audio/mp4 | audio/wav | audio/mpeg   (codecs= ignored)
<raw audio bytes, ≤ 2 MiB>

200 {"text": "…", "model": "@cf/openai/whisper-large-v3-turbo", "ms": 812, "language": "ja",
     "signals": {"decoder": "whisper", "vadShare": 0.94, "logprob": -0.3}}   (see "Silence guard")
401 guest · 405 not POST · 415 other type · 413 too large · 400 empty
429 over the limit (Retry-After) · 502 the model(s) failed
```

- **Who.** Any signed-in user. 120 requests per user per 10 minutes (the
  owner 600, for the bench). The limiter is `lib/rateLimit.ts`, as for the
  other AI routes: per isolate, so a spread-out burst can get a little more.
- **Model.** `?model=` is honoured for the owner only (`isOwner`), and only
  from `STT_MODELS`; everyone else, and any other value, gets the default.
  `?lang=` forces one language (optional). `?hint=zh|ja|en` is softer: it
  only picks the prompt (below); the mic sends it.
- **Fallback.** When the default fails, the fallback is tried once. A model
  the owner named explicitly is not replaced, so the bench sees real errors.
- **Logs.** `debug.stt` with model, bytes, ms, the transcript's length, the
  hint and the detected language. Never the audio or the text.
- **Data.** [Cloudflare's data usage page](https://developers.cloudflare.com/workers-ai/platform/data-usage/)
  (read on 2026-11-06): customer content is not used to train models, and inputs
  and outputs are not retained after the request for standard inference (AI
  Gateway logging would change that; we do not use it here). It is still a third
  party hearing the audio: other people's voices do not go there without their
  agreement.

### Which model, and why

Measured on 2026-10-29 against the live API, with the word lists' recorded
example sentences (VOICEVOX ja, Kokoro zh/en, pulled from R2) and a WAV of
ja → en → zh back to back:

| clip | whisper-large-v3-turbo | whisper | nova-3 `language=multi` |
| --- | --- | --- | --- |
| ja 君を生かすも殺すも僕次第だ。 | exact | 君を**イカス**も殺すも**ぼく**次第だ | exact, but a space between every word |
| zh 学生去学校，肩上背着书包。 | exact | traditional, 竟然讓…書報 | **""** |
| en | exact | exact | exact |
| ja + en | en only; **both with the prompt** | romaji + en | en only |
| ja + en + zh | all three (zh mostly simplified) | garbled ja, en, zh | en only |

So the default is **whisper-large-v3-turbo**, which is also the cheapest.
**Nova-3 on Workers AI has no Chinese**: `language=zh` is refused ("No such
model/language/tier combination"), and `multi` or `detect_language` answers
an empty transcript. Its multilingual mode covers en/es/fr/de/hi/ru/pt/ja/it/nl.
It stays on the owner's list for the bench, since it may do better on the
owner's real ja/en speech; its Japanese spaces are removed (`joinCjk`).

Whisper settles on one language per window, so without a hint it dropped
the Japanese from a ja + en clip. `STT_PROMPT`, an `initial_prompt` that
itself mixes 日本語, English and 中文, fixed that, and did not leak into a
clip of silence. It is sent only when no `?lang=` is given.

**The hint (`?hint=`, 2026-10-30).** `STT_PROMPT` leads with Japanese, and
short Chinese clips from the owner came back as katakana nonsense
(「シェイカーマイカフォン。」). On his 12 saved clips (`~/lianki-voice-clips`,
10 zh, 2 en), a simplified-Chinese-led prompt (`sttPrompt("zh")`) beat
`STT_PROMPT` on every Chinese clip: simplified output instead of
traditional, 銀外 → 另外, punctuation kept, and no katakana (that clip came
back as English instead). `language: "zh"` was worse: it dropped all
punctuation and turned both English clips into Chinese. So the hint only
swaps the prompt, and Whisper still detects. ja and en keep `STT_PROMPT`.
The mic's hint (`packages/debug-chat/src/stt-hint.ts`) is the language of the
owner's last **typed** line (kana → ja, else Han → zh, else Latin → en), else
the device's language. Dictated lines never teach it, so a misheard line
can't make the next one worse.

Silence hallucinations (「ご視聴ありがとうございました。」, "Thanks for
watching", 「明镜需要您的支持」 — Whisper's subtitle credits) are handled
twice. Turbo is sent `STT_ANTI_HALLUCINATION` (`condition_on_previous_text:
false`, `no_speech_threshold: 0.5`), and the mic then runs the silence guard
below on every final.

### Silence guard

The owner, 2026-11-06 01:00 JST: 「明镜需要您的支持」 showed up in the chat and
was never said. `packages/debug-chat/src/stt-guard.ts` holds the phrases and
limits as data, with one engine (`judgeFinal`) and no per-language code. It
runs inside `createMic`'s `send`, on every final from any route, before the
queue. So a dropped line reaches no command tap, no chat line, no send or send
cue (`dictated` starts those, and only a chat line reaches it), and no polish
(which only edits a line that was sent). The start and end cues follow the
VAD and still play: they say speech was heard, not that a line went out.

**What each route really returns.** Measured 2026-11-06, live and on files:

| route | no_speech_prob | avg_logprob | other |
| --- | --- | --- | --- |
| Workers AI turbo | present, **0 on all 243 texts**, speech or noise | present; overlaps | `duration_after_vad`, `language_probability`, `compression_ratio` |
| Workers AI `whisper` (the fallback) | absent | absent | `text`, `word_count` only |
| Nova-3 (owner's bench) | not measured | not measured | not in this run; `readStt` reads only its transcript and language |
| mlx-whisper (turbo weights) | present, **under 0.0005 on every clip**, speech or noise | present; overlaps | `compression_ratio` |
| SenseVoice (sherpa-onnx) | absent | `ys_log_probs` is empty | `event`: `Speech` on all 120 DEMAND windows, `BGM` on 8 of 82 generated clips and 3 of the owner's 211, so it does not sort speech from noise |

Only Workers AI turbo and the fallback were measured live. So no gate reads `no_speech_prob` (these weights never raise it) or
`avg_logprob` alone (the owner's real clips run −3.71…−0.05 on turbo; noise
that gave text −1.15…−0.21). `logprob` is passed along and logged, for later
tuning. The guard does read:

| gate | reason logged | limit (`STT_GUARD`) | based on |
| --- | --- | --- | --- |
| loudest 32 ms frame | `silent-audio` | 0.008 | the owner's quietest of 211 clips peaks at 0.0101 |
| Silero speech, when it ran | `no-speech-frames` | 160 ms (was 32) | raised 2026-11-15 for café noise; at 32 ms all 211 clips passed, 160 ms not re-measured |
| turbo's own VAD share | `route-vad` | 0.25 | owner's lowest with text 0.295; noise down to 0.108 |
| stock phrase, whole line | `stock-credit`, `stock-courtesy` | below | |

**Live thresholds (owner, 2026-11-15).** In a café, background sound became
lines he never said, so the gate before the speech model was raised and made
live: public config keys at /dev/config, read by the page (`DebugEval`) and
handed to the mic, applied from the next utterance with no deploy.
`stt.vadPositive` / `stt.vadNegative` (Silero's start/end thresholds in normal
mode, default 0.5 / 0.35, was 0.3 / 0.25), `stt.vadWhisperPositive` /
`stt.vadWhisperNegative` (whisper mode, 0.35 / 0.25, was 0.2 / 0.15), and
`stt.guardMinSpeechMs` (the `no-speech-frames` gate, 160 ms, was 32). A negative
not below its positive is clamped to positive − 0.05 (`vadThresholdsOf` in
`adaptive.ts`); `__lkVoiceAdapt = { NORMAL_POSITIVE: … }` on the page still wins.

**The phrases.** The whole line, normalized (NFKC, case, punctuation, spacing,
Traditional folded onto Simplified), must be one phrase or a run of them; `…`
stands for at most 40 characters and never opens a phrase. So 「他说感谢观看这个
视频的人」, "Thanks for watching my talk" and 「什么是明镜与点点栏目」 are not
matched, however faint. Two kinds:

- **credit** (明镜…, 请不吝点赞…, 字幕志愿者…, Amara credits): no one says it as
  a whole line. From a Whisper decoder it goes on the words alone, because
  weak evidence would miss it: 3 of 5 请不吝… on café noise came with 3.9–4.9 s
  of Silero "speech" at a mean over 0.6 and a logprob near −0.2. The cost: read
  aloud on its own to cloud Whisper, it is dropped too.
- **courtesy** ("Thanks for watching", 谢谢观看, anything whose slot could be
  prose): dropped only with weak evidence, under 1.2 s of speech or a mean
  probability under 0.5 (the mic's limits from 2026-10). Said at length and
  clearly, it stays.

From a CTC decoder (SenseVoice) both need the weak evidence and nothing is cut
out of a longer line: it wrote no stock phrase on the owner's 211 clips or the 46 captured
non-speech ones, so when
one comes from it, he said it. Everyday short thanks ("Thank you very much",
수고하셨습니다) are not listed even though the fallback model says them on noise,
since the weak evidence would drop the real thing.

**Measured over the corpus**, 211 of the owner's clips and 202
non-speech clips (120 DEMAND windows of café, restaurant and traffic at −45 to
−20 dB, 82 generated); "captured" means Silero would have handed the clip over
at all (≥ 0.3 for 250 ms). The owner's clips were not deleted or changed, but
their audio was sent to Workers AI for the turbo row. That should not have
happened, and no clip goes to a cloud service for a measurement again:

| route | owner's clips dropped by the guard | captured non-speech with text that still posts |
| --- | --- | --- |
| turbo + `?hint=zh` | 7 of 196 with text (all credits SenseVoice did not hear: he said 0–8 other characters) | 2 of 46 |
| fallback `whisper` | not run | 35 of 46 ("Thank you very much." mostly) |
| SenseVoice | 0 of 211 | 46 of 46, stray words ("Yeah.", "The."); the blip rule catches single ones |
| mlx-whisper | 16 of 203 with text (made-up credits again) | 30 of 46, mostly word salad at a poor logprob |

Turbo's other 61 of 196 owner's clips were already cleaned away as prompt
echoes (`cleanTranscript`): cloud Whisper reads the prompt back on many short
clips.

**Logs.** Each drop is a `stt-dropped` devLog event: reason, `chars`, `ms`,
`prob`, decoder, logprob, VAD share. These reach the Worker logs, so never the
words (docs/local-stt.md). `stt-cleaned`, `stt-blip`, `voice-utt` and
`voice-utt-page` carry a length instead of text for the same reason. A dropped
line's text is kept nowhere and shown nowhere: the chat menu's list of them was
removed (owner, 2026-11-08: noise has nothing to do with the user).

**Whisper's additions inside real speech (2026-10-31).** In the field the
cloud route also mixed its own text into what the owner said, e.g.
「我说中文，中文字幕提供。…ert ert ert ert ert. 中文。有时夹杂日本語和English。」:
the prompt read back in pieces, a subtitle credit, and a decoding loop. Every
final transcript, cloud or local (the same `send` in `createMic`), first goes
through `cleanTranscript` (`mic.ts`), which takes out:

1. **An echo of the prompt.** The prompts live in
   `packages/debug-chat/src/stt-hint.ts` (`STT_PROMPTS`; `lib/stt.ts`
   `sttPrompt` sends them), so the mic strips exactly what the route can
   send. The whole prompt, or one of its clauses (split on 。，,.!?) of 4 or
   more normalized characters, is cut when it is a clause of the transcript;
   the whole prompt and clauses of 8 or more are cut inside a clause too. A
   short word that is merely in the prompt (a lone 中文) stays, unless all
   that is left after an echo is such scraps.
2. **Stock subtitle and outro phrases** (`HALLUCINATIONS`, now with
   中文字幕提供, 请订阅 and the prompts) when they are a clause, or a run of
   clauses, of their own anywhere in the message, or stuck on its end. Inside
   a sentence (「他说感谢观看这个视频的人」) they stay, and おやすみなさい is
   only ever dropped as a whole message. A message that is nothing but stock
   phrases is left to `isHallucination` as before.
3. **Decoding loops** (`collapseRepeats`): a token or n-gram (n ≤ 4)
   repeated 4 or more times in a row goes to one copy ("the the the the" →
   "the"), or to nothing when it is a Latin fragment that is no word ("ert").
   Three in a row ("no no no") stays, and one CJK character needs 6
   (哈哈哈哈 is laughter).
4. **Long loops** (`repeatGuard`, packages/debug-chat/src/stt-repeat.ts),
   after the three above. Step 3 misses a unit longer than four tokens: on
   2026-11-15, in a café, a final came back as 「あなたが」 and then
   「ウィッター」 hundreds of times, and was posted, read aloud and answered.
   This step reads the text as letters only (NFKC, lowercased, no spaces or
   punctuation). A unit of 1–8 letters, or one whole word, repeated
   `stt.repeatMaxRuns` times in a row (default 6), where such loops cover
   `stt.repeatMaxShare` of the letters (default 0.6), cuts the text to what
   came before the first loop plus one copy. If fewer than
   `stt.repeatMinKeepChars` letters (default 4) are left, the line is
   dropped (`stt-dropped`, reason `repetition`). A cut line's SttTag carries
   `repeat: "trimmed"`, which the voice details popover shows. A unit made
   only of digits never counts (1000000). The hub runs the same guard on
   every voice line from any client (`debug.stt-repeat` in the log). It
   acks a dropped line without posting it, and checks speaker proofs on the
   words before the cut. The three keys are public config (/dev/config) and
   take effect without a deploy.

If nothing meaningful is left, the message is dropped. Each cleaning is a
`stt-cleaned` devLog event with the counts `{prompt, phrase, repeat,
dropped, removedChars}`, never the text. A phrase is cut only from a Whisper
decoder, and only as a clause of its own: 「他说感谢观看」 stays, while 「明天见。
谢谢观看」 loses its tail, and so does a real "…Thanks for watching." there.

Request formats, all verified live: turbo takes JSON with the audio in
base64; Whisper and Nova-3 take the raw bytes with their Content-Type, Nova-3
its options as query parameters. MP3, M4A (AAC) and WAV were tested; WebM/Opus
(what Chrome's MediaRecorder makes) was not, as no encoder was at hand. If
turbo rejects it, Whisper is tried next.

Production is the Worker now, not Vercel, but it still calls the REST API
with `CLOUDFLARE_AI_TOKEN` (a Worker secret), like the other AI calls. An
`env.AI` binding would drop the token, but is not needed for this.

The bench for the owner's own voice is in
[dev-debug-widget.md](dev-debug-widget.md), "Voice clips and the STT bench".

For the owner only, the mic can stream to a local model on his Mac instead
(SenseVoice over a tailnet WebSocket, partials while he speaks), falling back
to this route on any failure: [local-stt.md](local-stt.md).

## Not migrated

`intlayer.config.ts` still declares `provider: "openai"` with `OPENAI_API_KEY`.
That is **build-time** content translation run by the intlayer CLI, not app
traffic, and intlayer exposes no custom base URL to point at the compatibility
endpoint. It is inert unless someone runs an intlayer fill.

## Verifying

`lib/workers-ai.ts` is covered by `unit/workers-ai.test.ts` (fetch stubbed).

Verified against the **live** API on 2026-09-08 with the `lianki-workers-ai`
token:

- chat — `@cf/meta/llama-3.3-70b-instruct-fp8-fast` via the OpenAI-compatible
  endpoint, returns normally.
- TTS — `@cf/myshell-ai/melotts` for `ja` / `zh` / `en`, all HTTP 200 with real
  audio. This is what exposed the JSON-envelope and WAV findings above; the
  doc-based implementation would have failed on the first request.

Still unverified: **output quality**. Whether llama-3.3 keeps the JSON contract
the vocab routes parse under real prompts, and whether MeloTTS Japanese/Chinese
is good enough to learn from, needs a human to read and listen.

## Word-list audio is rendered offline

`/api/words/tts` serves pre-rendered clips first and generates with MeloTTS
only on a miss. The clips are open voices rendered once, on a laptop, for
every word, reading and example sentence in `public/words` and
`public/alphabets` (~63k clips, ~10 KB each), and stored in R2 under
`voice/<lang>/<sha256(lang \n text)>.mp3` (`lib/voice.ts`):

| lang                   | voice                               | licence / credit                        |
| ---------------------- | ----------------------------------- | --------------------------------------- |
| ja                     | VOICEVOX engine, No.7 (アナウンス) | free incl. commercial; credit "VOICEVOX:No.7" |
| en es fr it pt zh      | Kokoro-82M                          | Apache-2.0                              |
| ko                     | none yet — MeloTTS on demand        |                                         |
| de                     | Piper, de_DE-thorsten-high          | CC0                                     |
| ru                     | Piper, ru_RU-dmitri-medium          | CC0                                     |

The credit is shown under the words page's settings while the server voice
is on. For a Japanese kana reading the engine is given the written word
(行う, not おこなう) so it can pitch-accent it, but only when it reads the
word the way the list does; otherwise it gets the kana.

To render and upload (resumable, incremental):

```bash
bun scripts/voice/texts.ts > texts.jsonl
# VOICEVOX engine (github.com/VOICEVOX/voicevox_engine releases) running on :50021
uv venv -p 3.12 && uv pip install kokoro "misaki[zh,ja]" piper-tts soundfile lameenc
(cd ~/.cache/lianki-voice/piper && python -m piper.download_voices de_DE-thorsten-high ru_RU-dmitri-medium)
python scripts/voice/render.py texts.jsonl ~/.cache/lianki-voice/out [lang ...]
bun scripts/voice/upload.ts ~/.cache/lianki-voice/out
```

A Cloudflare API rate limit makes the upload ~4 clips/s, so a full upload
takes about four hours. A Whisper transcription of samples matched the text
for sentences in all seven languages; isolated single syllables are where
any voice is ambiguous.

## Prefetch and cost

`/words` fetches audio before it is tapped (`lib/words/audio-cache.ts`), in
the owner's order (2026-10-30, `lib/words/audio-priority.ts`): the rows on
screen, then their neighbours outward across the rendered window (one below,
one above, two below, …), then five past it, and last of all today's due
words (`stock`, to the device only, for offline study). Every scroll re-orders
the wish: visible rows jump the queue and take the due-word download's slots,
and prefetches of rows that scrolled away are aborted. Within each group, all
words first, then examples, then meanings.
A tap reads three clips back to back, ~150 ms apart: the word, its meaning
(first sense, `lib/words/say-parts.ts`), and the example sentence. Each is its
own `/api/words/tts` URL in its own language.

- **On the device.** Read order is memory → disk → network. Every clip
  fetched (200s only — never a miss or an error) goes into the Cache API
  (`lianki-audio-v1`, `lib/words/audio-disk.ts`), so it plays next time, and
  offline, with no network at all. The browser's HTTP cache is not relied on:
  an iOS home-screen app drops it too often. Least recently used first out
  past 4000 clips or 120 MB, never a clip of a row on screen; the index (size,
  last use) is one JSON entry in the same cache. `navigator.storage.persist()`
  is asked once per device. The service worker (`public/sw.js`) still leaves
  `/api/` alone: the page is the only writer. Debug mode logs each `play`
  with `from: memory | disk | network`.

- **Limits.** 6 fetches at once, 300 _generated_ clips per tab session (a
  recording, a MeloTTS clip already in R2, or a prefetch aborted because its
  row scrolled away does not count), an in-memory LRU of 200 blob URLs
  (revoked on eviction), and nothing at all on Save-Data or 2G. A 429 pauses
  prefetch for its Retry-After. A tap goes ahead of every prefetch, and
  fetches all three parts of its row at once (`warm`): the meaning and the
  example arrive while the word plays. A text with no voice (404
  `X-Voice: miss`, or 400) is remembered and goes straight to the browser's
  speech, for that part only.
- **Edge Worker for recordings.** `lianki-voice` (`workers/voice`, a few KB)
  owns the zone route `lianki.com/api/words/tts*`. A recorded clip comes from
  Cloudflare's edge cache or R2 with no session lookup and no Next.js —
  `public, max-age=31536000, immutable`, with an ETag. Anything else
  (meanings, MeloTTS languages, texts not in a list, errors) is passed
  unchanged to the main Worker over its `MAIN` binding, and the route below
  answers it. Measured before (2026-10-30, `lianki_metrics`): a warm clip
  77–150 ms in the Worker (D1 session + R2), and one request in ten landed on
  a new isolate of the 23 MB main Worker, 1–2.5 s to first byte. Its timings
  are under `index1 = 'voice'` in `lianki_metrics`.
- **HTTP cache.** A recording is `public`; a MeloTTS clip `private` (it is
  behind sign-in), both `max-age=31536000, immutable`, so a device fetches a
  clip once a year at most.
- **Chat read-aloud: `store=0`.** The chat's cloud voice
  (`packages/debug-chat/src/voice-out.ts`) reads each reply sentence through
  this route with `&store=0`, because a chat line never repeats (owner,
  2026-11-02). The route (`lib/words-tts.ts`) still answers from a recording
  or R2 when that text is already there, and still generates with MeloTTS on
  a miss, but it does **not** write the clip to R2 and answers `Cache-Control:
  no-store`. The miss counts against the same per-user limit as a word's
  (600 per 10 min), so the parameter cannot buy more generation than a word
  session. A replay ("read again", a resume after a duck) plays from the
  chat's own in-memory blob URLs (last 64 sentences), not the HTTP cache.
  `lianki-voice` passes the query through untouched and never edge-caches the
  main Worker's answer. `/words` clips never send `store`, so they stay kept
  once, ever.
- **Meaning voice.** Meanings follow the "Server voice" switch like the other
  parts (2026-11-20): on, the server says them; off, the device's own voice
  does where it has one for the language (free). Meanings are not
  pre-recorded, so a meaning's first request runs MeloTTS. After that it is
  an R2 hit for everyone, since the cache key holds no user. Latin-script
  meanings are read as English, because the bundled lists' glosses are
  English.

Cost, at list prices on 2026-10-29: MeloTTS $0.0002 / audio minute (18.63
neurons), R2 class B $0.36 / M (10 M free a month), class A $4.50 / M,
Workers $0.30 / M requests (10 M included).

| item | count | cost |
| --- | --- | --- |
| Meanings to generate, once ever | 19,440 distinct first senses in `public/words` (42,935 entries, avg 10.6 chars ≈ 1 s audio) | 324 min × $0.0002 = **$0.065** (≈ 6,000 neurons, under one day's free 10,000) |
| …their R2 writes | 19,440 class A | $0.087 once |
| …their storage | ~1.7 GB if 44.1 kHz WAV | ~$0.03 / month (10 GB free) |
| A recorded word or example | 1 Worker request + 1 class B | $0.00000066 |
| A cached meaning | 1 Worker request + 2 class B (voice miss, cache hit) | $0.00000102 |
| A session that hits the 300-clip cap | ≤ 300 requests + ≤ 600 class B | **≈ $0.0003** |

So the free tiers cover about 16,000 sessions a month at the cap. Real
sessions are smaller, and a device's HTTP cache serves repeat visits for
free. The one-time MeloTTS bill for every bundled meaning is under 7 cents.
Imported lists add their own meanings at about $0.31 per million characters (≈ 94,000 s of audio).
