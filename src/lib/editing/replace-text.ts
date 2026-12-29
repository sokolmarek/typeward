import { diff } from "@codemirror/merge";

/**
 * The parts of `current` to change to get `target`, so that the cursor, the
 * scroll position and the comments outside them stay where they are. The limits
 * make a rewritten file fall back to coarser parts.
 */
export const changesBetween = (current: string, target: string) =>
  diff(current, target, { scanLimit: 500, timeout: 100 }).map((c) => ({
    from: c.fromA,
    to: c.toA,
    insert: target.slice(c.fromB, c.toB),
  }));
