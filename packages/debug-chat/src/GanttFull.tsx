"use client";

import { useUi } from "@lianki/ui-state";
import { windowRows } from "@snomiao/rgui/gantt";
import { Disclosure, Icon } from "./icons";
import {
  type CSSProperties,
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type EtaTask,
  compactTime,
  etaLabel,
  ganttPlan,
  isLate,
  isParked,
  parkMark,
  splitTitle,
} from "./eta";
import {
  CHAR_PX,
  type GanttAxis,
  type GanttScale,
  axisLabel,
  doneVsEstimate,
  doneVsLabel,
  ganttBar,
  ganttColor as c,
  ganttSpan,
  ganttTickX,
  ghostShows,
  type OffSide,
  offScreenSide,
  revealScrollLeft,
  TAIL_ATTR,
  TAIL_CSS,
  TAIL_VAR,
  tickGroup,
  tickGroupText,
  GANTT_END_SPACE,
  GANTT_ROW_H,
  centreRowTop,
  fitSpan,
  focusRow,
  ganttRowsByEnd,
  LIVE_ATTR,
  LIVE_CSS,
  homeView,
  paceColor,
  paceOf,
  parkedBar,
  pinchFactors,
  pinchGroupAt,
  pinchOf,
  pinchOpenGroups,
  pinchRowHeight,
  pinchScrollTop,
  pinchStart,
  pinchView,
  type PinchDirection,
  rowsRange,
  scaleExtend,
  scaleTicks,
  scaleWidth,
  scaleX,
  scaleZoom,
  wheelFactor,
} from "./gantt-view";
import {
  DBLTAP,
  DBLTAP_IDLE,
  type DbltapPointer,
  type DbltapState,
  type DbltapStep,
  dbltapCancel,
  dbltapDown,
  dbltapHolds,
  dbltapMove,
  dbltapUp,
} from "./gantt-dbltap";
import {
  GANTT_GROUPS,
  type GanttGroupDef,
  type GanttLine,
  ganttLines,
  groupName,
  groupRowH,
  laneBox,
  lineOf,
  toggleOpen,
} from "./gantt-groups";
import { ganttGroupsUi, ganttPrefs } from "./ui-store";
import { readGanttHideDone, writeGanttHideDone } from "./gantt-settings";
import {
  GANTT_STATUS_COLORS,
  GANTT_STATUS_KEYS,
  type GanttStatusKey,
  type TaskStateSegment,
  computeStateSegments,
} from "./gantt-states";
import type { ChatStrings } from "./wire";

/**
 * The full-screen Gantt (owner, 2026-11-09 13:37–13:38 JST;
 * docs/dev-debug-widget.md, "Full-screen Gantt"): opened from the ETA bar, it
 * fills the viewport. One scroller: vertically through the tasks, the time
 * axis header sticky at the top; horizontally through time with no hard
 * limit (gantt-view.ts extendAxis), each task's name pinned at the left edge
 * of what is visible. A row's bar is its see-through background. The red Now
 * line runs down every row. On open (owner, 2026-11-10) Now is at the
 * horizontal centre, the rows are sorted by end time (expected or actual),
 * the open task closest to ending is at the vertical centre, and the time
 * axis is zoomed so the 95th-percentile duration of it and its neighbours
 * fills the width (gantt-view.ts homeView, fitSpan); the Now button goes
 * back there. Blank space at the head and tail of the rows (GANTT_END_SPACE)
 * leaves the scroller room to bounce. Pinch (touch) or ctrl+wheel
 * (trackpad) zooms about the fingers' midpoint, batched to one step a frame;
 * on iPhone the touch pinch alone zooms (Safari's gesture events, which
 * fire alongside it, only stop the page zoom). Touch or pen only, a tap
 * and then a drag zooms like a map (gantt-dbltap.ts): down = in, the time
 * under the finger stays under it. ✕ or Escape closes.
 *
 * The axis is logarithmic by default (owner, 2026-11-09 15:27 JST): distance
 * from Now compressed symmetrically (gantt-view.ts symlog), so minute and day
 * tasks share a screen; the Linear | Log toggle switches, remembered per
 * device (ui-store.ts ganttPrefs, lk:pref:gantt).
 */

const AXIS_H = 26;
const ROW_H = GANTT_ROW_H;
const ROW_GAP = 2;
/** The progress underline's thickness, and the room left for it under the bar (px). */
const UNDERLINE_H = 3;
const UNDERLINE_GAP = 4;

type Strings = Pick<
  ChatStrings,
  | "etaList"
  | "etaDone"
  | "etaGanttClose"
  | "etaGanttScale"
  | "etaGanttLinear"
  | "etaGanttLog"
  | "etaGanttNow"
  | "etaGanttStatusDoing"
  | "etaGanttStatusReview"
  | "etaGanttStatusWaiting"
  | "etaGanttStatusWaitingOwner"
  | "etaGanttStatusBlocked"
  | "etaGanttStatusDone"
  | "etaGanttSettings"
  | "etaGanttHideDone"
  | "etaGanttHide"
  | "etaGanttShow"
  | "etaWaitingYou"
  | "etaReminder"
  | "etaGanttLegend"
  | "etaGanttLegendTicks"
  | "etaTickEarlier"
  | "etaTickLater"
  | "etaTickConfirmed"
  | "etaTickSet"
  | "etaTickStatus"
  | "etaTickClose"
  | "etaGanttToEarlier"
  | "etaGanttToLater"
  | "etaGroupToggle"
  | "etaGroupChat"
  | "etaGroupGantt"
  | "etaGroupWords"
  | "etaGroupUi"
  | "etaGroupImport"
  | "etaGroupAccount"
  | "etaGroupShip"
  | "etaGroupArch"
>;

/** The off-screen arrow's width (px): a row whose bar is past an edge of the view. */
const OFF_ARROW_W = 22;

const reducedMotion = () =>
  typeof window !== "undefined" &&
  (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ||
    document.documentElement.dataset.motion === "off");

/**
 * The hint at the view's edge for a row whose bar lies wholly past it (owner,
 * 2026-11-14 05:00 JST): ◀ at the left (earlier), ▶ at the right (later). A
 * tap scrolls the bar into view. Drawn, not a glyph ("▶" is an emoji on iOS).
 */
function OffArrow({
  side,
  label,
  h,
  onReveal,
}: {
  side: OffSide;
  label: string;
  h: number;
  onReveal: () => void;
}) {
  return (
    <button
      type="button"
      data-testid="debug-chat-gantt-off-arrow"
      data-side={side}
      aria-label={label}
      title={label}
      onClick={onReveal}
      className="flex shrink-0 items-center justify-center rounded-sm p-0 focus-visible:outline focus-visible:outline-2"
      style={{
        position: "sticky",
        top: AXIS_H,
        left: side === "earlier" ? 0 : undefined,
        right: side === "later" ? 0 : undefined,
        order: side === "earlier" ? -1 : 1,
        marginLeft: side === "later" ? "auto" : undefined,
        marginRight: side === "earlier" ? -OFF_ARROW_W : undefined,
        alignSelf: "flex-start",
        width: OFF_ARROW_W,
        height: Math.min(h, ROW_H),
        zIndex: 4,
        border: 0,
        background: c("track"),
        color: c("late"),
        cursor: "pointer",
      }}
    >
      <svg aria-hidden="true" width={12} height={12} viewBox="0 0 12 12" fill="currentColor">
        <path d={side === "earlier" ? "M8 2.2 3 6 8 9.8Z" : "M4 2.2 9 6 4 9.8Z"} />
      </svg>
    </button>
  );
}

/** A tick's visible line (px): a change or a status change, a confirm (shorter), and its tap area. */
const TICK_W = 2;
const TICK_H = { change: 12, status: 12, confirm: 7 } as const;
const TICK_HIT = 16;

