/** Full DebugChat + its portalled Gantt: native capture listener ordering. */
import { expect, it } from "bun:test";
import { Window } from "happy-dom";
import type { TreeNode } from "../../packages/debug-chat/src/state-tree";
import { stubGlobals } from "./globals";

const CHAT_KEYS = /chat-view|debug-chat-pos|chat-dock|chat-fold/;

async function mount(mode: "screen" | "side", treeOpen = false) {
  const win = new Window({ url: "https://lianki.test/en", width: 1024, height: 768 });
  const g = globalThis as Record<string, unknown>;
  const w = win as unknown as Record<string, unknown>;
  const names = new Set([
    "window",
    "document",
    "navigator",
    "localStorage",
    "sessionStorage",
    "location",
    "Event",
    "CustomEvent",
    ...Object.getOwnPropertyNames(win).filter((key) => !(key in g)),
  ]);
  const restore = stubGlobals({
    ...Object.fromEntries([...names].map((key) => [key, w[key]])),
    visualViewport: null,
    __lkUiStores: new Map(),
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
  Object.defineProperty(win, "visualViewport", { value: null, configurable: true });
  // No real capture or playback: this test only renders the synthetic task feed.
  Object.defineProperty(win.navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async () => {
        throw new win.DOMException("Synthetic test", "NotAllowedError");
      },
    },
  });
  const writes: string[] = [];
  const storageProto = win.Storage.prototype;
  const setItem = storageProto.setItem,
    removeItem = storageProto.removeItem;
  storageProto.setItem = function (key, value) {
    writes.push(key);
    setItem.call(this, key, value);
  };
  storageProto.removeItem = function (key) {
    writes.push(key);
    removeItem.call(this, key);
  };
  // Happy DOM does not lay out. Give Gantt's native scroller a nonzero viewport.
  Object.defineProperties(win.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1024 },
    clientHeight: { configurable: true, get: () => 700 },
  });
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { DebugChat } = await import("../../packages/debug-chat/src/DebugChat");
  const { chatPrefs, chatUi, ganttGroupsUi } =
    await import("../../packages/debug-chat/src/ui-store");
  const { setPublicConfig } = await import("../../lib/config-client");
  setPublicConfig(null);
  win.localStorage.setItem("lk:debug-chat-open", "1");
  chatPrefs().setState({ full: true, fullMode: mode });
  chatUi().setState({ panel: treeOpen ? "tree" : "none" });
  ganttGroupsUi().setState({ open: ["words"] });
  const now = Date.now();
  const tree: TreeNode = {
    title: "",
    links: [],
    children: [
      {
        title: "Task: synthetic phase",
        live: true,
        status: "doing",
        links: [],
        children: [],
        eta: {
          id: "/words/qa-escape",
          start: now - 3_600_000,
          at: now + 3_600_000,
          pct: 25,
          ticks: [
            {
              at: now - 1_800_000,
              kind: "status",
              status: "review",
              changeId: "qa-status",
              by: "test",
            },
          ],
        },
      },
    ],
  };
  const feed = {
    subscribe(update: (root: TreeNode, meta?: { live?: boolean }) => void) {
      update(tree, { live: true });
      return () => {};
    },
  };
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as never);
  await act(() =>
    root.render(
      <DebugChat
        live
        listeners={1}
        messages={[]}
        onSend={() => true}
        fullScreen
        etaBar
        etaSource={feed}
      />,
    ),
  );
  const q = (selector: string) =>
    win.document.querySelector(selector) as unknown as HTMLElement | null;
  const frames = () =>
    act(async () => void (await new Promise((resolve) => setTimeout(resolve, 40))));
  await frames();
  const click = (node: HTMLElement) =>
    act(
      () =>
        void node.dispatchEvent(
          new win.MouseEvent("click", {
            bubbles: true,
            cancelable: true,
          }) as never,
        ),
    );
  const escape = async (prevented = false) => {
    const event = new win.KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    if (prevented) event.preventDefault();
    await act(() => void win.dispatchEvent(event));
    await frames();
  };
  const prefs = () => ({
    full: chatPrefs().getState().full,
    mode: chatPrefs().getState().fullMode,
    stored: win.localStorage.getItem(chatPrefs().key),
  });
  return {
    q,
    prefs,
    writes,
    frames,
    click,
    escape,
    panel: () => chatUi().getState().panel,
    async openDetails() {
      await click(
        q(
          treeOpen ? '[data-testid="debug-chat-eta-expand"]' : '[data-testid="debug-chat-eta-bar"]',
        )!,
      );
      await frames();
      expect(Boolean(q('[data-testid="debug-chat-gantt"]'))).toBe(true);
      const segment = q(
        '[data-testid="debug-chat-gantt-row"] [data-testid="debug-chat-gantt-state-segment"]',
      );
      expect(Boolean(segment)).toBe(true);
      await click(segment!);
      expect(Boolean(q('[data-testid="debug-chat-gantt-tick-note"]'))).toBe(true);
      writes.length = 0;
    },
    async close() {
      await act(() => root.unmount());
      storageProto.setItem = setItem;
      storageProto.removeItem = removeItem;
      restore();
      await win.happyDOM.close();
    },
  };
}

