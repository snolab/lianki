/** Mounted behavior in an isolated process; real-browser hit testing is separate QA. */
import { expect, it } from "bun:test";
import { Window } from "happy-dom";
import type { EtaTask } from "../../packages/debug-chat/src/eta";
import type { GanttGroupDef } from "../../packages/debug-chat/src/gantt-groups";
import { stubGlobals } from "./globals";

const NOW = Date.parse("2026-11-29T12:00:00Z");
const MIN = 60_000;
const GROUPS: GanttGroupDef[] = [{ id: "qa", name: "qa", label: "QA phases", match: ["/qa"] }];
const TASKS: EtaTask[] = Array.from({ length: 3 }, (_, i) => ({
  id: `/qa/t${i}`,
  title: `Task ${i}: phase details`,
  start: NOW - 60 * MIN,
  at: NOW + (60 + i) * MIN,
  ticks: [{ at: NOW - 30 * MIN, kind: "status", status: "review", by: "test", changeId: `c${i}` }],
}));

async function mount(
  options: {
    grouped?: boolean;
    open?: boolean;
    tasks?: EtaTask[];
    strings?: Partial<import("../../packages/debug-chat/src/wire").ChatStrings>;
  } = {},
) {
  const win = new Window({ url: "https://lianki.test/en", width: 390, height: 844 });
  win.localStorage.setItem("lk:gantt-hide-done", "false");
  const globals = globalThis as Record<string, unknown>;
  const values = win as unknown as Record<string, unknown>;
  const names = new Set([
    "window",
    "document",
    "navigator",
    "localStorage",
    "sessionStorage",
    "location",
    "Event",
    "CustomEvent",
    ...Object.getOwnPropertyNames(win).filter((key) => !(key in globals)),
  ]);
  const patch = Object.fromEntries([...names].map((key) => [key, values[key]]));
  const callbacks = new Map<number, FrameRequestCallback>();
  let frame = 0;
  const request = (fn: FrameRequestCallback) => {
    callbacks.set(++frame, fn);
    return frame;
  };
  const cancel = (id: number) => callbacks.delete(id);
  Object.assign(win, { requestAnimationFrame: request, cancelAnimationFrame: cancel });
  const restore = stubGlobals({
    ...patch,
    requestAnimationFrame: request,
    cancelAnimationFrame: cancel,
    __lkUiStores: new Map(),
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
  const proto = win.HTMLElement.prototype;
  // Happy DOM has no layout. Only the scroller's viewport and actual rendered
  // row heights are needed by GanttFull's native event handlers.
  Object.defineProperties(proto, {
    clientWidth: { configurable: true, get: () => 390 },
    clientHeight: { configurable: true, get: () => 600 },
    clientLeft: { configurable: true, get: () => 0 },
    clientTop: { configurable: true, get: () => 0 },
  });
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { GanttFull } = await import("../../packages/debug-chat/src/GanttFull");
  const { CHAT_STRINGS_EN } = await import("../../packages/debug-chat/src/wire");
  const { ganttGroupsUi } = await import("../../packages/debug-chat/src/ui-store");
  ganttGroupsUi().setState({ open: options.open ? ["qa"] : [] });
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as never);
  let closed = 0;
  await act(() =>
    root.render(
      <GanttFull
        tasks={options.tasks ?? TASKS}
        now={NOW}
        strings={{ ...CHAT_STRINGS_EN, ...options.strings }}
        groups={options.grouped ? GROUPS : []}
        onClose={() => closed++}
      />,
    ),
  );
  const q = (selector: string) => host.querySelector(selector) as unknown as HTMLElement | null;
  const scroll = q('[data-testid="debug-chat-gantt-scroll"]')!;
  scroll.getBoundingClientRect = () => new win.DOMRect(0, 0, 390, 600) as unknown as DOMRect;
  const frames = async () => {
    for (let n = 0; callbacks.size && n < 10; n++) {
      const queued = [...callbacks.values()];
      callbacks.clear();
      await act(() => queued.forEach((fn) => fn(n * 16)));
    }
  };
  const click = async (node: HTMLElement, x = 0) => {
    await act(
      () =>
        void node.dispatchEvent(
          new win.MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            clientX: x,
          }) as never,
        ),
    );
  };
  const touch = async (type: string, dx: number, dy: number, cy = 300) => {
    const event = new win.Event(type, { bubbles: true, cancelable: true });
    const touches =
      type === "touchend"
        ? []
        : [
            { clientX: 195 - dx / 2, clientY: cy - dy / 2 },
            { clientX: 195 + dx / 2, clientY: cy + dy / 2 },
          ];
    Object.defineProperty(event, "touches", { value: touches });
    await act(() => void scroll.dispatchEvent(event as never));
    await frames();
  };
  const total = () =>
    [...q('[data-testid="debug-chat-gantt-rows"]')!.children].reduce(
      (sum, node) => sum + Number.parseFloat((node as HTMLElement).style.height) + 2,
      0,
    );
  return {
    q,
    win,
    scroll,
    click,
    touch,
    total,
    act,
    groups: ganttGroupsUi,
    closed: () => closed,
    async close() {
      await act(() => root.unmount());
      restore();
      await win.happyDOM.close();
    },
  };
}

