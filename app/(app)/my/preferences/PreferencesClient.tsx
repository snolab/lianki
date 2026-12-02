"use client";

import { asReviewOrder, DEFAULT_REVIEW_ORDER, type ReviewOrder } from "@lianki/core";

import { useEffect, useMemo, useState } from "react";
import { useIntlayer } from "next-intlayer";
import TokenManager from "./TokenManager";
import { MiniAppsSettings } from "@/app/components/MiniAppsSettings";
import { PreferencesToc } from "./PreferencesToc";
import { createPreferenceSections, type PreferenceGroupLabels } from "./preferences-toc-groups";
import { PaperSkinPicker } from "@/app/components/PaperSkinPicker";
import { TextSizeControls } from "@/app/components/TextSizeControls";
import { ByokSettings } from "@/app/components/ByokSettings";
import { Icon } from "@/app/components/icons";
import { TEXT_AREAS, textSizeStore } from "@/lib/text-size";
import { useTextSizes } from "@/lib/use-text-size";
import { TitleRulesSettings } from "@/app/components/TitleRulesSettings";
import { ExternalLinkSettings } from "@/app/components/ExternalLinkSettings";
import { AutoUpdateSettings } from "@/app/components/AutoUpdateSettings";
import { DontAskReview } from "@/app/components/DontAskReview";
import { DONT_ASK_EVENT } from "@/lib/dont-ask";
import { AppBadgeSettings } from "@/app/components/AppBadgeSettings";
import { MailSettings } from "@/app/components/MailSettings";
import { LanguageSettings } from "@/app/components/LanguageSettings";
import { SealSwitch } from "@/app/components/SealSwitch";
import { PreferredLangsSettings } from "@/app/components/PreferredLangsSettings";
import { PREF_APPLIED_EVENT } from "@lianki/ui-state/account";
import { readOfferOn, writeOfferOn } from "@/lib/read/polish-offer";
import { readNotesOn, writeNotesOn } from "@/lib/read/translator-notes";
import {
  REVIEW_FILTERS_EVENT,
  REVIEW_FILTERS_KEY,
  deviceFilters,
  isMobileAgent,
  type FilterPattern,
} from "@/lib/review-filters";

type FilterType = FilterPattern["type"];

/** A section heading with its reset button (only when there is something to reset). */
/** The reader's offer to tidy a raw transcript: on until he says otherwise. */
function ReaderSettings() {
  const t = useIntlayer("read-polish");
  const [on, setOn] = useState(true);
  const [notes, setNotes] = useState(true);
  useEffect(() => {
    const read = () => {
      setOn(readOfferOn());
      setNotes(readNotesOn());
    };
    read();
    window.addEventListener(PREF_APPLIED_EVENT, read);
    window.addEventListener(DONT_ASK_EVENT, read);
    window.addEventListener("storage", read);
    return () => {
      window.removeEventListener(PREF_APPLIED_EVENT, read);
      window.removeEventListener(DONT_ASK_EVENT, read);
      window.removeEventListener("storage", read);
    };
  }, []);
  return (
    <section id="reader" className="mb-10 max-w-md scroll-mt-6" data-section="reader">
      <h2 className="text-2xl font-semibold mb-4 text-gray-900 dark:text-white">{t.prefHeading}</h2>
      <div className="flex items-center gap-3">
        <span id="pref-polish-offer-label" className="flex-1">
          {t.prefOffer}
        </span>
        <SealSwitch
          checked={on}
          data-testid="pref-polish-offer"
          aria-labelledby="pref-polish-offer-label"
          onClick={() => {
            setOn(!on);
            writeOfferOn(!on);
          }}
        />
      </div>
      <p className="text-xs text-gray-500 mt-1">{t.prefHelp}</p>
      <div className="flex items-center gap-3 mt-4">
        <span id="pref-translator-notes-label" className="flex-1">
          {t.prefNotes}
        </span>
        <SealSwitch
          checked={notes}
          data-testid="pref-translator-notes"
          aria-labelledby="pref-translator-notes-label"
          onClick={() => {
            setNotes(!notes);
            writeNotesOn(!notes);
          }}
        />
      </div>
      <p className="text-xs text-gray-500 mt-1">{t.prefNotesHelp}</p>
    </section>
  );
}

