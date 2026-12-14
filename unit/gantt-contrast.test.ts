/**
 * The actual Gantt paint stack: a translucent status segment is a child of
 * the translucent task bar, with an optional original-plan ghost behind it.
 * Checking each colour against the panel separately misses this accumulation.
 */
import { describe, expect, it } from "bun:test";
import {
  GANTT_COLORS,
  oklchToSrgb,
  over,
  parseOklch,
  srgbLuminance,
} from "../packages/debug-chat/src/gantt-view";
import { GANTT_STATUS_COLORS, GANTT_STATUS_KEYS } from "../packages/debug-chat/src/gantt-states";

type Rgb = [number, number, number];
const contrast = (foreground: string, background: Rgb) => {
  const fg = srgbLuminance(oklchToSrgb(parseOklch(foreground)));
  const bg = srgbLuminance(background);
  return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
};

for (const theme of ["light", "dark"] as const) {
  const colors = GANTT_COLORS[theme];
  const track = oklchToSrgb(parseOklch(colors.track));
  const inks = ["text", "muted", "late"] as const;

  describe(`${theme}: composited Gantt backgrounds keep normal text at WCAG AA`, () => {
    it("keeps text readable on the panel and single-layer bar backgrounds", () => {
      for (const ink of inks)
        expect(contrast(colors[ink], track), `${ink} over track`).toBeGreaterThanOrEqual(4.5);
      for (const background of ["bar", "queued", "done", "past", "ghost"] as const) {
        const painted = over(parseOklch(colors[background]), track);
        for (const ink of inks)
          expect(
            contrast(colors[ink], painted),
            `${ink} over ${background}`,
          ).toBeGreaterThanOrEqual(4.5);
      }
    });

    for (const status of GANTT_STATUS_KEYS) {
      it(`${status}: paints the status over the task bar, not directly on the panel`, () => {
        for (const ghost of [false, true]) {
          const under = ghost ? over(parseOklch(colors.ghost), track) : track;
          // An unfinished bar can contain earlier phases; a completed bar can
          // still contain any recorded phase that preceded completion.
          for (const base of ["bar", "done"] as const) {
            const bar = over(parseOklch(colors[base]), under);
            const painted = over(parseOklch(GANTT_STATUS_COLORS[status][theme]), bar);
            for (const ink of inks)
              expect(
                contrast(colors[ink], painted),
                `${ink} over ${status} over ${base}${ghost ? " over ghost" : ""} over track`,
              ).toBeGreaterThanOrEqual(4.5);
            // Folded-category names paint their translucent chip after the
            // child slices. Slice mode has no original-plan ghost.
            if (!ghost) {
              const chip = over(parseOklch(colors.chip), painted);
              for (const ink of inks)
                expect(
                  contrast(colors[ink], chip),
                  `${ink} over chip over ${status} over ${base} over track`,
                ).toBeGreaterThanOrEqual(4.5);
            }
          }
        }
      });
    }
  });
}
