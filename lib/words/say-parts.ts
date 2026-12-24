import { BACK_ORDER, type BackPart } from "@/lib/words/row-layout";
import { spokenText, type SpokenCard } from "@/lib/words/spoken";
import { publicCfg } from "@/lib/config-client";
import { dropForeignParens } from "@/lib/words/foreign-parens";

/**
 * What a tap reads aloud: the word, then its example sentence, then its
 * meaning (the row's order, lib/words/row-layout.ts) — each its own clip, in
 * its own language.
 */
export type PartKind = "word" | "meaning" | "example";
/**
 * `owner`: the card it belongs to (its key), so the spoken-word highlight
 * lights that card's example and no other card showing the same sentence.
 */
export type SayPart = {
  /** Explicit playback from the private original recording; never substitute a synthetic voice. */
  originalOnly?: boolean;
  /** English listening behavior of a fixed bilingual CSV, not other decks. */
  bilingualEnglish?: boolean;
  kind: PartKind;
  text: string;
  lang: string;
  owner?: string;
  /** Private original pronunciation belongs to this exact card, never to text globally. */
  card?: { listId: string; term: string };
};

/*
 * The meaning is voiced like every other part: the server's voice
 * (/api/words/tts, docs/workers-ai.md "Prefetch and cost") with "Server voice"
 * on; with it off, the device's own voice where it has one for the language.
 */

/**
 * The meaning's first sense, without notes: "outside, exterior; other" →
 * "outside"; "I (first person singular …)" → "I".
 */
export function meaningText(back: string): string {
  const bare = back.replace(/\([^)]*\)|（[^）]*）|\[[^\]]*\]/g, " ");
  const first = bare.split(/\s*[;,/·、；，]\s*/).find((s) => s.trim()) ?? "";
  return first.replace(/\s+/g, " ").trim();
}

/**
 * The meaning's language, from its script. The UI locale settles what script
 * alone cannot (Han text is Japanese for a Japanese UI). Latin text is read
 * as English: the bundled lists' meanings are English whatever the UI is, and
 * a French voice reading English would teach nothing.
 */
export function meaningLang(text: string, uiLocale: string): string {
  const ui = uiLocale.toLowerCase().split(/[-_]/)[0];
  if (/[぀-ヿ]/.test(text)) return "ja";
  if (/[가-힯ᄀ-ᇿ]/.test(text)) return "ko";
  if (/[一-鿿㐀-䶿]/.test(text)) return ui === "ja" ? "ja" : "zh";
  if (/[Ѐ-ӿ]/.test(text)) return "ru";
  return "en";
}

const LATIN_LANGS = new Set([
  "en",
  "fr",
  "de",
  "es",
  "pt",
  "it",
  "id",
  "sw",
  "vi",
  "nl",
  "pl",
  "tr",
]);

function charLang(ch: string, lang: string, uiLocale: string): string | null {
  const baseLang = lang.toLowerCase().split(/[-_]/)[0];
  if (/\p{Script=Hiragana}|\p{Script=Katakana}/u.test(ch)) return "ja";
  if (/\p{Script=Hangul}/u.test(ch)) return "ko";
  if (/\p{Script=Cyrillic}/u.test(ch)) return "ru";
  if (/\p{Script=Arabic}/u.test(ch)) return "ar";
  if (/\p{Script=Hebrew}/u.test(ch)) return "he";
  if (/\p{Script=Han}/u.test(ch)) return baseLang === "ja" ? "ja" : meaningLang(ch, uiLocale);
  if (/\p{Script=Latin}/u.test(ch)) return LATIN_LANGS.has(baseLang) ? lang : "en";
  return null;
}

/**
 * Split an example sentence at every script/language switch, attaching
 * adjacent punctuation to its neighboring part, so mixed-language examples
 * (e.g. `"Use 中文 then continue in English."` or `"I like it. (我喜欢它。)"`)
 * have each segment voiced in its own language.
 */