function SectionHeading({
  children,
  label,
  canReset,
  onReset,
}: {
  children: React.ReactNode;
  label: string;
  canReset: boolean;
  onReset: () => void;
}) {
  return (
    <div className="mb-4 flex items-center gap-2">
      <h2 className="text-2xl font-semibold text-gray-900 dark:text-white">{children}</h2>
      <button
        type="button"
        onClick={onReset}
        disabled={!canReset}
        aria-label={label}
        title={label}
        data-section-reset
        className="grid h-9 w-9 shrink-0 place-items-center rounded-full opacity-70 hover:bg-[oklch(0.5_0_0/0.12)] hover:opacity-100 disabled:opacity-25 disabled:hover:bg-transparent"
      >
        <Icon name="reset" className="h-5 w-5" />
      </button>
    </div>
  );
}

/** What Save would send, to compare with what the server has. */
const snapshot = (patterns: FilterPattern[], reviewOrder: ReviewOrder, watchTracking: boolean) =>
  JSON.stringify({ patterns, reviewOrder, watchTracking });

export default function PreferencesClient({
  showKeySync = false,
  appBadge = false,
  hasVibe = false,
  miniApps = false,
  agentIdentities = false,
  children,
}: {
  showKeySync?: boolean;
  /** `pwa.app-badge` is on: the Notifications section (docs/app-badge.md). */
  appBadge?: boolean;
  hasVibe?: boolean;
  /** `mini-apps` is on and the account has an app: the Mini apps section (docs/mini-apps.md). */
  miniApps?: boolean;
  /** `chat.agent-identities` is on: "Add My Agent" primary entry in API tokens. */
  agentIdentities?: boolean;
  children?: React.ReactNode;
}) {
  const {
    loading: loadingText,
    heading,
    toc: tocHeading,
    groups: tocGroupLabels,
    mobileFilters,
    save,
    errors,
    success,
    examples,
    reviewOrder: reviewOrderUi,
    resetSection,
    licardsGroup,
    paperHeading,
    watchTime,
  } = useIntlayer("preferences-page");
  const textSize = useIntlayer("text-size");
  const lang = useIntlayer("language-settings");
  const prefLangs = useIntlayer("preferred-langs");
  const byok = useIntlayer("byok-settings");
  const titleRules = useIntlayer("title-rules");
  const mail = useIntlayer("mail-settings");
  const autoUpdate = useIntlayer("auto-update-pref");
  const extLink = useIntlayer("external-link");
  const readPolish = useIntlayer("read-polish");
  const dontAsk = useIntlayer("dont-ask");
  const tokens = useIntlayer("api-tokens");
  const badge = useIntlayer("app-badge");
  const vibe = useIntlayer("vibe-page");
  const miniApp = useIntlayer("mini-app");
  const textSizes = useTextSizes();

  const tocGroupNames: PreferenceGroupLabels = {
    appearance: tocGroupLabels.appearance.value,
    learning: tocGroupLabels.learning.value,
    tools: tocGroupLabels.tools.value,
    notifications: tocGroupLabels.notifications.value,
    access: tocGroupLabels.access.value,
    activity: tocGroupLabels.activity.value,
  };

  const tocSections = useMemo(
    () =>
      createPreferenceSections({
        language: lang.heading.value,
        "preferred-langs": prefLangs.heading.value,
        paper: paperHeading.value,
        "text-size": textSize.heading.value,
        notifications: appBadge ? badge.heading.value : undefined,
        byok: byok.heading.value,
        "title-rules": titleRules.heading.value,
        mail: mail.heading.value,
        "auto-update": autoUpdate.heading.value,
        "external-links": extLink.heading.value,
        reader: readPolish.prefHeading.value,
        "dont-ask": dontAsk.heading.value,
        "review-order": reviewOrderUi.heading.value,
        tokens: tokens.heading.value,
        "licards-group": licardsGroup.heading.value,
        "watch-time": watchTime.heading.value,
        "mobile-filters": mobileFilters.heading.value,
        "mini-apps": miniApps ? miniApp.prefsHeading.value : undefined,
        vibe: hasVibe ? vibe.settingsHeading.value : undefined,
      }),
    [
      appBadge,
      hasVibe,
      miniApps,
      miniApp.prefsHeading.value,
      lang.heading.value,
      prefLangs.heading.value,
      paperHeading.value,
      textSize.heading.value,
      badge.heading.value,
      byok.heading.value,
      titleRules.heading.value,
      mail.heading.value,
      autoUpdate.heading.value,
      extLink.heading.value,
      readPolish.prefHeading.value,
      dontAsk.heading.value,
      reviewOrderUi.heading.value,
      tokens.heading.value,
      licardsGroup.heading.value,
      watchTime.heading.value,
      mobileFilters.heading.value,
      vibe.settingsHeading.value,
    ],
  );

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [patterns, setPatterns] = useState<FilterPattern[]>([]);
  const [newPattern, setNewPattern] = useState("");
  const [newType, setNewType] = useState<FilterType>("domain");
  const [isRegex, setIsRegex] = useState(false);
  const [reviewOrder, setReviewOrder] = useState<ReviewOrder>(DEFAULT_REVIEW_ORDER);
  const [watchTracking, setWatchTracking] = useState(true);
  const [saved, setSaved] = useState("");
  const current = snapshot(patterns, reviewOrder, watchTracking);
  const dirty = !loading && current !== saved;

  useEffect(() => {
    fetchPreferences();
  }, []);

  async function fetchPreferences() {
    try {
      const res = await fetch("/api/preferences");
      if (!res.ok) throw new Error(errors.failedToFetch.value);
      const data = await res.json();
      const loaded = deviceFilters(
        localStorage.getItem(REVIEW_FILTERS_KEY),
        isMobileAgent(navigator.userAgent),
        data.mobileExcludePatterns,
      );
      const order = asReviewOrder(data.reviewOrder);
      // Only an explicit false is off, so a server that predates the setting
      // keeps recording rather than appearing to have it disabled.
      const watch = data.watchTracking !== false;
      setPatterns(loaded);
      setReviewOrder(order);
      setWatchTracking(watch);
      setSaved(snapshot(loaded, order, watch));
    } catch (error) {
      console.error("Error fetching preferences:", error);
      alert(errors.failedToLoad.value);
    } finally {
      setLoading(false);
    }
  }

  async function savePreferences() {
    setSaving(true);
    try {
      const res = await fetch("/api/preferences", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reviewOrder,
          watchTracking,
        }),
      });
      if (!res.ok) throw new Error(errors.failedToSave.value);
      localStorage.setItem(REVIEW_FILTERS_KEY, JSON.stringify(patterns));
      window.dispatchEvent(new Event(REVIEW_FILTERS_EVENT));
      setSaved(current);
      alert(success.saved.value);
    } catch (error) {
      console.error("Error saving preferences:", error);
      alert(errors.failedToSave.value);
    } finally {
      setSaving(false);
    }
  }

  function addPattern() {
    if (!newPattern.trim()) return;

    // Validate regex if enabled
    if (isRegex) {
      try {
        new RegExp(newPattern);
      } catch (e) {
        alert(errors.invalidRegex.value);
        return;
      }
    }

    const pattern: FilterPattern = {
      id: crypto.randomUUID(),
      type: newType,
      pattern: newPattern.trim(),
      isRegex,
      enabled: true,
      createdAt: new Date().toISOString(),
    };

    setPatterns([...patterns, pattern]);
    setNewPattern("");
    setIsRegex(false);
  }

  function removePattern(id: string) {
    setPatterns(patterns.filter((p) => p.id !== id));
  }

  function togglePattern(id: string) {
    setPatterns(patterns.map((p) => (p.id === id ? { ...p, enabled: !p.enabled } : p)));
  }

  function getPatternExamples(type: FilterType, isRegex: boolean): string {
    if (isRegex) {
      return {
        domain: examples.domainRegex.value,
        title: examples.titleRegex.value,
        url: examples.urlRegex.value,
      }[type];
    }
    return {
      domain: examples.domainPlain.value,
      title: examples.titlePlain.value,
      url: examples.urlPlain.value,
    }[type];
  }

  if (loading) {
    return <div className="p-8">{loadingText}</div>;
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 [&_[data-section]]:scroll-mt-32 @min-[64rem]/preferences:[&_[data-section]]:scroll-mt-6 @min-[64rem]/preferences:grid @min-[64rem]/preferences:grid-cols-[14rem_minmax(0,1fr)] @min-[64rem]/preferences:gap-10">
      {/* Stick the grid item itself: the nav's short wrapper cannot keep a child sticky. */}
      <aside
        className="sticky top-[env(safe-area-inset-top)] z-20 min-w-0 self-start @min-[64rem]/preferences:top-[max(2rem,env(safe-area-inset-top))]"
        data-preferences-toc-dock
      >
        <PreferencesToc
          label={tocHeading.value}
          sections={tocSections}
          groupLabels={tocGroupNames}
        />
      </aside>

      {/* Main Settings Content */}
      <div className="min-w-0">
        <h1 className="text-3xl font-bold mb-8">{heading}</h1>

        {/* Language — follows the account (lib/account-locale.ts) */}
        <LanguageSettings />

        {/* Preferred languages — the order of many-language pages (lib/lang-order.ts) */}
        <PreferredLangsSettings />

        {/* Paper skin — this device only, kept in localStorage */}
        <section id="paper" className="mb-10 scroll-mt-6" data-section="paper">
          <h2 className="text-2xl font-semibold mb-4 text-gray-900 dark:text-white">
            {paperHeading}
          </h2>
          <PaperSkinPicker />
        </section>

        {/* Text size — follows the account (lib/text-size.ts) */}
        <section id="text-size" className="mb-10 max-w-md scroll-mt-6" data-section="text-size">
          <SectionHeading
            label={resetSection.value}
            canReset={TEXT_AREAS.some((a) => textSizes[a] !== 1)}
            onReset={() => textSizeStore.setState({ ui: 1, chat: 1, cards: 1, read: 1 })}
          >
            {textSize.heading}
          </SectionHeading>
          <TextSizeControls />
        </section>

        {/* Notifications: the app-icon badge — follows the account (docs/app-badge.md) */}
        {appBadge && <AppBadgeSettings />}

        {/* Your own AI — the key on this device only (docs/byok.md) */}
        <ByokSettings showKeySync={showKeySync} />

        {/* Page titles — follows the account (docs/title-clean.md) */}
        <TitleRulesSettings />

        {/* Email: which mails the account gets — follows the account (lib/mail-templates/kinds.ts) */}
        <MailSettings />

        {/* Updates: a new version applies itself on a clean page — follows the account (lib/auto-update.ts) */}
        <AutoUpdateSettings />

        {/* Links to other sites — follows the account (lib/external-link.ts) */}
        <ExternalLinkSettings />

        {/* Reader — follows the account (lib/read/polish-offer.ts) */}
        <ReaderSettings />

        {/* "Don't ask again" choices, for review — follows the account (lib/dont-ask.ts) */}
        <DontAskReview />

        {/* Next-card order */}
        <section id="review-order" className="mb-10 scroll-mt-6" data-section="review-order">
          <SectionHeading
            label={resetSection.value}
            canReset={reviewOrder !== DEFAULT_REVIEW_ORDER}
            onReset={() => setReviewOrder(DEFAULT_REVIEW_ORDER)}
          >
            {reviewOrderUi.heading}
          </SectionHeading>
          <p className="text-gray-400 mb-4">{reviewOrderUi.description}</p>
          <div className="space-y-2">
            {(["newest", "oldest"] as const).map((opt) => (
              <label
                key={opt}
                className="flex items-start gap-3 p-3 rounded-lg bg-white/5 cursor-pointer hover:bg-white/10"
              >
                <input
                  type="radio"
                  name="reviewOrder"
                  className="mt-1"
                  checked={reviewOrder === opt}
                  onChange={() => setReviewOrder(opt)}
                />
                <span>
                  <span className="block font-medium">
                    {reviewOrderUi[opt].label}
                    {opt === DEFAULT_REVIEW_ORDER && <> {reviewOrderUi.defaultMark}</>}
                  </span>
                  <span className="block text-sm text-gray-400">{reviewOrderUi[opt].hint}</span>
                </span>
              </label>
            ))}
          </div>
        </section>

        {/* API Tokens */}
        <TokenManager agentIdentities={agentIdentities} />

        {/* Mini apps: what each may use, and removing an answer (docs/mini-apps.md) */}
        {miniApps && <MiniAppsSettings />}

        {/* Used only by the userscript or extension on other sites: watch time, review filters */}
        <div
          id="licards-group"
          className="mt-14 mb-6 border-t border-gray-700/40 pt-8 scroll-mt-6"
          data-section="licards-group"
        >
          <h2 className="text-2xl font-semibold mb-2 text-gray-900 dark:text-white">
            {licardsGroup.heading}
          </h2>
          <p className="text-gray-400">{licardsGroup.note}</p>
        </div>

        {/* Watch tracking */}
        <section id="watch-time" className="mb-10 scroll-mt-6" data-section="watch-time">
          <SectionHeading
            label={resetSection.value}
            canReset={!watchTracking}
            onReset={() => setWatchTracking(true)}
          >
            {watchTime.heading}
          </SectionHeading>
          <p className="text-gray-400 mb-4">{watchTime.description}</p>
          <div className="flex items-center gap-3 p-3 rounded-lg bg-white/5">
            <span className="flex-1">
              <span id="watchTracking-label" className="block font-medium">
                {watchTime.toggle}
              </span>
              <span id="watchTracking-hint" className="block text-sm text-gray-400">
                {watchTime.toggleHint}
              </span>
            </span>
            <SealSwitch
              id="watchTracking"
              checked={watchTracking}
              aria-labelledby="watchTracking-label"
              aria-describedby="watchTracking-hint"
              onClick={() => setWatchTracking(!watchTracking)}
            />
          </div>
        </section>

        {/* Mobile Exclude Patterns */}
        <section id="mobile-filters" className="mb-10 scroll-mt-6" data-section="mobile-filters">
          <SectionHeading
            label={resetSection.value}
            canReset={patterns.length > 0}
            onReset={() => setPatterns([])}
          >
            {mobileFilters.heading}
          </SectionHeading>
          <p className="text-gray-400 mb-4">{mobileFilters.description}</p>

          {/* Current Patterns */}
          <div className="bg-gray-900/50 border border-gray-800 rounded-lg p-6 mb-4">
            <h3 className="text-lg font-medium mb-3 text-gray-200">
              {mobileFilters.activeFilters}
            </h3>
            {patterns.length === 0 ? (
              <p className="text-gray-500">{mobileFilters.noFilters}</p>
            ) : (
              <ul className="space-y-2">
                {patterns.map((pattern) => (
                  <li
                    key={pattern.id}
                    className={`flex items-center justify-between gap-4 bg-gray-800/50 border rounded px-4 py-3 ${
                      pattern.enabled ? "border-gray-700" : "border-gray-800 opacity-50"
                    }`}
                  >
                    <div className="flex items-center gap-3 flex-1">
                      <SealSwitch
                        size="sm"
                        checked={pattern.enabled}
                        aria-labelledby={`pattern-${pattern.id}`}
                        onClick={() => togglePattern(pattern.id)}
                      />
                      <div className="flex-1">
                        <div
                          id={`pattern-${pattern.id}`}
                          className="font-mono text-sm text-gray-200"
                        >
                          {pattern.pattern}
                        </div>
                        <div className="text-xs text-gray-500 mt-1">
                          <span
                            className={`inline-block px-2 py-0.5 rounded ${
                              pattern.type === "domain"
                                ? "bg-blue-900/30 text-blue-400"
                                : pattern.type === "title"
                                  ? "bg-gold-300/40 text-gold-800 dark:bg-gold-300/20 dark:text-gold-300"
                                  : "bg-gray-500/20 text-gray-700 dark:text-gray-300"
                            }`}
                          >
                            {mobileFilters[pattern.type]}
                          </span>
                          {pattern.isRegex && (
                            <span className="ml-2 inline-block px-2 py-0.5 rounded bg-orange-900/30 text-orange-400">
                              {mobileFilters.regexBadge}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <button
                      onClick={() => removePattern(pattern.id)}
                      className="text-red-400 hover:text-red-300 transition-colors text-sm shrink-0"
                    >
                      {mobileFilters.remove}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Add New Pattern */}
          <div className="bg-gray-900 border border-gray-700 rounded-lg p-6">
            <h3 className="text-lg font-medium mb-4 text-gray-200">{mobileFilters.addPattern}</h3>

            {/* Filter Type */}
            <div className="mb-4">
              <label className="block text-sm font-medium mb-2 text-gray-300">
                {mobileFilters.filterType}
              </label>
              <div className="flex gap-3">
                {(["domain", "title", "url"] as FilterType[]).map((type) => (
                  <button
                    key={type}
                    onClick={() => setNewType(type)}
                    className={`px-4 py-2 rounded transition-colors ${
                      newType === type
                        ? "bg-blue-600 text-white"
                        : "bg-gray-800 text-gray-300 hover:bg-gray-700"
                    }`}
                  >
                    {mobileFilters[type]}
                  </button>
                ))}
              </div>
            </div>

            {/* Pattern Input */}
            <div className="mb-4">
              <label className="block text-sm font-medium mb-2 text-gray-300">
                {mobileFilters.patternLabel}
              </label>
              <input
                type="text"
                value={newPattern}
                onChange={(e) => setNewPattern(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addPattern();
                  }
                }}
                placeholder={mobileFilters.patternPlaceholder.value.replace("{type}", newType)}
                className="w-full bg-gray-800 border border-gray-700 rounded px-4 py-2 text-gray-200 placeholder-gray-500 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none"
              />
              <p className="text-xs text-gray-500 mt-2">{getPatternExamples(newType, isRegex)}</p>
            </div>

            {/* Regex Checkbox */}
            <div className="mb-4">
              <div className="flex items-center gap-2 text-sm text-gray-300">
                <span id="pattern-regex-label">{mobileFilters.useRegex}</span>
                <SealSwitch
                  size="sm"
                  role="checkbox"
                  checked={isRegex}
                  aria-labelledby="pattern-regex-label"
                  onClick={() => setIsRegex(!isRegex)}
                />
              </div>
              <p className="text-xs text-gray-500 mt-1">{mobileFilters.regexHelp}</p>
            </div>

            {/* Add Button */}
            <button
              onClick={addPattern}
              disabled={!newPattern.trim()}
              className="bg-blue-600 hover:bg-blue-700 disabled:bg-gray-700 disabled:text-gray-500 px-6 py-2 rounded transition-colors"
            >
              {mobileFilters.addFilter}
            </button>
          </div>

          {/* Help Text */}
          <div className="mt-4 p-4 bg-blue-900/20 border border-blue-800/30 rounded-lg">
            <h4 className="text-sm font-semibold mb-2 text-blue-300">{mobileFilters.howItWorks}</h4>
            <ul className="text-xs text-gray-400 space-y-1">
              <li>{mobileFilters.helpDomain}</li>
              <li>{mobileFilters.helpTitle}</li>
              <li>{mobileFilters.helpUrl}</li>
              <li>{mobileFilters.helpRegex}</li>
              <li>• {mobileFilters.helpDisabled}</li>
            </ul>
          </div>
        </section>

        {/* Vibe Retention or other children */}
        {children}

        {/* Save: floats above the bottom island, lit while there is something to save */}
        <div
          className="sticky z-30 flex justify-end pt-4"
          style={{
            bottom:
              "calc(max(env(safe-area-inset-bottom), var(--lk-bottom-reserve, 0px)) + 0.5rem)",
          }}
        >
          <button
            onClick={savePreferences}
            disabled={saving || !dirty}
            data-dirty-save={dirty || undefined}
            className={`rounded-full px-8 py-3 text-lg font-semibold transition-colors ${
              dirty
                ? "bg-[oklch(0.55_0.15_150)] text-[oklch(0.99_0_0)] shadow-lg ring-2 ring-[oklch(0.75_0.15_150)] hover:bg-[oklch(0.5_0.15_150)]"
                : "lk-glass opacity-70"
            }`}
          >
            {saving ? save.saving : save.saveButton}
          </button>
        </div>
      </div>
    </div>
  );
}