/** A label character's width at the axis's text size (the tick spacing reads it). */
const charPxOf = (el: HTMLElement) => {
  const fs = Number.parseFloat(getComputedStyle(el).fontSize);
  return Number.isFinite(fs) && fs > 0 ? (fs * 2) / 3 : CHAR_PX;
};

/** A child row's name is indented past its parent's ▸/▾. */
const CHILD_INDENT = "2.75rem";
/** The scroller's own touch-action: native pan, no page zoom (the double-tap drag sets none while armed). */
const PAN = "pan-x pan-y";

/** A disclosure keeps its 40px touch target inside its category row. */
const GROUP_CONTROL_H = 40;
const TOGGLE_W = 28;
/** A slice's tap area is at least this wide (px), however short its bar. */
const SLICE_MIN_HIT = 12;
/** A tapped slice's row stays marked this long (ms). */
const PICKED_MS = 2_000;

/** A line's height: a folded parent grows with its lanes (gantt-groups.ts groupRowH), scaled with `rowH`. */
const lineH = (l: GanttLine, rowH = ROW_H) =>
  l.kind === "group"
    ? Math.max(GROUP_CONTROL_H, l.open ? rowH : Math.round(groupRowH(l.lanes, ROW_H) * (rowH / ROW_H)))
    : rowH;

/** A row's state, for its styles and the QA. */
const stateOf = (t: EtaTask, now: number) =>
  t.done
    ? "done"
    : isParked(t)
      ? "parked"
      : t.queued
        ? "queued"
        : t.at <= now
          ? "reached"
          : "running";

/** A task's name in its row: the red mark when it waits for the owner, the name bold, the description muted. */
function TaskName({ t, strings }: { t: EtaTask; strings: Pick<Strings, "etaWaitingYou"> }) {
  const mark = parkMark(t);
  const { name, desc } = splitTitle(t.title);
  return (
    <span dir="auto" className="min-w-0 truncate">
      {mark && (
        // Waits for the owner: a red "!" ("?" for a decision) before the name.
        <span
          role="img"
          aria-label={strings.etaWaitingYou}
          title={strings.etaWaitingYou}
          data-testid="debug-chat-gantt-mark"
          className="me-1 font-bold"
          style={{ color: c("late") }}
        >
          {mark}
        </span>
      )}
      <span className="font-semibold">{name}</span>
      {desc && <span style={{ color: c("muted") }}> {desc}</span>}
    </span>
  );
}

/** A task's time: its reminder when parked, else the time left (red, negative, past due), or done. */
function TaskTime({
  t,
  now,
  strings,
}: {
  t: EtaTask;
  now: number;
  strings: Pick<Strings, "etaWaitingYou" | "etaReminder" | "etaDone">;
}) {
  const left = t.at - now;
  if (isParked(t)) {
    // Parked: its time is when the reminder goes off, never work remaining.
    const reminder = strings.etaReminder.replace("{t}", compactTime(left));
    return (
      <span
        data-testid="debug-chat-gantt-time"
        data-parked={t.parked}
        className="shrink-0 tabular-nums"
        style={{ color: c("muted") }}
      >
        {parkMark(t) ? `${strings.etaWaitingYou} · ${reminder}` : reminder}
      </span>
    );
  }
  const late = !t.done && isLate(left);
  // A finished task: its estimate vs what it took ("30M→45M"), after "done".
  const v = doneVsEstimate(t);
  const eva = v ? doneVsLabel(v, compactTime) : null;
  return (
    <span
      data-testid="debug-chat-gantt-time"
      data-late={late || undefined}
      className="shrink-0 tabular-nums"
      style={late ? { color: c("late"), fontWeight: 600 } : undefined}
    >
      {t.done ? strings.etaDone : etaLabel(t, now)}
      {eva && (
        <span
          data-testid="debug-chat-gantt-estimate-vs-actual"
          data-over={eva.over || undefined}
          style={{ color: c(eva.over ? "late" : "muted"), fontWeight: eva.over ? 600 : undefined }}
        >
          {` · ${eva.text}`}
        </span>
      )}
    </span>
  );
}

/** Only recorded phases may fill a parked bar; otherwise it stays hollow. */
function barStateSegments(t: EtaTask, axis: GanttAxis, now: number, labels?: Record<GanttStatusKey, string>) {
  // Preserve the hollow parked style when no historical phase was recorded.
  if (t.queued || (isParked(t) && !(t.ticks ?? []).some((ev) =>
    ev.kind === "status" && typeof ev.status === "string" && ev.at <= Math.max(t.start, t.at)
  ))) return [];
  return computeStateSegments(t, axis, now, labels);
}

/**
 * One task's marks in its own row, an open parent's roll-up or a folded slice:
 * plan ghost, P5→P95 tail, status phases, progress underline and overrun.
 */
