import type { SnapTarget } from "./snap-targets";

/** A gesture-local delay before a highlighted zone may take the drop. */
export function createSnapDwell(
  ms: number,
  changed: (target: SnapTarget | null) => void,
  clock: { set(fn: () => void, ms: number): unknown; clear(id: unknown): void } = {
    set: (fn, wait) => setTimeout(fn, wait),
    clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  },
) {
  let candidate: SnapTarget | null = null;
  let active: SnapTarget | null = null;
  let timer: unknown;
  let generation = 0;
  const clear = () => {
    generation++;
    if (timer !== undefined) clock.clear(timer);
    timer = undefined;
  };
  return {
    move(target: SnapTarget | null) {
      if (candidate?.id === target?.id) { candidate = target; return; }
      clear();
      candidate = target;
      active = null;
      changed(null);
      if (!target) return;
      if (!(ms > 0)) { active = target; changed(target); return; }
      const ticket = generation;
      timer = clock.set(() => {
        if (ticket !== generation || !candidate) return;
        timer = undefined;
        active = candidate;
        changed(candidate);
      }, ms);
    },
    ready(target: SnapTarget | null) {
      return target && active?.id === target.id && candidate?.id === target.id ? target : null;
    },
    cancel() { clear(); candidate = active = null; },
  };
}