for (const mode of ["row", "parent", "slice"] as const) {
  it(`${mode}: status taps show endpoints and duration; close and Escape keep the chart open`, async () => {
    const m = await mount({ grouped: mode !== "row", open: mode === "parent" });
    try {
      const selector =
        mode === "row"
          ? '[data-testid="debug-chat-gantt-row"]'
          : '[data-testid="debug-chat-gantt-group"]';
      const row = m.q(selector)!;
      const segment = row.querySelector(
        '[data-testid="debug-chat-gantt-state-segment"]',
      ) as unknown as HTMLElement;
      expect(Boolean(segment)).toBe(true);
      const from = TASKS[0]!.start;
      const to = mode === "parent" ? Math.max(...TASKS.map((t) => t.at)) : NOW - 30 * MIN;
      const selected =
        mode === "slice"
          ? (row.querySelector('[data-testid="debug-chat-gantt-slice"]') as unknown as HTMLElement)
          : segment;
      const select = () => m.click(selected, 1);
      await select();
      const note = m.q('[data-testid="debug-chat-gantt-tick-note"]');
      expect(Boolean(note)).toBe(true);
      const times = [...note!.querySelectorAll("time")].map((t) => t.getAttribute("datetime"));
      expect(times).toEqual([new Date(from).toISOString(), new Date(to).toISOString()]);
      expect(note!.textContent?.includes("In progress")).toBe(true);
      expect(note!.textContent?.includes(mode === "parent" ? "QA phases" : "Task")).toBe(true);
      expect(note!.textContent?.includes(mode === "parent" ? "2H" : "30M")).toBe(true);
      if (mode === "slice") expect(m.groups().getState().open).toEqual(["qa"]);
      await m.click(m.q('[data-testid="debug-chat-gantt-tick-close"]')!);
      expect(Boolean(m.q('[data-testid="debug-chat-gantt-tick-note"]'))).toBe(false);
      expect(m.closed()).toBe(0);
      const again = m.q('[data-testid="debug-chat-gantt-state-segment"]')!;
      await m.click(again);
      await m.act(
        () => void m.win.dispatchEvent(new m.win.KeyboardEvent("keydown", { key: "Escape" })),
      );
      expect(Boolean(m.q('[data-testid="debug-chat-gantt-tick-note"]'))).toBe(false);
      expect(m.closed()).toBe(0);
      expect(Boolean(m.q('[data-testid="debug-chat-gantt"]'))).toBe(true);
    } finally {
      await m.close();
    }
  });
}

