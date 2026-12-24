import { publicCfg } from "@/lib/config-client";
import { dropForeignParens } from "./foreign-parens";
import type { SayPart } from "./say-parts";

/** Fixed CSV imports have distinct example/translation fields. Don't infer
 * the study mode from display labels, glosses, or ordinary bilingual cards. */
export function isBilingualEnglishList(source: string | null | undefined, lang: string): boolean {
  return /^en(?:[-_]|$)/i.test(lang) && source?.startsWith("import:bilingual:") === true;
}

export function bilingualEnglishParts(
  card: { term: string; ex?: string },
  lang: string,
  skipForeignParens = publicCfg("words.speak.skipForeignParens"),
): SayPart[] {
  const clean = (text: string) =>
    (skipForeignParens ? dropForeignParens(text, lang).text : text).trim();
  const term = clean(card.term);
  const example = clean(card.ex ?? "");
  const parts: SayPart[] = [];
  if (term) parts.push({ kind: "word", text: term, lang, bilingualEnglish: true });
  if (example && example !== term)
    parts.push({ kind: "example", text: example, lang, bilingualEnglish: true });
  return parts;
}

type Voice = Pick<SpeechSynthesisVoice, "name" | "voiceURI" | "lang" | "localService">;

/** Apple's preferred reader, but only if this browser actually exposes it. */
export function localAvaEnhanced<T extends Voice>(voices: readonly T[]): T | undefined {
  return voices.find((voice) => {
    if (!voice.localService || voice.lang.toLowerCase().replace("_", "-") !== "en-us") return false;
    const name = `${voice.name} ${voice.voiceURI}`;
    return /(?:^|[^a-z])ava(?:[^a-z]|$)/i.test(name) && /enhanced/i.test(name);
  });
}

type Utterance = Pick<SpeechSynthesisUtterance, "onstart" | "onend" | "onerror">;

/** Safari can report an error after onstart, or cancel without onend. Both are
 * terminal for this attempt. Retry the full part once via the other engine;
 * callbacks from a row the learner has left must never restart audio. */
export function playBilingualBrowserUtterance(
  utterance: Utterance,
  h: {
    speak: () => void;
    current: () => boolean;
    start: () => void;
    done: (played: boolean) => void;
    retryAfterStart: boolean;
    fallback: (cancelPending: boolean) => void;
    arm: (fn: () => void) => void;
    disarm: () => void;
  },
): void {
  let started = false;
  let settled = false;
  const active = () => !settled && h.current();
  const settle = (fn: () => void) => {
    if (!active()) return;
    settled = true;
    h.disarm();
    fn();
  };
  utterance.onstart = () => {
    if (started || !active()) return;
    started = true;
    h.disarm();
    h.start();
  };
  utterance.onend = () => settle(() => (started ? h.done(true) : h.fallback(false)));
  // A broken sentence is not useful listening practice, so retry it whole.
  // Do not repeat an already-started headword; keep going to its example.
  utterance.onerror = () =>
    settle(() => (started && !h.retryAfterStart ? h.done(false) : h.fallback(false)));
  h.arm(() => {
    if (!started) settle(() => h.fallback(true));
  });
  try {
    h.speak();
  } catch {
    settle(() => h.fallback(true));
  }
}
