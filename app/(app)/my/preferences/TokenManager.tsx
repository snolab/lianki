"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useIntlayer, useLocale } from "next-intlayer";
import { longDate, longDateTime } from "@/lib/dates";
import {
  DEFAULT_TOKEN_SCOPES,
  EVAL_MAX_DAYS,
  MAX_EXPIRY_DAYS,
  MAX_NAME,
  MINT_CHILD,
  expiryCapped,
  parseExpiry,
  type ScopeId,
} from "@/lib/api-tokens";
import {
  ExpiryPicker,
  PermissionPicker,
  expiryBody,
  textOf,
  type Expiry,
} from "@/app/components/TokenPickers";
import { TokenRename } from "./TokenRename";
import { RevokeConfirm } from "./RevokeConfirm";
import ConnectedApps from "./ConnectedApps";
import { AgentGuide, CopyGuideButton, useAgentGuide, useAgentGuidePointer } from "./AgentGuide";
import { agentGuideUrl, agentGuideWithToken } from "@/lib/agent-guide";
import { McpConnectionCopy } from "./McpConnectionCopy";
import { AI_APPS_GUIDE_PATH } from "@/lib/ai-apps-guide";
import { INVITE_PREFILL, invitePrefill } from "@lianki/debug-chat/presence";

/**
 * Settings → API tokens (lib/api-tokens.ts, /api/token): like GitHub's
 * fine-grained personal access tokens. Each has a name (shown on every chat
 * line it posts), the permissions picked here, a required expiry, and when it
 * was last used; Revoke asks first (RevokeConfirm), then deletes it at once.
 * The account every token acts as is named at the top. The secret is shown
 * once, right after it is made, and never again. Every token also offers the
 * instructions for the user's own AI assistant (AgentGuide, lib/agent-guide.ts),
 * which contain no secret unless the user explicitly copies the combined
 * instructions-and-token message from the one-time box. Shown to every signed-in user.
 */
type Token = {
  id: string;
  name: string;
  email: string;
  scopes: ScopeId[];
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  expired: boolean;
  /** A subagent's token (lib/api-token-child.ts): the token that made it. */
  parentId?: string;
};
/**
 * `scopes`: what this account may pick (`eval` only for a site owner, lib/api-token-api.ts).
 * `childTokens`: the flag tokens.child is on and this is a site owner: each token's
 * row offers the "Subagent tokens" switch (the `token:mint-child` permission).
 */
type Listing = {
  account: string;
  tokens: Token[];
  scopes?: { id: ScopeId }[];
  childTokens?: boolean;
};

const PLATFORMS = [
  { name: "ChatGPT", glyph: "💬" },
  { name: "Claude", glyph: "✦" },
  { name: "Gemini", glyph: "◆" },
  { name: "Cursor", glyph: "⌘" },
] as const;