it("horizontal pinch stays horizontal when a later frame becomes diagonal", async () => {
  const m = await mount({ grouped: true });
  try {
    await m.touch("touchstart", 60, 60);
    await m.touch("touchmove", 120, 60);
    const initial = m.q('[data-testid="debug-chat-gantt-content"]')!.dataset.rowH;
    expect(initial).toBe("30");
    await m.touch("touchmove", 130, 150);
    expect(m.q('[data-testid="debug-chat-gantt-content"]')!.dataset.rowH).toBe(initial);
    expect(m.groups().getState().open).toEqual([]);
    await m.touch("touchend", 0, 0);
  } finally {
    await m.close();
  }
});

for (const bound of ["maximum", "minimum"] as const) {
  it(`${bound} row height still reanchors after semantic group disclosure`, async () => {
    const m = await mount({ grouped: true });
    try {
      await m.touch("touchstart", 60, 60);
      await m.touch("touchmove", 60, bound === "maximum" ? 180 : 12);
      await m.touch("touchend", 0, 0);
      expect(m.q('[data-testid="debug-chat-gantt-content"]')!.dataset.rowH).toBe(
        bound === "maximum" ? "72" : "18",
      );
      await m.act(() => m.groups().setState({ open: bound === "maximum" ? [] : ["qa"] }));
      // Put a point 30px into the rows under the 300px touch midpoint.
      const origin = 26 + 2 + 0.5 * 600;
      m.scroll.scrollTop = origin + 30 - 300;
      const total0 = m.total();
      await m.touch("touchstart", 60, 60);
      await m.touch("touchmove", 60, bound === "maximum" ? 90 : 45);
      const total1 = m.total();
      expect(total1 === total0).toBe(false);
      expect(m.q('[data-testid="debug-chat-gantt-content"]')!.dataset.rowH).toBe(
        bound === "maximum" ? "72" : "18",
      );
      expect(m.scroll.scrollTop).toBeCloseTo(origin + (30 * total1) / total0 - 300, 6);
      await m.touch("touchend", 0, 0);
    } finally {
      await m.close();
    }
  });
}

it("no-history parked and done rows keep their base style, while parked phase history remains visible", async () => {
  const m = await mount({
    tasks: [
      { ...TASKS[0]!, id: "/plain-parked", parked: "owner", ticks: [] },
      { ...TASKS[0]!, id: "/history-parked", parked: "owner" },
      { ...TASKS[0]!, id: "/plain-done", done: true, doneAt: NOW, ticks: [] },
    ],
  });
  try {
    const states = (id: string) =>
      [
        ...m
          .q(`[data-id="${id}"]`)!
          .querySelectorAll('[data-testid="debug-chat-gantt-state-segment"]'),
      ].map((node) => (node as HTMLElement).dataset.status);
    expect(states("/plain-parked")).toEqual([]);
    expect(states("/plain-done")).toEqual([]);
    expect(states("/history-parked")).toEqual(["doing", "review"]);
  } finally {
    await m.close();
  }
});

it("localized Now, legend, segment and detail labels are all wired", async () => {
  const m = await mount({
    strings: {
      etaGanttNow: "現在",
      etaGanttStatusDoing: "進行中",
      etaGanttStatusReview: "確認待ち",
      etaGanttStatusWaiting: "待機中",
      etaGanttStatusWaitingOwner: "あなた待ち",
      etaGanttStatusBlocked: "停止中",
      etaGanttStatusDone: "完了",
    },
  });
  try {
    expect(m.q('[data-testid="debug-chat-gantt-now-btn"]')?.textContent?.trim()).toBe("現在");
    expect(m.q('[data-testid="debug-chat-gantt-now-label"]')?.textContent).toBe("現在");
    const settings = m.q('[data-testid="debug-chat-gantt-settings-btn"]')!;
    await m.click(settings);
    expect(m.q('[data-testid="debug-chat-gantt-legend-doing"]')?.textContent).toContain("進行中");
    const seg = m.q('[data-testid="debug-chat-gantt-state-segment"]')!;
    expect(seg.getAttribute("aria-label")).toContain("進行中");
    await m.click(seg);
    expect(m.q('[data-testid="debug-chat-gantt-tick-note"]')?.textContent).toContain("進行中");
  } finally {
    await m.close();
  }
});