export function exampleParts(ex: string, lang: string, uiLocale: string): SayPart[] {
  const tokens: { text: string; lang: string | null }[] = [];
  let prevLang: string | null = null;
  for (const ch of ex) {
    // Combining marks (e.g. Vietnamese / Arabic diacritics) belong to the preceding script.
    const l: string | null = /\p{M}/u.test(ch) ? prevLang : charLang(ch, lang, uiLocale);
    const prev = tokens[tokens.length - 1];
    if (prev && prev.lang === l) prev.text += ch;
    else tokens.push({ text: ch, lang: l });
    if (l !== null) prevLang = l;
  }

  // Merge punctuation/whitespace into adjacent script runs without inserting extra spaces.
  const runs: { text: string; lang: string }[] = [];
  let pendingLead = "";
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok.lang === null) {
      const prevRun = runs[runs.length - 1];
      const nextTok = tokens[i + 1];
      if (!prevRun) {
        pendingLead += tok.text;
        continue;
      }
      // Apostrophes (' / ’) stay attached inside words (don't, l'eau); only split at
      // whitespace or opening brackets/quotes.
      const splitIdx = tok.text.search(/\s|[(（[「『"“]/);
      if (splitIdx < 0) {
        prevRun.text += tok.text;
      } else {
        const toPrev = tok.text.slice(0, splitIdx);
        const rest = tok.text.slice(splitIdx);
        if (toPrev) prevRun.text += toPrev;
        if (nextTok && rest) pendingLead += rest;
        else if (rest.trim()) prevRun.text += rest;
      }
      continue;
    }

    // If a standalone parenthesized gloss like "(我们记录每个事件。)" starts with "("
    // and ends with ")", strip the outer parens so TTS reads the inner text cleanly.
    const nextTok = tokens[i + 1];
    let lead = pendingLead;
    if (
      /^\s*[(（]$/.test(lead) &&
      nextTok?.lang === null &&
      /^[。！？!?,，、\s]*[)）]\s*$/.test(nextTok.text)
    ) {
      lead = "";
      nextTok.text = nextTok.text.replace(/[)）](\s*)$/, "$1");
    }
    pendingLead = "";
    const prevRun = runs[runs.length - 1];
    if (prevRun && prevRun.lang === tok.lang) {
      prevRun.text += lead + tok.text;
    } else {
      runs.push({ text: (lead + tok.text).trim(), lang: tok.lang });
    }
  }

  const cleaned = runs
    .map((r) => ({ kind: "example" as const, text: r.text.trim(), lang: r.lang }))
    .filter((r) => r.text);
  return cleaned.length ? cleaned : [{ kind: "example", text: ex, lang }];
}

/**
 * The word, then the back in the row's order (BACK_ORDER: example → meaning);
 * empty parts and repeats left out. With `words.speak.skipForeignParens` on,
 * a bracketed translation in another script ("I like apples. (我喜欢苹果。)")
 * is not read (lib/words/foreign-parens.ts); the screen still shows it.
 */
export function sayParts(
  it: SpokenCard & { ex?: string; exTr?: string },
  lang: string,
  readingOnBack: boolean,
  uiLocale: string,
  skipForeignParens: boolean = publicCfg("words.speak.skipForeignParens"),
): SayPart[] {
  const speakable = (t: string) => (skipForeignParens ? dropForeignParens(t, lang).text : t).trim();
  const word = speakable(spokenText(it, lang, readingOnBack));
  const meaning = meaningText(it.back);
  const ex = speakable(it.ex?.trim() ?? "");
  const back: Record<BackPart, SayPart[]> = {
    meaning:
      meaning && meaning !== word
        ? [{ kind: "meaning", text: meaning, lang: meaningLang(meaning, uiLocale) }]
        : [],
    // Past the server's limit (400) a part is left to the browser's speech.
    example:
      ex && ex !== word
        ? it.exTr &&
          lang === "en" &&
          !/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(ex)
          ? [{ kind: "example", text: ex, lang }]
          : exampleParts(ex, lang, uiLocale)
        : [],
  };
  const parts: SayPart[] = [];
  if (word) parts.push({ kind: "word", text: word, lang });
  for (const k of BACK_ORDER) {
    parts.push(...back[k]);
  }
  return parts;
}

/**
 * Rows' parts in prefetch order: every word first, then the examples, then
 * the meanings — each in row order.
 */
export function prefetchOrder(rows: SayPart[][]): SayPart[] {
  const order: PartKind[] = ["word", "example", "meaning"];
  return order.flatMap((kind) => rows.flatMap((parts) => parts.filter((p) => p.kind === kind)));
}
