import { expect, it } from "bun:test";
import { createSnapDwell } from "../packages/debug-chat/src/snap-dwell";
import type { SnapTarget } from "../packages/debug-chat/src/snap-targets";
const target = (id: SnapTarget["id"], x = 0): SnapTarget => ({
  id,
  zone: { x, y: 0, w: 10, h: 10 },
  result: { x, y: 0, w: 100, h: 100 },
});
function clock() {
  let next = 0;
  const jobs = new Map<number, () => void>();
  return {
    jobs,
    set(fn: () => void) {
      jobs.set(++next, fn);
      return next;
    },
    clear(id: unknown) {
      jobs.delete(id as number);
    },
    tick() {
      const tasks = [...jobs.values()];
      jobs.clear();
      tasks.forEach((f) => f());
    },
  };
}
it("zero dwell highlights immediately and only the current zone may take the drop", () => {
  const c = clock(),
    seen: any[] = [];
  const d = createSnapDwell(0, (t) => seen.push(t?.id ?? null), c),
    a = target("fullscreen"),
    b = target("dock-right");
  d.move(a);
  expect(d.ready(a)).toEqual(a);
  expect(d.ready(b)).toBeNull();
  expect(c.jobs.size).toBe(0);
  d.move(null);
  expect(d.ready(a)).toBeNull();
  expect(seen).toEqual([null, "fullscreen", null]);
});
it("a delayed zone cannot expand early, then uses refreshed geometry", () => {
  const c = clock(),
    d = createSnapDwell(500, () => {}, c),
    a = target("fullscreen"),
    updated = target("fullscreen", 8);
  d.move(a);
  expect(d.ready(a)).toBeNull();
  d.move(updated);
  expect(c.jobs.size).toBe(1);
  c.tick();
  expect(d.ready(updated)).toEqual(updated);
});
it("leaving or switching zones cancels the old timer, including a late callback", () => {
  const c = clock(),
    d = createSnapDwell(500, () => {}, c),
    a = target("fullscreen"),
    b = target("dock-right");
  d.move(a);
  const late = [...c.jobs.values()][0]!;
  d.move(null);
  late();
  expect(d.ready(a)).toBeNull();
  d.move(a);
  d.move(b);
  expect(d.ready(a)).toBeNull();
  expect(d.ready(b)).toBeNull();
  c.tick();
  expect(d.ready(b)).toEqual(b);
});
it("cancelling a drag disarms and cancels any pending callback", () => {
  const c = clock(),
    seen: any[] = [];
  const d = createSnapDwell(500, (t) => seen.push(t?.id ?? null), c),
    a = target("fullscreen");
  d.move(a);
  const late = [...c.jobs.values()][0]!;
  d.cancel();
  late();
  expect(c.jobs.size).toBe(0);
  expect(d.ready(a)).toBeNull();
  expect(seen).toEqual([null]);
});