function barMarks(
  t: EtaTask,
  axis: GanttAxis,
  now: number,
  nowX: number,
  top: number,
  h: number,
  mode: "row" | "slice",
  labels: Record<GanttStatusKey, string>,
  onSelectSegment?: (info: { task: EtaTask; seg: TaskStateSegment } | null) => void,
) {
  const b = ganttBar(t, axis, now);
  const parked = isParked(t);
  // Plain call, never a hook: barMarks is a helper run once per bar, so a hook here
  // changes the hook count with the row count and React throws when the Gantt
  // opens ("Rendered more hooks than during the previous render", owner's phone,
  // 2026-11-15 22:1x JST).
  const segments = barStateSegments(t, axis, now, labels);
  // A range's tail (P5 → P95) on a running bar; queued, parked and done draw whole.
  const tail = !t.done && !t.queued && !parked ? b.w - b.solid : 0;
  // The original plan as a ghost; a done task's bar is how it really ran, so with no
  // recorded plan its estimate (start → at) is the ghost.
  const planned = t.plan ?? (t.done ? { start: t.start, at: t.at } : undefined);
  const plan = mode === "row" && planned ? ganttSpan(planned.start, planned.at, axis, now) : null;
  const ghost = plan && ghostShows(plan, b) ? plan : null;
  const big = h >= ROW_H;
  const gap = big ? UNDERLINE_GAP : Math.max(1, Math.round(h / 4));
  const ulH = big ? UNDERLINE_H : Math.max(1, gap - 1);
  const pad = big ? 0 : 0.5;
  const barBox = { top: top + pad, height: Math.max(1, h - gap - pad) };
  const testid = (s: string) => `debug-chat-gantt-${mode === "slice" ? `slice-${s}` : s}`;
  return (
    <>
      {ghost && (
        // The original plan (its first start and estimate): very faint, behind.
        <span
          aria-hidden
          data-testid="debug-chat-gantt-ghost"
          className="absolute rounded-sm"
          style={{ ...barBox, left: ghost.x, width: Math.max(3, ghost.w), background: c("ghost") }}
        />
      )}
      {tail > 0 && (
        // A range: from the P5 the bar fades out to the P95 (hatched under reduced motion).
        <span
          aria-hidden
          data-testid={testid("tail")}
          {...{ [TAIL_ATTR]: true }}
          className="absolute rounded-e-sm"
          style={
            {
              ...barBox,
              left: b.x + b.solid,
              width: tail,
              [TAIL_VAR]: c("bar"),
            } as CSSProperties
          }
        />
      )}
      <span
        aria-hidden={segments.length === 0 || t.queued || undefined}
        data-testid={testid("bar")}
        className={`absolute overflow-hidden ${tail > 0 ? "rounded-s-sm" : "rounded-sm"}`}
        style={{
          ...barBox,
          left: b.x,
          width: Math.max(3, tail > 0 ? b.solid : b.w),
          background: c(t.done ? "done" : t.queued ? "queued" : "bar"),
          ...(t.queued ? { outline: `1px dashed ${c("muted")}`, outlineOffset: -1 } : {}),
          ...(parked ? parkedBar(c("bar"), c("muted")) : {}),
        }}
      >
        {!t.queued &&
          segments.length > 0 &&
          segments.map((seg, i) => {
            const segLeft = Math.max(0, seg.x - b.x);
            const segW = Math.max(1, Math.min(seg.w, (tail > 0 ? b.solid : b.w) - segLeft));
            const tooltip = `${seg.label} · ${seg.durationLabel}`;
            return (
              <button
                key={`${seg.status}:${seg.from}:${i}`}
                type="button"
                tabIndex={mode === "slice" ? -1 : 0}
                data-testid="debug-chat-gantt-state-segment"
                data-status={seg.status}
                title={tooltip}
                aria-label={tooltip}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectSegment?.({ task: t, seg });
                }}
                className="absolute inset-y-0 transition-opacity hover:opacity-80 active:opacity-60 cursor-pointer"
                style={{
                  left: segLeft,
                  width: segW,
                  background: seg.color,
                  border: 0,
                  padding: 0,
                }}
              />
            );
          })}
      </span>
      {!parked &&
        !t.queued &&
        b.fill > 0 &&
        (() => {
          // The reported progress: an underline beneath the planned span,
          // tinted by its end against Now; live (pulsing, an arrow) while it runs.
          const live = !t.done;
          const end = b.x + b.fill;
          const pace = live ? paceOf(end, nowX) : "on";
          const ink = paceColor(pace);
          const liveAttr = live ? { [LIVE_ATTR]: true } : {};
          return (
            <>
              <span
                aria-hidden
                data-testid={testid("progress")}
                data-pace={pace}
                data-gantt-line
                {...liveAttr}
                className="absolute rounded-full"
                style={{
                  left: b.x,
                  width: Math.max(2, b.fill),
                  top: top + h - ulH,
                  height: ulH,
                  background: ink,
                }}
              />
              {live && mode === "row" && (
                <span
                  aria-hidden
                  data-testid="debug-chat-gantt-frontier"
                  {...liveAttr}
                  className="absolute leading-none"
                  style={{ left: end - 1, top: top + h - 6, fontSize: 8, color: ink }}
                >
                  →
                </span>
              )}
              {mode === "row" && (
                <span
                  data-testid="debug-chat-gantt-pct"
                  className="absolute tabular-nums leading-none"
                  style={{
                    left: end + (live ? 9 : 2),
                    top: top + h - 9,
                    fontSize: 9,
                    color: c("muted"),
                  }}
                >
                  {Math.round(t.done ? 100 : (t.pct ?? 0))}%
                </span>
              )}
            </>
          );
        })()}
      {b.over > 0 && !parked && (
        <span
          aria-hidden
          data-testid={testid("over")}
          className="absolute rounded-e-sm"
          style={{
            ...barBox,
            left: b.x + b.w,
            width: b.over,
            background: c(t.done ? "done" : "past"),
          }}
        />
      )}
    </>
  );
}

