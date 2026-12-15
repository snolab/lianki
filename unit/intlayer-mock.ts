import { mock } from "bun:test";
import apiTokens from "@/app/components/api-tokens.content";
import agentGuide from "@/lib/agent-guide.content";
import connectedApps from "@/app/components/connected-apps.content";
import sealSwitch from "@/app/components/seal-switch.content";
import preferredLangs from "@/app/components/preferred-langs.content";
import originalAudio from "@/app/(app)/words/original-audio-controls.content";
import flagToast from "@/app/(app)/dev/flags/flag-toast.content";

/**
 * `useIntlayer` for markup rendered in the unit suites, where no intlayer
 * build exists: the given dictionaries in one locale, each leaf as
 * `{ value }` (what the components read). Import before the component.
 */
type Leaf = { nodeType: string; translation: Record<string, string> };
const DICTS: Record<string, { content: Record<string, Leaf> }> = {
  "api-tokens": apiTokens as never,
  "agent-guide": agentGuide as never,
  "connected-apps": connectedApps as never,
  "seal-switch": sealSwitch as never,
  "preferred-langs": preferredLangs as never,
  "words-original-audio-controls": originalAudio as never,
  "dev-flag-toast": flagToast as never,
};

export function mockIntlayer(locale = "zh") {
  void mock.module("next-intlayer", () => ({
    useIntlayer: (key: string) => {
      const d = DICTS[key];
      if (!d) throw new Error(`intlayer-mock: no dictionary ${key}`);
      return Object.fromEntries(
        Object.entries(d.content).map(([k, v]) => [k, { value: v.translation[locale] }]),
      );
    },
    useLocale: () => ({ locale }),
  }));
}
