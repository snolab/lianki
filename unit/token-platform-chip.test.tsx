import { beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { mockIntlayer } from "./intlayer-mock";
mockIntlayer("en");
beforeEach(() => mockIntlayer("en"));
const { default: TokenManager } = await import("../app/(app)/my/preferences/TokenManager");
import { stubGlobals } from "./support/globals";

test("platform quick-pick sets only the token name and aria-pressed without POST, scope change, or expiry", async () => {
  const win = new Window({ url: "https://test.invalid/my/preferences" });
  const requests: { url: string; method: string }[] = [];
  const restore = stubGlobals({
    window: win,
    document: win.document,
    location: win.location,
    IS_REACT_ACT_ENVIRONMENT: true,
    fetch: (url: string, options?: RequestInit) => {
      requests.push({ url, method: options?.method ?? "GET" });
      return Promise.resolve(Response.json({ account: "u@example.com", tokens: [] }));
    },
  });
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as never);

  try {
    await act(async () => {
      root.render(<TokenManager />);
    });
    const checkedBefore = [...host.querySelectorAll('[data-token-picker="permissions"] input')]
      .map((el) => el as unknown as HTMLInputElement)
      .filter((el) => el.checked)
      .map((el) => el.dataset.scope);
    const chip = host.querySelector('[data-testid="token-platform-claude"]')!;
    expect(chip.getAttribute("aria-pressed")).toBe("false");

    await act(async () => {
      chip.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never);
    });

    expect(requests.some((r) => r.method === "POST")).toBe(false);
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    expect(
      (host.querySelector('[data-testid="token-name"]') as unknown as HTMLInputElement).value,
    ).toBe("Claude");
    const checkedAfter = [...host.querySelectorAll('[data-token-picker="permissions"] input')]
      .map((el) => el as unknown as HTMLInputElement)
      .filter((el) => el.checked)
      .map((el) => el.dataset.scope);
    expect(checkedAfter).toEqual(checkedBefore);
    const pressedExpiry = [...host.querySelectorAll('[data-token-picker="expiry"] button')].filter(
      (b) => b.getAttribute("aria-pressed") === "true",
    );
    expect(pressedExpiry).toHaveLength(0);
  } finally {
    await act(async () => {
      root.unmount();
    });
    restore();
  }
});

test("named token renders AgentGuide and copying the guide pointer uses the clipboard", async () => {
  const win = new Window({ url: "https://test.invalid/my/preferences" });
  const copiedTexts: string[] = [];
  const restore = stubGlobals({
    window: win,
    document: win.document,
    location: win.location,
    navigator: {
      clipboard: {
        writeText: async (text: string) => {
          copiedTexts.push(text);
        },
      },
    },
    IS_REACT_ACT_ENVIRONMENT: true,
    fetch: () =>
      Promise.resolve(
        Response.json({
          account: "u@example.com",
          tokens: [
            {
              id: "tok1",
              name: "Claude",
              email: "u@example.com",
              scopes: ["cards:read"],
              createdAt: "2026-10-01T00:00:00.000Z",
              expiresAt: "2027-01-01T00:00:00.000Z",
              lastUsedAt: null,
              expired: false,
            },
          ],
        }),
      ),
  });
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as never);

  try {
    await act(async () => {
      root.render(<TokenManager />);
    });
    const copyBtn = host.querySelector('[data-testid="token-guide-copy"]')!;
    await act(async () => {
      copyBtn.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never);
    });
    expect(copiedTexts.some((txt) => txt.includes("/agent-guide."))).toBe(true);
  } finally {
    await act(async () => {
      root.unmount();
    });
    restore();
  }
});