export default function TokenManager({
  hideHeading = false,
  agentIdentities = false,
}: { hideHeading?: boolean; agentIdentities?: boolean } = {}) {
  const c = useIntlayer("api-tokens") as unknown as Record<string, unknown>;
  const s = (k: string) => textOf(c[k]);
  const { locale } = useLocale();
  const [list, setList] = useState<Listing | null>(null);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<ScopeId[]>([...DEFAULT_TOKEN_SCOPES]);
  const [expiry, setExpiry] = useState<Expiry>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<{
    token: string;
    name: string;
    untitled?: boolean;
    scopes: ScopeId[];
    expiresAt: string | null;
  } | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const shareButton = useRef<HTMLButtonElement>(null);
  const formId = useId();
  useEffect(() => {
    if (secret) shareButton.current?.focus();
  }, [secret]);
  const guide = useAgentGuide();
  const pointer = useAgentGuidePointer();
  const [copied, setCopied] = useState(false);
  const [shared, setShared] = useState(false);
  /** The row asking "Revoke …?", the one being revoked, and the one Cancel returned focus to. */
  const [asking, setAsking] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [refocus, setRefocus] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch("/api/token", { cache: "no-store" });
    if (r.ok) setList((await r.json()) as Listing);
  }, []);
  useEffect(() => {
    load().catch(() => {});
  }, [load]);
  // The chat's Invite (PresenceStack.tsx): the form filled in for a chat-only
  // agent. Nothing is made until the user taps Create.
  useEffect(() => {
    const p = invitePrefill(location.search);
    if (!p) return;
    setName(p.name);
    setScopes([...p.scopes]);
    setExpiry({ days: p.days });
  }, []);

  const maxDays = scopes.some(expiryCapped) ? EVAL_MAX_DAYS : MAX_EXPIRY_DAYS;
  const expiryError =
    maxDays === EVAL_MAX_DAYS
      ? s("limitedExpiry").replace("{days}", String(EVAL_MAX_DAYS))
      : s("errExpiry");

  function changeScopes(next: ScopeId[]) {
    if (
      maxDays !== EVAL_MAX_DAYS &&
      next.some(expiryCapped) &&
      expiry &&
      !parseExpiry(expiry, Date.now(), EVAL_MAX_DAYS)
    )
      setExpiry(null);
    setScopes(next);
    setError(null);
  }

  function invalid(message: string, selector: string) {
    setError(message);
    form.current?.querySelector<HTMLElement>(selector)?.focus();
  }

  async function create() {
    if (busy) return;
    const exp = expiryBody(expiry);
    if (!name.trim() || [...name.trim()].length > MAX_NAME)
      return invalid(s("errName"), "[data-testid=token-name]");
    if (scopes.length === 0)
      return invalid(s("errScopes"), "[data-token-picker=permissions] input");
    if (!parseExpiry(exp, Date.now(), maxDays))
      return invalid(
        expiryError,
        "[data-token-picker=expiry] input, [data-token-picker=expiry] button",
      );
    setError(null);
    setBusy(true);
    try {
      const r = await fetch("/api/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name.trim(), scopes, expiry: exp }),
      });
      const j = (await r.json().catch(() => ({}))) as {
        token?: string;
        name?: string;
        scopes?: ScopeId[];
        expiresAt?: string;
        error?: string;
        code?: string;
      };
      if (!r.ok || !j.token) {
        if (j.code === "expiry-too-long")
          setError(s("limitedExpiry").replace("{days}", String(EVAL_MAX_DAYS)));
        else setError(j.error?.startsWith("expiry") ? expiryError : s("errFailed"));
        return;
      }
      setSecret({
        token: j.token,
        name: j.name ?? name.trim(),
        scopes: j.scopes ?? scopes,
        expiresAt: j.expiresAt ?? null,
      });
      setCopied(false);
      setShared(false);
      setName("");
      setScopes([...DEFAULT_TOKEN_SCOPES]);
      setExpiry(null);
      await load();
    } catch {
      setError(s("errFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function createAgent() {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const r = await fetch("/api/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ untitled: true, scopes: ["identity:self"], expiry: { days: 90 } }),
      });
      const j = (await r.json().catch(() => ({}))) as {
        token?: string;
        name?: string;
        scopes?: ScopeId[];
        expiresAt?: string;
      };
      if (!r.ok || !j.token) {
        setError(s("errFailed"));
        return;
      }
      setSecret({
        token: j.token,
        name: j.name || s("untitledName"),
        untitled: true,
        scopes: j.scopes ?? ["identity:self"],
        expiresAt: j.expiresAt ?? null,
      });
      setCopied(false);
      setShared(false);
      await load();
    } catch {
      setError(s("errFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setError(null);
    setRevoking(id);
    const r = await fetch("/api/token", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id }),
    }).catch(() => null);
    setRevoking(null);
    if (!r?.ok) return setError(s("errFailed"));
    setAsking(null);
    // Its subagents' tokens went with it (lib/api-tokens.ts revokeToken).
    setList((l) =>
      l ? { ...l, tokens: l.tokens.filter((x) => x.id !== id && x.parentId !== id) } : l,
    );
  }

  /** The "Subagent tokens" switch on a token's row: grant or take back `token:mint-child`. */
  const [switching, setSwitching] = useState<string | null>(null);
  async function setMintChild(id: string, on: boolean) {
    if (switching) return;
    setError(null);
    setSwitching(id);
    const r = await fetch("/api/token/scopes", {
      method: on ? "POST" : "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, scope: MINT_CHILD }),
    }).catch(() => null);
    setSwitching(null);
    if (!r?.ok) return setError(s("errFailed"));
    await load();
  }

  const guideLabels = {
    summary: s("guideSummary"),
    copy: s("guideCopy"),
    copied: s("guideCopied"),
    noToken: s("guideNoToken"),
  };

  const revokeLabels = {
    revoke: s("revoke"),
    question: s("revokeConfirm"),
    cancel: s("revokeCancel"),
  };

  function copy() {
    if (!secret) return;
    navigator.clipboard.writeText(secret.token).then(() => setCopied(true));
  }

  async function copyWithGuide() {
    if (!secret) return;
    setError(null);
    try {
      await navigator.clipboard.writeText(
        agentGuideWithToken({
          scopes: secret.scopes,
          lang: String(locale),
          token: secret.token,
          template: secret.untitled ? s("agentPromptTemplate") : s("shareMessage"),
        }),
      );
      setShared(true);
    } catch {
      setError(s("errCopy"));
    }
  }

  const scopeName: Record<ScopeId, string> = {
    "apps:publish": s("scopeAppsPublish"),
    study: s("scopeStudy"),
    "chat:read": s("scopeChatRead"),
    "chat:write": s("scopeChatWrite"),
    "chat:ask": s("scopeChatAsk"),
    "chat:play": s("scopeChatPlay"),
    "mic:polish": s("scopeMicPolish"),
    "identity:self": s("scopeIdentitySelf"),
    eval: s("scopeEval"),
    progress: s("scopeProgress"),
    "recordings:read": s("scopeRecordingsRead"),
    "token:mint-child": s("scopeMintChild"),
  };
  const all = list?.tokens ?? [];
  const ids = new Set(all.map((t) => t.id));
  // Subagents' tokens are listed under their parent; one whose parent is not listed stands alone.
  const top = all.filter((t) => !t.parentId || !ids.has(t.parentId));
  const childrenOf = (id: string) => all.filter((t) => t.parentId === id);
  const nameOf = (id: string | undefined) => all.find((t) => t.id === id)?.name ?? "";

  const connectorUrl =
    secret && agentIdentities && secret.untitled ? `https://lianki.com/mcp/${secret.token}` : null;

  const setupUrl =
    secret && agentIdentities && secret.untitled
      ? agentGuideUrl(secret.scopes, String(locale))
      : null;

  const setupPrompt =
    secret && agentIdentities && secret.untitled
      ? s("agentPromptTemplate").replaceAll("{url}", agentGuideUrl(secret.scopes, String(locale)))
      : null;

  const manualForm = (
    <form
      ref={form}
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
      aria-describedby={error ? `${formId}-error` : undefined}
      className="space-y-4 rounded-lg border border-gray-200 dark:border-gray-700 p-4"
    >
      <div className="space-y-1.5">
        <span className="block text-sm font-medium">{s("platformsLabel")}</span>
        <div className="flex flex-wrap gap-2">
          {PLATFORMS.map((p) => {
            const active = name.trim().toLowerCase() === p.name.toLowerCase();
            return (
              <button
                key={p.name}
                type="button"
                disabled={busy}
                aria-pressed={name.trim().toLowerCase() === p.name.toLowerCase()}
                data-testid={`token-platform-${p.name.toLowerCase()}`}
                onClick={() => {
                  setName(p.name);
                  setError(null);
                }}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-50 ${
                  active
                    ? "border-blue-600 bg-blue-600 text-white"
                    : "border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-800"
                }`}
              >
                <span aria-hidden="true">{p.glyph}</span>
                <span>{p.name}</span>
              </button>
            );
          })}
        </div>
      </div>
      <label className="block text-sm">
        <span className="font-medium">{s("nameLabel")}</span>
        <input
          type="text"
          name="token-name"
          autoComplete="off"
          spellCheck={false}
          aria-describedby={`${formId}-name-hint`}
          value={name}
          maxLength={MAX_NAME}
          onChange={(e) => setName(e.target.value)}
          disabled={busy}
          data-testid="token-name"
          className="mt-1 block w-full border border-gray-300 dark:border-gray-600 rounded px-2 py-1.5 bg-white dark:bg-gray-900"
        />
        <span id={`${formId}-name-hint`} className="block text-xs opacity-70 mt-1">
          {s("nameHint")}
        </span>
      </label>
      <button
        type="button"
        data-testid="token-chat-only"
        disabled={busy}
        // A preset that fills the permissions below, not a switch: the
        // picker shows the result (switch-guard: no lit-up pill).
        onClick={() => changeScopes([...INVITE_PREFILL.scopes])}
        className="min-h-10 rounded border border-current/30 px-3 py-1.5 text-sm font-medium text-primary disabled:opacity-50"
      >
        {s("chatOnly")}
      </button>
      <PermissionPicker
        value={scopes}
        onChange={changeScopes}
        disabled={busy}
        offered={list?.scopes?.map((x) => x.id)}
      />
      <ExpiryPicker
        value={expiry}
        maxDays={maxDays}
        onChange={(value) => {
          setExpiry(value);
          setError(null);
        }}
        disabled={busy}
      />
      {error && (
        <p id={`${formId}-error`} role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      <button
        type="submit"
        aria-busy={busy}
        disabled={busy}
        data-testid="token-create"
        className="bg-primary text-on-primary text-sm font-medium py-2 px-4 rounded hover:opacity-90 disabled:opacity-50"
      >
        {busy ? s("creating") : s("create")}
      </button>
    </form>
  );

  return (
    <section id="tokens" className="my-8 space-y-4 scroll-mt-6" data-testid="api-tokens">
      <div>
        {!hideHeading && <h2 className="text-xl font-semibold mb-2">{s("heading")}</h2>}
        <p className="text-sm text-gray-600 dark:text-gray-400">{s("intro")}</p>
        <p className="text-sm text-gray-600 dark:text-gray-400 mt-2">{s("aiIntro")}</p>
        <a
          href={AI_APPS_GUIDE_PATH}
          data-testid="token-apps-guide"
          className="mt-2 inline-block text-sm font-medium text-primary underline"
        >
          {s("appsGuide")}
        </a>
        {list && (
          <p className="text-sm mt-2">
            {s("account")
              .split("{email}")
              .flatMap((part, i) =>
                i
                  ? [
                      <strong key={i} className="break-all">
                        {list.account}
                      </strong>,
                      part,
                    ]
                  : [part],
              )}
          </p>
        )}
      </div>

      {agentIdentities && (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-testid="add-my-agent"
            aria-busy={busy}
            disabled={busy}
            onClick={() => void createAgent()}
            className="bg-primary text-on-primary text-sm font-medium py-2 px-4 rounded hover:opacity-90 disabled:opacity-50"
          >
            {busy ? s("addingMyAgent") : s("addMyAgent")}
          </button>
          {error && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {error}
            </p>
          )}
        </div>
      )}

      {secret && (
        <div
          role="region"
          aria-labelledby={`${formId}-created`}
          className="p-3 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-300 dark:border-yellow-700 rounded-md space-y-2"
        >
          <p id={`${formId}-created`} className="text-sm font-medium">
            {secret.name}: {s("copyOnce")}
          </p>
          <code
            data-testid="new-token"
            className="block break-all text-xs bg-white dark:bg-gray-900 p-2 rounded select-all font-mono"
          >
            {secret.token}
          </code>
          {connectorUrl && (
            <div className="space-y-1">
              <p className="text-xs font-medium">{s("agentConnectorUrlLabel")}</p>
              <code
                data-testid="agent-connector-url"
                className="block break-all text-xs bg-white dark:bg-gray-900 p-2 rounded select-all font-mono"
              >
                {connectorUrl}
              </code>
            </div>
          )}
          {setupUrl && (
            <div className="space-y-1">
              <p className="text-xs font-medium">{s("agentSetupUrlLabel")}</p>
              <code
                data-testid="agent-setup-url"
                className="block break-all text-xs bg-white dark:bg-gray-900 p-2 rounded select-all font-mono"
              >
                {setupUrl}
              </code>
            </div>
          )}
          {setupPrompt && (
            <div className="space-y-1">
              <p className="text-xs font-medium">{s("agentPromptLabel")}</p>
              <pre
                data-testid="agent-setup-prompt"
                className="whitespace-pre-wrap break-words text-xs bg-white dark:bg-gray-900 p-2 rounded select-all font-mono"
              >
                {setupPrompt}
              </pre>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {setupPrompt ? (
              <button
                type="button"
                data-testid="agent-prompt-copy"
                onClick={() => {
                  navigator.clipboard.writeText(setupPrompt).then(() => setShared(true));
                }}
                className="text-sm font-medium bg-primary text-on-primary rounded px-3 py-1.5 hover:opacity-90"
              >
                {shared ? s("copied") : s("copy")}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  ref={shareButton}
                  data-testid="token-share-copy"
                  onClick={copyWithGuide}
                  className="text-sm font-medium bg-primary text-on-primary rounded px-3 py-1.5 hover:opacity-90"
                >
                  {shared ? s("copied") : s("shareCopy")}
                </button>
                <McpConnectionCopy
                  token={secret.token}
                  label={s("copyMcp")}
                  copiedLabel={s("copied")}
                  onError={() => setError(s("errCopy"))}
                />
              </>
            )}
            <button
              type="button"
              onClick={copy}
              className="text-sm font-medium text-primary hover:underline"
            >
              {copied ? s("copied") : s("copy")}
            </button>
            <button
              type="button"
              onClick={() => {
                setSecret(null);
                form.current?.querySelector<HTMLElement>("[data-testid=token-name]")?.focus();
              }}
              className="text-sm hover:underline"
            >
              {s("done")}
            </button>
          </div>
          {!setupPrompt && (
            <>
              <p className="text-sm">{s("mcpHint")}</p>
              <div className="space-y-1 pt-1">
                <CopyGuideButton
                  text={pointer(secret)}
                  copy={guideLabels.copy}
                  copied={guideLabels.copied}
                />
                <p className="text-xs opacity-80">{guideLabels.noToken}</p>
              </div>
            </>
          )}
        </div>
      )}

      <ul className="divide-y divide-gray-200 dark:divide-gray-700 border-y border-gray-200 dark:border-gray-700">
        {top
          .flatMap((p) => [p, ...childrenOf(p.id)])
          .map((t) => (
            <li
              key={t.id}
              className={`py-3 flex flex-wrap items-start justify-between gap-x-3 text-sm${t.parentId ? " ps-6" : ""}`}
              data-testid={t.parentId ? "token-child-row" : "token-row"}
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className={t.name ? "font-medium break-words" : "italic opacity-75"}>
                  {t.name || s("untitledName")}
                </div>
                {t.parentId && ids.has(t.parentId) && (
                  <div className="text-xs opacity-80" data-testid="token-child-of">
                    {s("childOf").replace("{name}", nameOf(t.parentId))}
                  </div>
                )}
                <div className="text-xs opacity-80">
                  {t.scopes.map((x) => scopeName[x]).join(" · ")}
                </div>
                <div className="text-xs opacity-60">
                  {s("createdOn").replace("{date}", longDate(t.createdAt, locale))}
                  {" · "}
                  {t.expiresAt === null ? (
                    s("noExpiry")
                  ) : t.expired ? (
                    <span className="text-red-600 dark:text-red-400">
                      {s("expiredOn").replace("{date}", longDate(t.expiresAt, locale))}
                    </span>
                  ) : (
                    s("expiresOn").replace("{date}", longDate(t.expiresAt, locale))
                  )}
                  {" · "}
                  {t.lastUsedAt
                    ? s("lastUsed").replace("{date}", longDateTime(t.lastUsedAt, locale))
                    : s("neverUsed")}
                </div>
              </div>
              {!t.parentId && (
                <TokenRename
                  id={t.id}
                  name={t.name}
                  labels={{
                    rename: s("rename"),
                    save: s("renameSave"),
                    cancel: s("renameCancel"),
                    name: s("name"),
                    hint: s("renameHint"),
                    invalid: s("errName"),
                    failed: s("errFailed"),
                  }}
                  onRenamed={(name) =>
                    setList((current) =>
                      current
                        ? {
                            ...current,
                            tokens: current.tokens.map((row) =>
                              row.id === t.id ? { ...row, name } : row,
                            ),
                          }
                        : current,
                    )
                  }
                />
              )}
              <RevokeConfirm
                id={t.id}
                name={t.name}
                confirming={asking === t.id}
                busy={revoking === t.id}
                focusRevoke={refocus === t.id}
                labels={revokeLabels}
                onAsk={() => {
                  setRefocus(null);
                  setAsking(t.id);
                }}
                onConfirm={() => revoke(t.id)}
                onCancel={() => {
                  setAsking(null);
                  setRefocus(t.id);
                }}
              />
              {list?.childTokens && !t.parentId && !t.expired && t.expiresAt !== null && (
                <MintChildSwitch
                  on={t.scopes.includes(MINT_CHILD)}
                  busy={switching === t.id}
                  label={s("mintChildLabel")}
                  hint={s("scopeMintChildHint")}
                  offText={s("mintChildOff")}
                  onText={s("mintChildOn")}
                  onChange={(on) => void setMintChild(t.id, on)}
                />
              )}
              {!t.expired && !t.parentId && (
                <div className="basis-full min-w-0">
                  <AgentGuide text={guide(t)} copyText={pointer(t)} labels={guideLabels} />
                </div>
              )}
            </li>
          ))}
        {list && all.length === 0 && <li className="py-3 text-sm opacity-60">{s("none")}</li>}
      </ul>

      {agentIdentities ? (
        <details data-testid="manual-token-details" className="space-y-3">
          <summary className="cursor-pointer text-sm font-medium text-primary hover:underline">
            {s("manualTokenSummary")}
          </summary>
          <div className="pt-2">{manualForm}</div>
        </details>
      ) : (
        manualForm
      )}
      <ConnectedApps />
    </section>
  );
}

/**
 * The "Subagent tokens" switch on a token's row (owner only, flag tokens.child):
 * one segmented control with both states, the active one filled.
 */
function MintChildSwitch({
  on,
  busy,
  label,
  hint,
  offText,
  onText,
  onChange,
}: {
  on: boolean;
  busy: boolean;
  label: string;
  hint: string;
  offText: string;
  onText: string;
  onChange: (on: boolean) => void;
}) {
  const id = useId();
  const seg = (active: boolean) =>
    `min-h-9 px-3 text-sm font-medium disabled:opacity-50 ${
      active ? "bg-primary text-on-primary" : "text-gray-600 dark:text-gray-300"
    }`;
  return (
    <div className="basis-full mt-2 space-y-1" data-testid="token-mint-child">
      <div className="flex flex-wrap items-center gap-2">
        <span id={`${id}-label`} className="text-xs font-medium">
          {label}
        </span>
        <div
          role="radiogroup"
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-hint`}
          aria-busy={busy}
          className="inline-flex overflow-hidden rounded-full border border-current/30"
        >
          <button
            type="button"
            role="radio"
            aria-checked={!on}
            disabled={busy}
            data-testid="token-mint-child-off"
            onClick={() => on && onChange(false)}
            className={seg(!on)}
          >
            {offText}
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={on}
            disabled={busy}
            data-testid="token-mint-child-on"
            onClick={() => !on && onChange(true)}
            className={seg(on)}
          >
            {onText}
          </button>
        </div>
      </div>
      <p id={`${id}-hint`} className="text-xs opacity-70">
        {hint}
      </p>
    </div>
  );
}