for (const mode of ["screen", "side"] as const) {
  it(`${mode}: Escape closes phase note, then Gantt, then chat fullscreen`, async () => {
    const m = await mount(mode);
    try {
      await m.openDetails();
      const before = m.prefs();
      expect(before.full).toBe(true);
      expect(before.mode).toBe(mode);
      await m.escape();
      expect(Boolean(m.q('[data-testid="debug-chat-gantt-tick-note"]'))).toBe(false);
      expect(Boolean(m.q('[data-testid="debug-chat-gantt"]'))).toBe(true);
      expect(Boolean(m.q('[data-testid="debug-chat"][data-fullscreen]'))).toBe(true);
      expect(m.prefs()).toEqual(before);
      expect(m.writes.filter((key) => CHAT_KEYS.test(key))).toEqual([]);
      await m.escape();
      expect(Boolean(m.q('[data-testid="debug-chat-gantt"]'))).toBe(false);
      expect(Boolean(m.q('[data-testid="debug-chat"][data-fullscreen]'))).toBe(true);
      expect(m.prefs()).toEqual(before);
      expect(m.writes.filter((key) => CHAT_KEYS.test(key))).toEqual([]);
      await m.escape();
      expect(Boolean(m.q('[data-testid="debug-chat"][data-fullscreen]'))).toBe(false);
      expect(m.prefs().full).toBe(false);
      expect(JSON.parse(m.prefs().stored!).state.full).toBe(false);
      expect(m.writes.some((key) => CHAT_KEYS.test(key))).toBe(true);
    } finally {
      await m.close();
    }
  }, 20_000);

  it(`${mode}: an already prevented Escape leaves chat fullscreen and preferences unchanged`, async () => {
    const m = await mount(mode);
    try {
      const before = m.prefs();
      m.writes.length = 0;
      await m.escape(true);
      expect(Boolean(m.q('[data-testid="debug-chat"][data-fullscreen]'))).toBe(true);
      expect(m.prefs()).toEqual(before);
      expect(m.writes.filter((key) => CHAT_KEYS.test(key))).toEqual([]);
    } finally {
      await m.close();
    }
  }, 20_000);

  it(`${mode}: Gantt Escape preserves the underlying tree until its own later Escape`, async () => {
    const m = await mount(mode, true);
    try {
      await m.openDetails();
      const before = m.prefs();
      expect(m.panel()).toBe("tree");
      await m.escape();
      expect(Boolean(m.q('[data-testid="debug-chat-gantt-tick-note"]'))).toBe(false);
      expect(Boolean(m.q('[data-testid="debug-chat-gantt"]'))).toBe(true);
      expect(m.panel()).toBe("tree");
      expect(m.prefs()).toEqual(before);
      expect(m.writes.filter((key) => CHAT_KEYS.test(key))).toEqual([]);
      await m.escape();
      expect(Boolean(m.q('[data-testid="debug-chat-gantt"]'))).toBe(false);
      expect(m.panel()).toBe("tree");
      expect(m.prefs()).toEqual(before);
      expect(m.writes.filter((key) => CHAT_KEYS.test(key))).toEqual([]);
      await m.escape(true);
      expect(m.panel()).toBe("tree");
      expect(m.prefs()).toEqual(before);
      await m.escape();
      expect(m.panel()).toBe("none");
      // The existing tree/fullscreen Escape coupling after Gantt closes is
      // outside this regression; the chart must only yield ownership back.
    } finally {
      await m.close();
    }
  }, 20_000);
}