export function GanttFull({
  tasks,
  now,
  strings,
  onClose,
  groups = GANTT_GROUPS,
}: {
  tasks: readonly EtaTask[];
  now: number;
  strings: Strings;
  onClose: () => void;
  /** The categories (gantt-groups.ts): the default table, or a config-store value. */
  groups?: readonly GanttGroupDef[];
}) {
  const statusLabels = useMemo<Record<GanttStatusKey, string>>(() => ({
    doing: strings.etaGanttStatusDoing,
    review: strings.etaGanttStatusReview,
    waiting: strings.etaGanttStatusWaiting,
    "waiting-owner": strings.etaGanttStatusWaitingOwner,
    blocked: strings.etaGanttStatusBlocked,
    done: strings.etaGanttStatusDone,
  }), [strings]);
  const [hideDone, setHideDone] = useState(readGanttHideDone);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [rowH, setRowH] = useState(ROW_H);
  const rowHRef = useRef(rowH);
  rowHRef.current = rowH;
  const plannedTasks = useMemo(
    () => (hideDone ? tasks.filter((t) => !t.done) : tasks),
    [tasks, hideDone],
  );
  const rows = useMemo(() => ganttRowsByEnd(ganttPlan(plannedTasks, now)), [plannedTasks, now]);
  /** The categories this tab has open (session UI state); folded is the default. */
  const groupsOpen = useUi(ganttGroupsUi(), (s) => s.open);
  const lines = useMemo(
    () => ganttLines(rows, groups, groupsOpen, (g) => groupName(g, strings), now),
    [rows, groups, groupsOpen, strings, now],
  );
  /** Each line's height and top (px from the first line): a folded parent with many lanes is taller. */
  const geo = useMemo(() => {
    const hs = lines.map((l) => lineH(l, rowH));
    const tops: number[] = [];
    let y = 0;
    for (const h of hs) {
      tops.push(y);
      y += h + ROW_GAP;
    }
    return { hs, tops, offsets: [...tops, y], total: y };
  }, [lines, rowH]);
  const linesRef = useRef({ lines, geo, groups });
  const layoutRef = useRef({ rowH, groupsOpen });
  linesRef.current = { lines, geo, groups };
  layoutRef.current = { rowH, groupsOpen };
  const scale = useUi(ganttPrefs(), (s) => s.scale);
  /** This device's zoom overrides (ui-store.ts ganttPrefs), else the defaults. */
  const fitP = useUi(ganttPrefs(), (s) => s.fitPercentile);
  const fitW = useUi(ganttPrefs(), (s) => s.fitWidth);
  const fitRef = useRef({ p: fitP, w: fitW });
  fitRef.current = { p: fitP, w: fitW };
  const scroller = useRef<HTMLDivElement | null>(null);
  /** The view as the handlers last left it (several events may come before a render). */
  const view = useRef<{ axis: GanttAxis; scrollLeft: number; w: number } | null>(null);
  /** A scrollLeft to apply once the content has its new width. */
  const pending = useRef<number | null>(null);
  /** A scrollTop to apply with it (open: the focus row centred). */
  const pendingTop = useRef<number | null>(null);
  /** Re-evaluate a pinch anchor after React commits new category/row geometry. */
  const pendingPinchTop = useRef<{
    anchor: Omit<Parameters<typeof pinchScrollTop>[0], "total1">;
    rowH: number;
    open: readonly string[];
  } | null>(null);
  /** The view's height: the blank space at the head and tail of the rows is a share of it. */
  const [viewH, setViewH] = useState(0);
  const [axis, setAxis] = useState<GanttAxis | null>(null);
  const [scrollX, setScrollX] = useState(0);
  const [scrollY, setScrollY] = useState(0);
  const [w, setW] = useState(0);
  const [charPx, setCharPx] = useState(CHAR_PX);
  /** The tapped tick's change id: its group is shown, its ticks marked on every row. */
  const [sel, setSel] = useState<string | null>(null);
  const [segment, setSegment] = useState<{ task: EtaTask; seg: TaskStateSegment } | null>(null);
  const selectSegment = useCallback((info: { task: EtaTask; seg: TaskStateSegment } | null) => {
    setSel(null);
    setSegment(info);
  }, []);
  const group = useMemo(
    () =>
      sel ? tickGroup(rows.map((r) => ({ ...r, title: splitTitle(r.title).name })), sel) : null,
    [rows, sel],
  );
  const noteOpen = useRef(false);
  noteOpen.current = Boolean(sel || segment);

  const commit = useCallback((next: { axis: GanttAxis; scrollLeft: number }) => {
    const v = view.current;
    if (!v) return;
    view.current = { ...v, ...next };
    setScrollX(next.scrollLeft);
    const el = scroller.current;
    if (next.axis === v.axis && el) {
      // The same axis (the log one going back to Now): the content keeps its width, scroll now.
      el.scrollLeft = next.scrollLeft;
      return;
    }
    pending.current = next.scrollLeft;
    setAxis(next.axis);
  }, []);

  // Open (and on a switch of axis): measure, and go to the home view.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const nowRef = useRef(now);
  nowRef.current = now;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  /** Now centred, the focus row centred, zoomed to fit (gantt-view.ts homeView). */
  const home = useCallback((el: HTMLDivElement) => {
    pendingPinchTop.current = null;
    const width = el.clientWidth;
    const rs = rowsRef.current;
    const t = nowRef.current;
    const focus = focusRow(rs, t);
    // The line that holds it: its own (an open category), else its folded parent.
    const { lines: ls, geo: g } = linesRef.current;
    const fl = focus >= 0 ? lineOf(ls, rs[focus]!.id) : -1;
    const { p, w: share } = fitRef.current;
    const first = homeView(
      scaleRef.current,
      fitSpan(rs, focus, p),
      t,
      width,
      rowsRange(rs, t),
      share,
    );
    pendingTop.current = centreRowTop({
      i: fl,
      viewH: el.clientHeight,
      axisH: AXIS_H,
      headSpace: Math.round(GANTT_END_SPACE * el.clientHeight),
      rowH: g.hs[fl] ?? rowHRef.current,
      rowGap: ROW_GAP,
      before: g.tops[fl],
    });
    return first;
  }, []);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const width = el.clientWidth;
    const first = home(el);
    view.current = { ...first, w: width };
    pending.current = first.scrollLeft;
    setW(width);
    setViewH(el.clientHeight);
    setCharPx(charPxOf(el));
    setAxis(first.axis);
    setScrollX(first.scrollLeft);
    const ro = new ResizeObserver(() => {
      setViewH(el.clientHeight);
      const v = view.current;
      if (!v || el.clientWidth === v.w) return;
      view.current = { ...v, w: el.clientWidth };
      setW(el.clientWidth);
      commit(scaleExtend(v.axis, el.scrollLeft, el.clientWidth));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [commit, scale, home]);

  // The content has its width/height: scroll to where the view should be.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !axis) return;
    if (pending.current !== null) {
      el.scrollLeft = pending.current;
      pending.current = null;
    }
    if (pendingTop.current !== null) {
      el.scrollTop = pendingTop.current;
      pendingTop.current = null;
    }
    const pinchTop = pendingPinchTop.current;
    if (pinchTop && pinchTop.rowH === rowH &&
      pinchTop.open.length === groupsOpen.length &&
      pinchTop.open.every((id, i) => id === groupsOpen[i])) {
      el.scrollTop = pinchScrollTop({ ...pinchTop.anchor, total1: geo.total });
      pendingPinchTop.current = null;
    }
    setScrollY(el.scrollTop);
  }, [axis, viewH, geo, rowH, groupsOpen]);

  const onScroll = useCallback(() => {
    const el = scroller.current;
    const v = view.current;
    if (!el || !v || pending.current !== null) return;
    setScrollY(el.scrollTop);
    v.scrollLeft = el.scrollLeft;
    setScrollX(el.scrollLeft);
    const next = scaleExtend(v.axis, el.scrollLeft, v.w);
    if (next.axis !== v.axis) commit(next);
  }, [commit]);

  /**
   * Zoom by `factor` about clientX, then pan by dx (a pinch's midpoint
   * moving): the time under the fingers stays under them.
   */
  const zoom = useCallback(
    (clientX: number, factor: number, dx = 0) => {
      const el = scroller.current;
      const v = view.current;
      if (!el || !v) return;
      const anchor = clientX - el.getBoundingClientRect().left;
      const from = pending.current ?? el.scrollLeft;
      const next = scaleZoom(v.axis, from, v.w, anchor, factor, nowRef.current);
      if (next.axis !== v.axis || dx) commit({ ...next, scrollLeft: next.scrollLeft + dx });
    },
    [commit],
  );

  // Pinch zooms the time scale, never the page (only here); ctrl+wheel is a trackpad's pinch.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    /** The pinch under way: its start (t0 under cx, rowH0/top0/open0 under cy) and where the fingers are now. */
    let pinch: {
      from: ReturnType<typeof pinchStart>;
      p0: ReturnType<typeof pinchOf>;
      anchorY0: number;
      top0: number;
      rowH0: number;
      total0: number;
      open0: readonly string[];
      targetGroup: string | null;
      now: ReturnType<typeof pinchOf>;
      locked: PinchDirection;
    } | null = null;
    let gesture = 1;
    /** Two fingers are down: iOS's gesture events then only stop the page zoom (no second zoom). */
    let touching = false;
    // One zoom step a frame: the steps between frames multiply, the pans add.
    let step: { cx: number; factor: number; dx: number; dy: number } | null = null;
    let frame = 0;
    /** Double-tap-and-drag (touch/pen): the machine, its zoom's start and where the pointer is now. */
    let tap: DbltapState = DBLTAP_IDLE;
    let drag: { from: ReturnType<typeof pinchStart>; factor: number; x: number } | null = null;
    /** The release after a drag zoom: its click (if the browser sends one) is not a tap. */
    let eatClick = false;
    let disarm = 0;
    /** A client x/y as px from the view's left/top edge (the scroller's own box). */
    const viewX = (clientX: number) => clientX - el.getBoundingClientRect().left - el.clientLeft;
    const viewY = (clientY: number) => clientY - el.getBoundingClientRect().top - el.clientTop;
    const flush = () => {
      frame = 0;
      if (drag) {
        const v = view.current;
        if (v) commit(pinchView(drag.from, drag.factor, viewX(drag.x), v.w, nowRef.current));
        return;
      }
      if (pinch) {
        // Absolute from the pinch's start: horizontal pinch zooms time (t0 back
        // under cx), vertical pinch zooms row height + expands/collapses
        // categories (rgui semantic zoom, row under cy0 back under cy).
        const p = pinch.now;
        const v = view.current;
        const { dir, fx, fy } = pinchFactors(pinch.p0, p, pinch.locked);
        pinch.locked = dir;
        if (v) {
          commit(pinchView(pinch.from, fx, viewX(p.cx), v.w, nowRef.current));
        }
        const allGroups = linesRef.current.groups.map((g) => g.id);
        const nextOpen = pinchOpenGroups({
          open0: pinch.open0,
          targetGroup: pinch.targetGroup,
          allGroups,
          fy,
        });
        const curOpen = ganttGroupsUi().getState().open;
        const groupsChanged =
          nextOpen.length !== curOpen.length ||
          nextOpen.some((id, idx) => id !== curOpen[idx]);
        const nextRowH = pinchRowHeight(pinch.rowH0, fy);
        const originY = AXIS_H + ROW_GAP + Math.round(GANTT_END_SPACE * el.clientHeight);
        const anchor = {
          top0: pinch.top0,
          anchorY0: pinch.anchorY0,
          anchorY: viewY(p.cy),
          originY,
          total0: pinch.total0,
        };
        const rendered = layoutRef.current;
        const needsLayout = nextRowH !== rendered.rowH ||
          nextOpen.length !== rendered.groupsOpen.length ||
          nextOpen.some((id, idx) => id !== rendered.groupsOpen[idx]);
        if (needsLayout) {
          pendingPinchTop.current = { anchor, rowH: nextRowH, open: nextOpen };
        } else {
          pendingPinchTop.current = null;
          el.scrollTop = pinchScrollTop({ ...anchor, total1: linesRef.current.geo.total });
        }
        // Set the anchor before scheduling React; disclosure may change geometry
        // even when rowH is already at its minimum or maximum.
        if (groupsChanged) ganttGroupsUi().setState({ open: nextOpen });
        if (nextRowH !== rowHRef.current) {
          rowHRef.current = nextRowH;
          setRowH(nextRowH);
        }
        return;
      }
      const s = step;
      step = null;
      if (!s) return;
      zoom(s.cx, s.factor, s.dx);
      if (s.dy) el.scrollTop += s.dy;
    };
    const queue = (cx: number, factor: number, dx = 0, dy = 0) => {
      step = step
        ? { cx, factor: step.factor * factor, dx: step.dx + dx, dy: step.dy + dy }
        : { cx, factor, dx, dy };
      frame ||= requestAnimationFrame(flush);
    };
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      queue(e.clientX, wheelFactor(e.deltaY));
    };
    const begin = (touches: TouchList) => {
      const v = view.current;
      if (!v) return;
      const p = pinchOf(touches);
      const left = pending.current ?? el.scrollLeft;
      const top = pendingTop.current ?? el.scrollTop;
      const anchorY0 = viewY(p.cy);
      const originY = AXIS_H + ROW_GAP + Math.round(GANTT_END_SPACE * el.clientHeight);
      const { lines: ls, geo: g } = linesRef.current;
      pinch = {
        from: pinchStart(v.axis, left, viewX(p.cx), nowRef.current),
        p0: p,
        anchorY0,
        top0: top,
        rowH0: rowHRef.current,
        total0: g.total,
        open0: ganttGroupsUi().getState().open,
        targetGroup: pinchGroupAt(ls, g, top + anchorY0 - originY),
        now: p,
        locked: "none",
      };
    };
    const start = (e: TouchEvent) => {
      touching = e.touches.length >= 2;
      if (e.touches.length === 2) begin(e.touches);
      else pinch = null;
      // Two fingers: no native pan or page zoom from here on.
      if (touching) e.preventDefault();
    };
    const move = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      e.preventDefault();
      if (!pinch) begin(e.touches);
      if (!pinch) return;
      pinch.now = pinchOf(e.touches);
      frame ||= requestAnimationFrame(flush);
    };
    const end = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        // The last move still waiting for its frame lands first, then the pinch ends.
        if (frame && pinch) {
          cancelAnimationFrame(frame);
          flush();
        }
        pinch = null;
        touching = false;
      }
    };
    // Double-tap, then drag: the browser must not pan that second pointer, so
    // touch-action goes to none only while a second down would arm it (no
    // delay for a single tap, a single drag still pans natively).
    const hold = () => {
      el.style.touchAction = dbltapHolds(tap, performance.now()) ? "none" : PAN;
    };
    const apply = (r: DbltapStep) => {
      tap = r.state;
      const o = r.out;
      if (o?.type === "start") {
        const v = view.current;
        if (v)
          drag = {
            from: pinchStart(v.axis, pending.current ?? el.scrollLeft, viewX(o.x), nowRef.current),
            factor: 1,
            x: o.x,
          };
      } else if (o?.type === "zoom" && drag) {
        drag.factor = o.factor;
        drag.x = o.x;
        frame ||= requestAnimationFrame(flush);
      } else if (o?.type === "end") {
        // The last move waiting for its frame lands first.
        if (frame && drag) {
          cancelAnimationFrame(frame);
          flush();
        }
        drag = null;
        eatClick = true;
      }
      hold();
      clearTimeout(disarm);
      // Armed but no second down in time: give the browser its pan back.
      if (tap.kind === "armed") disarm = window.setTimeout(hold, DBLTAP.gapMs + 1);
    };
    const pt = (e: PointerEvent): DbltapPointer => ({
      id: e.pointerId,
      type: e.pointerType,
      x: e.clientX,
      y: e.clientY,
      t: e.timeStamp,
    });
    const pDown = (e: PointerEvent) => {
      eatClick = false;
      apply(dbltapDown(tap, pt(e)));
    };
    const pMove = (e: PointerEvent) => {
      if (tap.kind === "idle" || tap.kind === "armed") return;
      apply(dbltapMove(tap, pt(e)));
    };
    const pUp = (e: PointerEvent) => apply(dbltapUp(tap, pt(e)));
    const pCancel = () => apply(dbltapCancel(tap));
    const click = (e: MouseEvent) => {
      if (!eatClick) return;
      eatClick = false;
      e.preventDefault();
      e.stopPropagation();
    };
    // iOS before touch-action took hold: a live drag zoom never scrolls.
    const tMove = (e: TouchEvent) => {
      if (tap.kind === "zoom" && e.touches.length === 1) e.preventDefault();
    };
    // Safari's own pinch: a Mac trackpad's zoom; on iPhone it fires with the
    // touches above, so it only keeps the page from zooming.
    const gStart = (e: Event) => {
      e.preventDefault();
      gesture = 1;
    };
    const gChange = (e: Event) => {
      e.preventDefault();
      const g = e as Event & { scale: number; clientX: number };
      if (!touching && g.scale > 0) queue(g.clientX, g.scale / gesture);
      gesture = g.scale;
    };
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("touchstart", start, { passive: false });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", end);
    el.addEventListener("gesturestart", gStart);
    el.addEventListener("gesturechange", gChange);
    el.addEventListener("pointerdown", pDown);
    el.addEventListener("pointermove", pMove);
    el.addEventListener("pointerup", pUp);
    el.addEventListener("pointercancel", pCancel);
    el.addEventListener("click", click, true);
    el.addEventListener("touchmove", tMove, { passive: false });
    return () => {
      el.removeEventListener("pointerdown", pDown);
      el.removeEventListener("pointermove", pMove);
      el.removeEventListener("pointerup", pUp);
      el.removeEventListener("pointercancel", pCancel);
      el.removeEventListener("click", click, true);
      el.removeEventListener("touchmove", tMove);
      clearTimeout(disarm);
      el.style.touchAction = PAN;
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", end);
      el.removeEventListener("gesturestart", gStart);
      el.removeEventListener("gesturechange", gChange);
      cancelAnimationFrame(frame);
    };
  }, [zoom]);

  // Escape closes this view only (the chat behind it stays as it is).
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      // A tick's note open: Escape closes it first.
      if (noteOpen.current) {
        setSel(null);
        setSegment(null);
      }
      else close.current();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);
  const closeBtn = useRef<HTMLButtonElement | null>(null);
  useEffect(() => closeBtn.current?.focus({ preventScroll: true }), []);

  // Now: back to the home view (Now centred, the focus row centred, the fitted zoom).
  const toNow = () => {
    const el = scroller.current;
    if (!el || !view.current) return;
    nowRef.current = Date.now();
    commit(home(el));
    // The same axis scrolled at once in commit; a new one sets the top in the layout effect.
    if (pending.current === null && pendingTop.current !== null) {
      el.scrollTop = pendingTop.current;
      pendingTop.current = null;
    }
  };
  const setScale = (s: GanttScale) => ganttPrefs().setState({ scale: s });
  /** An off-screen arrow's tap: scroll so that bar is in view (at once under reduced motion). */
  const reveal = (bar: { x: number; w: number }) => {
    const el = scroller.current;
    if (!el) return;
    const left = revealScrollLeft(bar, { width: el.clientWidth }, el.scrollWidth);
    el.scrollTo({ left, behavior: reducedMotion() ? "auto" : "smooth" });
  };
  /** The arrow for a row whose bar is past an edge of the view, if it is. */
  const offArrow = (bar: { x: number; w: number }, title: string, h: number) => {
    const side = offScreenSide(bar, { left: scrollX, width: w });
    if (!side) return null;
    const label = (side === "earlier" ? strings.etaGanttToEarlier : strings.etaGanttToLater).replace(
      "{task}",
      title,
    );
    return (
      <OffArrow
        side={side}
        label={label}
        h={h}
        onReveal={() => reveal(bar)}
      />
    );
  };

  /** ▸/▾: a category's children as their own rows, or folded onto its one row. */
  const toggle = (id: string) =>
    ganttGroupsUi().setState((s) => ({ open: toggleOpen(s.open, id) }));
  /** The child a tapped slice opened: its row is centred and marked a moment. */
  const [picked, setPicked] = useState<string | null>(null);
  const revealRef = useRef<string | null>(null);
  const openChild = (group: string, id: string) => {
    const ui = ganttGroupsUi();
    if (!ui.getState().open.includes(group)) ui.setState((s) => ({ open: [...s.open, group] }));
    revealRef.current = id;
    setPicked(id);
  };
  useLayoutEffect(() => {
    const id = revealRef.current;
    const el = scroller.current;
    if (!id || !el) return;
    const i = lineOf(lines, id);
    if (i < 0 || lines[i]!.kind !== "task") return;
    revealRef.current = null;
    el.scrollTop = centreRowTop({
      i,
      viewH: el.clientHeight,
      axisH: AXIS_H,
      headSpace: Math.round(GANTT_END_SPACE * el.clientHeight),
      rowH: geo.hs[i]!,
      rowGap: ROW_GAP,
      before: geo.tops[i],
    });
  }, [lines, geo]);
  useEffect(() => {
    if (!picked) return;
    const t = setTimeout(() => setPicked(null), PICKED_MS);
    return () => clearTimeout(t);
  }, [picked]);

  const width = axis ? scaleWidth(axis) : 0;
  const ticks = axis ? scaleTicks(axis, scrollX, w, now, charPx, strings.etaGanttNow) : [];
  const nowX = axis ? scaleX(axis, now, now) : 0;
  /** Blank space at the head and the tail of the rows (GANTT_END_SPACE of the view). */
  const endSpace = Math.round(GANTT_END_SPACE * viewH);
  const bodyH = geo.total + 2 * endSpace;
  const rowOrigin = AXIS_H + ROW_GAP + endSpace;
  const visibleRows = windowRows(lines.length, geo.offsets, Math.max(0, scrollY + AXIS_H - rowOrigin), Math.max(0, viewH - AXIS_H));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={strings.etaList}
      data-testid="debug-chat-gantt"
      className="fixed inset-0 flex flex-col fs-12"
      style={{
        zIndex: "var(--lk-z-chat-modal, 90)",
        background: c("track"),
        color: c("text"),
        colorScheme: "light dark",
        paddingTop: "env(safe-area-inset-top)",
        paddingBottom: "env(safe-area-inset-bottom)",
        paddingLeft: "env(safe-area-inset-left)",
        paddingRight: "env(safe-area-inset-right)",
      }}
    >
      <style>{LIVE_CSS + TAIL_CSS}</style>
      <header
        className="flex shrink-0 items-center gap-2 px-3 py-1.5"
        style={{ borderBottom: `1px solid ${c("grid")}` }}
      >
        <h2 className="m-0 min-w-0 flex-1 truncate fs-12 font-semibold">{strings.etaList}</h2>
        {/* The time axis: logarithmic (default) or linear; this device remembers. */}
        <div
          role="group"
          aria-label={strings.etaGanttScale}
          data-testid="debug-chat-gantt-scale"
          data-scale={scale}
          className="flex shrink-0 overflow-hidden rounded"
          style={{ border: `1px solid ${c("grid")}` }}
        >
          {(
            [
              ["linear", strings.etaGanttLinear],
              ["log", strings.etaGanttLog],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              data-testid={`debug-chat-gantt-scale-${k}`}
              aria-pressed={scale === k}
              onClick={() => setScale(k)}
              className="tap-40 px-2 py-1"
              style={{
                border: 0,
                color: c("text"),
                fontWeight: scale === k ? 600 : 400,
                background: scale === k ? c("bar") : "transparent",
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          data-testid="debug-chat-gantt-now-btn"
          onClick={toNow}
          className="tap-40 rounded px-2 py-1 font-semibold"
          style={{ color: c("late"), border: `1px solid ${c("late")}`, background: "transparent" }}
        >
          {strings.etaGanttNow}
        </button>
        <button
          type="button"
          data-testid="debug-chat-gantt-settings-btn"
          aria-label={strings.etaGanttSettings}
          title={strings.etaGanttSettings}
          aria-expanded={settingsOpen}
          onClick={() => setSettingsOpen((o) => !o)}
          className="tap-40 rounded px-2 py-1"
          style={{
            color: c("text"),
            background: settingsOpen ? c("bar") : "transparent",
            border: 0,
          }}
        >
          <Icon name="gearSix" />
        </button>
        <button
          ref={closeBtn}
          type="button"
          data-testid="debug-chat-gantt-close"
          aria-label={strings.etaGanttClose}
          title={strings.etaGanttClose}
          onClick={onClose}
          className="tap-40 rounded px-2 py-1"
          style={{ color: c("text"), background: "transparent", border: 0 }}
        >
          ✕
        </button>
      </header>
      {settingsOpen && (
        <section
          role="region"
          aria-label={strings.etaGanttSettings}
          data-testid="debug-chat-gantt-settings-panel"
          className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-3 py-2 fs-11"
          style={{
            background: c("bar"),
            borderBottom: `1px solid ${c("grid")}`,
          }}
        >
          <span className="font-medium">{strings.etaGanttHideDone}</span>
          <div
            role="group"
            aria-label={strings.etaGanttHideDone}
            data-testid="debug-chat-gantt-hide-done-toggle"
            className="flex shrink-0 overflow-hidden rounded"
            style={{ border: `1px solid ${c("grid")}` }}
          >
            {(
              [
                [true, strings.etaGanttHide],
                [false, strings.etaGanttShow],
              ] as const
            ).map(([val, label]) => (
              <button
                key={String(val)}
                type="button"
                data-testid={`debug-chat-gantt-hide-done-${val ? "true" : "false"}`}
                aria-pressed={hideDone === val}
                onClick={() => {
                  setHideDone(val);
                  writeGanttHideDone(val);
                }}
                className="tap-40 px-2.5 py-1"
                style={{
                  border: 0,
                  color: c("text"),
                  fontWeight: hideDone === val ? 600 : 400,
                  background: hideDone === val ? c("track") : "transparent",
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <div
            data-testid="debug-chat-gantt-state-legend"
            className="flex w-full flex-wrap items-center gap-2 pt-1 border-t"
            style={{ borderColor: c("grid") }}
          >
            {GANTT_STATUS_KEYS.map((k) => (
              <span
                key={k}
                data-testid={`debug-chat-gantt-legend-${k}`}
                className="inline-flex items-center gap-1.5 fs-10"
                style={{ color: c("muted") }}
              >
                <span
                  aria-hidden
                  className="inline-block rounded-xs"
                  style={{
                    width: 10,
                    height: 10,
                    background: `light-dark(${GANTT_STATUS_COLORS[k].light}, ${GANTT_STATUS_COLORS[k].dark})`,
                  }}
                />
                {statusLabels[k]}
              </span>
            ))}
          </div>
        </section>
      )}
      {/* What the marks mean: the underline is the reported progress, the red line now. */}
      <p
        data-testid="debug-chat-gantt-legend"
        className="m-0 shrink-0 px-3 py-0.5 fs-10"
        style={{ color: c("muted"), borderBottom: `1px solid ${c("grid")}` }}
      >
        {strings.etaGanttLegend} · {strings.etaGanttLegendTicks}
      </p>
      <div
        ref={scroller}
        data-testid="debug-chat-gantt-scroll"
        dir="ltr"
        onScroll={onScroll}
        className="min-h-0 flex-1"
        style={{ overflow: "auto", overscrollBehavior: "contain", touchAction: PAN }}
      >
        <div
          data-testid="debug-chat-gantt-content"
          data-scale={scale}
          data-row-h={rowH}
          data-rows-height={geo.total}
          data-line-count={lines.length}
          style={{ position: "relative", width: Math.max(width, w), minHeight: AXIS_H + bodyH }}
        >
          {/* The axis: sticky at the top while the rows scroll under it. */}
          <div
            data-testid="debug-chat-gantt-axis"
            aria-hidden
            style={{
              position: "sticky",
              top: 0,
              zIndex: 3,
              height: AXIS_H,
              background: c("track"),
              borderBottom: `1px solid ${c("grid")}`,
            }}
          >
            {ticks.map((t) => (
              <span
                key={t.t}
                data-testid={t.now ? "debug-chat-gantt-now-label" : "debug-chat-gantt-tick"}
                className="absolute top-0 whitespace-nowrap tabular-nums"
                style={{
                  left: t.x,
                  transform: "translateX(-50%)",
                  lineHeight: `${AXIS_H}px`,
                  color: t.now ? c("late") : c("muted"),
                  fontWeight: t.now ? 700 : 400,
                }}
              >
                {t.now ? strings.etaGanttNow : t.label}
              </span>
            ))}
            {/* Now, labelled even between ticks. */}
            {!ticks.some((t) => t.now) && axis && (
              <span
                data-testid="debug-chat-gantt-now-label"
                className="absolute top-0 font-bold"
                style={{
                  left: nowX,
                  transform: "translateX(-50%)",
                  lineHeight: `${AXIS_H}px`,
                  color: c("late"),
                }}
              >
                {strings.etaGanttNow}
              </span>
            )}
          </div>
          {/* The grid and the red Now line, under the see-through bars. */}
          <div aria-hidden style={{ position: "absolute", left: 0, right: 0, top: AXIS_H, bottom: 0 }}>
            {ticks.map((t) =>
              t.now ? null : (
                <span
                  key={t.t}
                  className="absolute inset-y-0"
                  style={{ left: t.x, width: 1, background: c("grid") }}
                />
              ),
            )}
            {axis && (
              <span
                data-testid="debug-chat-gantt-now"
                className="absolute inset-y-0"
                style={{ left: nowX - 1, width: 2, background: c("late") }}
              />
            )}
          </div>
          <ul
            data-testid="debug-chat-gantt-rows"
            className="relative m-0 list-none p-0"
            data-window-start={visibleRows.start}
            data-window-end={visibleRows.end}
            style={{ height: bodyH + ROW_GAP }}
          >
            {axis &&
              lines.slice(visibleRows.start, visibleRows.end).map((l, wi) => {
                const li = wi + visibleRows.start;
                const h = geo.hs[li]!;
                if (l.kind === "task") {
                  const t = l.task;
                  const on = picked === t.id;
                  const tb = ganttBar(t, axis, now);
                  const tBar = { x: tb.x, w: tb.w + (isParked(t) ? 0 : tb.over) };
                  const tOff = offScreenSide(tBar, { left: scrollX, width: w });
                  return (
                    <li
                      key={l.key}
                      data-testid="debug-chat-gantt-row"
                      data-id={t.id}
                      aria-setsize={lines.length}
                      aria-posinset={li + 1}
                      data-state={stateOf(t, now)}
                      data-group={l.group ?? undefined}
                      data-picked={on || undefined}
                      className="relative flex items-center"
                      style={{
                        position: "absolute", left: 0, right: 0,
                        top: ROW_GAP + endSpace + geo.tops[li]!,
                        height: h,
                        ...(on ? { outline: `2px solid ${c("muted")}`, outlineOffset: -2 } : {}),
                      }}
                    >
                      {barMarks(t, axis, now, nowX, 0, h, "row", statusLabels, selectSegment)}
                      {offArrow(tBar, splitTitle(t.title).name, h)}
                      {(t.ticks ?? []).map((ev, i) => {
                        // The estimate's history: a short tick per event; one action's line up.
                        const x = ganttTickX(ev.at, axis, now);
                        if (x === null) return null;
                        const sel1 = ev.changeId === sel;
                        return (
                          <button
                            key={`${ev.changeId}:${i}`}
                            type="button"
                            data-testid="debug-chat-gantt-eta-tick"
                            data-kind={ev.kind}
                            data-change={ev.changeId}
                            data-selected={sel1 || undefined}
                            aria-label={`${Math.abs(ev.at - now) < 30_000 ? strings.etaGanttNow : axisLabel(ev.at - now)} · ${ev.by}`}
                            aria-pressed={sel1}
                            onClick={() => {
                              setSegment(null);
                              setSel(sel1 ? null : ev.changeId);
                            }}
                            className="absolute p-0"
                            style={{
                              left: x - TICK_HIT / 2,
                              top: 0,
                              width: TICK_HIT,
                              height: h - UNDERLINE_GAP,
                              zIndex: 2,
                              border: 0,
                              background: "transparent",
                              cursor: "pointer",
                            }}
                          >
                            <span
                              aria-hidden
                              className="absolute"
                              style={{
                                left: (TICK_HIT - TICK_W) / 2,
                                top: 0,
                                width: sel1 ? TICK_W + 1 : TICK_W,
                                height: sel1 ? h - UNDERLINE_GAP : TICK_H[ev.kind],
                                background:
                                  ev.kind === "status"
                                    ? `repeating-linear-gradient(180deg, ${c(sel1 ? "text" : "tick")} 0 3px, transparent 3px 5px)`
                                    : c(sel1 ? "text" : "tick"),
                              }}
                            />
                          </button>
                        );
                      })}
                      {/* The name: pinned at the left of what is visible, over the bar; a child indented. */}
                      <span
                        data-testid="debug-chat-gantt-name"
                        title={t.title}
                        className="flex min-w-0 items-baseline gap-1.5 px-2"
                        style={{
                          position: "sticky",
                          // Clear of the ◀ when the bar is past the left edge.
                          left: tOff === "earlier" ? OFF_ARROW_W : 0,
                          zIndex: 1,
                          maxWidth: "min(36rem, calc(100vw - 1rem))",
                          ...(l.group ? { paddingInlineStart: CHILD_INDENT } : {}),

                        }}
                      >
                        <TaskName t={t} strings={strings} />
                        <TaskTime t={t} now={now} strings={strings} />
                      </span>
                    </li>
                  );
                }
                // A parent: its children's bars on its one row (folded), or its own roll-up (open).
                const p = l.task;
                const span = ganttBar(p, axis, now);
                const name = p.title;
                const pBar = { x: span.x, w: span.w + span.over };
                const pOff = offScreenSide(pBar, { left: scrollX, width: w });
                const openAt = l.children.reduce(
                  (m, x) => (x.done ? m : Math.max(m, x.at)),
                  -Infinity,
                );
                return (
                  <li
                    key={l.key}
                    data-testid="debug-chat-gantt-group"
                    data-id={l.def.id}
                    aria-setsize={lines.length}
                    aria-posinset={li + 1}
                    data-state={stateOf(p, now)}
                    data-open={l.open}
                    data-lanes={l.lanes}
                    data-count={l.children.length}
                    className="relative flex items-center"
                    style={{ position: "absolute", left: 0, right: 0, top: ROW_GAP + endSpace + geo.tops[li]!, height: h }}
                  >
                    {/* The parent's span: from its earliest start to its latest end. */}
                    <span
                      aria-hidden
                      data-testid="debug-chat-gantt-span"
                      className="absolute rounded-sm"
                      style={{
                        top: 0,
                        bottom: 0,
                        left: span.x,
                        width: Math.max(3, span.w + span.over),
                        outline: `1px solid ${c("grid")}`,
                        outlineOffset: -1,
                      }}
                    />
                    {offArrow(pBar, name, h)}
                    {l.open
                      ? barMarks(p, axis, now, nowX, 0, h, "row", statusLabels, selectSegment)
                      : l.children.map((x, i) => {
                          const lb = laneBox(l.lane[i]!, l.lanes, h);
                          // A folded category may itself be taller than the view.
                          // Keep its geometry, but only mount visible child lanes.
                          const laneTop = rowOrigin + geo.tops[li]! + lb.top;
                          if (laneTop + lb.h < scrollY + AXIS_H - rowH || laneTop > scrollY + viewH + rowH) return null;
                          const b = ganttBar(x, axis, now);
                          const mark = parkMark(x);
                          const { name: xn } = splitTitle(x.title);
                          return (
                            <Fragment key={x.id}>
                              {barMarks(x, axis, now, nowX, lb.top, lb.h, "slice", statusLabels, selectSegment)}
                              {/* A tap on a slice opens its category and centres that task's row. */}
                              <button
                                type="button"
                                data-testid="debug-chat-gantt-slice"
                                data-id={x.id}
                                data-lane={l.lane[i]}
                                data-state={stateOf(x, now)}
                                aria-label={`${xn} · ${x.done ? strings.etaDone : etaLabel(x, now)}`}
                                title={x.title}
                                onClick={(e) => {
                                  // This hit layer covers the thin visual state segments.
                                  // Keep slice disclosure and expose the phase tapped underneath.
                                  const atX = e.clientX - e.currentTarget.getBoundingClientRect().left + b.x;
                                  const seg = barStateSegments(x, axis, now, statusLabels).find(
                                    (s) => atX >= s.x && atX < s.x + s.w,
                                  );
                                  if (seg && !x.queued) selectSegment({ task: x, seg });
                                  openChild(l.def.id, x.id);
                                }}
                                className="absolute p-0"
                                style={{
                                  left: b.x,
                                  top: lb.top,
                                  width: Math.max(SLICE_MIN_HIT, b.w + (isParked(x) ? 0 : b.over)),
                                  height: lb.h,
                                  zIndex: 2,
                                  border: 0,
                                  background: "transparent",
                                  cursor: "pointer",
                                }}
                              >
                                {mark && (
                                  // Waits for the owner: the red "!" ("?" for a decision) at the slice's start.
                                  <span
                                    aria-hidden
                                    data-testid="debug-chat-gantt-slice-mark"
                                    className="absolute font-bold leading-none"
                                    style={{
                                      left: 1,
                                      top: "50%",
                                      transform: "translateY(-50%)",
                                      fontSize: Math.max(8, Math.min(11, lb.h)),
                                      color: c("late"),
                                    }}
                                  >
                                    {mark}
                                  </span>
                                )}
                              </button>
                            </Fragment>
                          );
                        })}
                    <span
                      data-testid="debug-chat-gantt-name"
                      title={name}
                      className="flex min-w-0 items-center gap-1 pe-2"
                      style={{
                        position: "sticky",
                        left: pOff === "earlier" ? OFF_ARROW_W : 0,
                        zIndex: 3,
                        maxWidth: "min(36rem, calc(100vw - 1rem))",
                        borderRadius: 4,
                        ...(l.open ? {} : { background: c("chip") }),

                      }}
                    >
                      <button
                        type="button"
                        data-testid="debug-chat-gantt-toggle"
                        aria-expanded={l.open}
                        aria-label={strings.etaGroupToggle.replace("{group}", name)}
                        title={strings.etaGroupToggle.replace("{group}", name)}
                        onClick={() => toggle(l.def.id)}
                        className="tap-40 shrink-0 rounded p-0 leading-none"
                        style={{
                          width: TOGGLE_W,
                          height: Math.min(h, rowH) - 4,
                          border: 0,
                          background: "transparent",
                          color: c("text"),
                          cursor: "pointer",
                        }}
                      >
                        <Disclosure open={l.open} size={12} />
                      </button>
                      <span dir="auto" className="min-w-0 truncate">
                        {l.mark && (
                          <span
                            role="img"
                            aria-label={strings.etaWaitingYou}
                            title={strings.etaWaitingYou}
                            data-testid="debug-chat-gantt-mark"
                            className="me-1 font-bold"
                            style={{ color: c("late") }}
                          >
                            {l.mark}
                          </span>
                        )}
                        <span className="font-semibold">{name}</span>
                        <span style={{ color: c("muted") }}> ×{l.children.length}</span>
                      </span>
                      <span
                        data-testid="debug-chat-gantt-time"
                        data-late={(!p.done && openAt <= now) || undefined}
                        className="shrink-0 tabular-nums"
                        style={
                          !p.done && isLate(openAt - now)
                            ? { color: c("late"), fontWeight: 600 }
                            : undefined
                        }
                      >
                        {p.done
                          ? strings.etaDone
                          : p.parked
                            ? strings.etaReminder.replace("{t}", compactTime(openAt - now))
                            : compactTime(openAt - now)}
                      </span>
                      <span
                        data-testid="debug-chat-gantt-group-pct"
                        className="shrink-0 tabular-nums"
                        style={{ color: c("muted") }}
                      >
                        {p.pct ?? 0}%
                      </span>
                    </span>
                  </li>
                );
              })}
          </ul>
        </div>
      </div>
      {(group || segment) && (
        // A tapped tick or status phase: details remain readable on touch devices.
        <div
          role="status"
          data-testid="debug-chat-gantt-tick-note"
          className="absolute flex items-start gap-2 rounded px-3 py-2 fs-12"
          style={{
            left: 8,
            right: 8,
            bottom: "calc(8px + env(safe-area-inset-bottom))",
            zIndex: 4,
            background: c("track"),
            color: c("text"),
            border: `1px solid ${c("grid")}`,
            boxShadow: "0 2px 10px oklch(0 0 0 / 0.18)",
          }}
        >
          <div className="min-w-0 flex-1">
            {segment ? (
              <>
                <div dir="auto" data-testid="debug-chat-gantt-tick-text">
                  {splitTitle(segment.task.title).name} · {statusLabels[segment.seg.status]} · {segment.seg.durationLabel}
                </div>
                <div className="tabular-nums fs-10" style={{ color: c("muted") }}>
                  <time dateTime={new Date(segment.seg.from).toISOString()}>
                    {new Date(segment.seg.from).toLocaleString()}
                  </time>
                  {" → "}
                  <time dateTime={new Date(segment.seg.to).toISOString()}>
                    {new Date(segment.seg.to).toLocaleString()}
                  </time>
                </div>
              </>
            ) : group ? (
              <>
                <div className="tabular-nums fs-10" style={{ color: c("muted") }}>
                  {Math.abs(group.at - now) < 30_000 ? strings.etaGanttNow : axisLabel(group.at - now)} · {group.by.join(", ")}
                </div>
                <div dir="auto" data-testid="debug-chat-gantt-tick-text">
                  {tickGroupText(group, {
                    earlier: strings.etaTickEarlier,
                    later: strings.etaTickLater,
                    confirmed: strings.etaTickConfirmed,
                    set: strings.etaTickSet,
                    status: strings.etaTickStatus,
                  })}
                </div>
              </>
            ) : null}
          </div>
          <button
            type="button"
            data-testid="debug-chat-gantt-tick-close"
            aria-label={strings.etaTickClose}
            title={strings.etaTickClose}
            onClick={() => {
              setSel(null);
              setSegment(null);
            }}
            className="tap-40 shrink-0 rounded px-2"
            style={{ color: c("text"), background: "transparent", border: 0 }}
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
