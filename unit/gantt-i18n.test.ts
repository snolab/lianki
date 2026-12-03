import { describe, expect, it } from "bun:test";
import learningPartner from "@/app/components/learning-partner.content";
import { keyContext } from "@/lib/i18n-context";
import { CHAT_STRINGS_EN } from "@lianki/debug-chat/wire";

const locales = [
  "en",
  "zh",
  "hi",
  "es",
  "fr",
  "ar",
  "bn",
  "pt",
  "ru",
  "ur",
  "id",
  "de",
  "ja",
  "sw",
  "mr",
  "ko",
];
const keys = [
  "etaGanttNow",
  "etaGanttStatusDoing",
  "etaGanttStatusReview",
  "etaGanttStatusWaiting",
  "etaGanttStatusWaitingOwner",
  "etaGanttStatusBlocked",
  "etaGanttStatusDone",
] as const;
const context = keyContext(learningPartner.description);

describe("Gantt time and phase labels", () => {
  it.each([...keys])(
    "%s is translated for every supported locale with contextual English fallback",
    (key) => {
      const leaf = learningPartner.content[key] as unknown as {
        translation: Record<string, string>;
      };
      expect(Object.keys(leaf.translation).sort()).toEqual([...locales].sort());
      for (const locale of locales)
        expect(leaf.translation[locale]?.trim().length, `${key}/${locale}`).toBeGreaterThan(0);
      expect(leaf.translation.en).toBe(CHAT_STRINGS_EN[key]);
      expect(leaf.translation.zh).not.toBe(leaf.translation.en);
      expect(leaf.translation.ja).not.toBe(leaf.translation.en);
      expect(context[key]).toContain("timeline");
      expect(context[key].split(/\s+/).length).toBeGreaterThan(5);
    },
  );
});
