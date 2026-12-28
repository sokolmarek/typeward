import { createSignal } from "solid-js";
import { inBackground } from "~/lib/in-background";

/**
 * Per-file ordering for everything that writes a buffer out: explicit saves,
 * autosave, recovery snapshots, and re-reading a file that changed on disk.
 * Interleaving two of them lets one clobber the other's conflict check.
 */
const tails = new Map<string, Promise<void>>();

/**
 * Hash of the text this app last wrote to a file, kept only while more work
 * waits for the same file. A closed tab has no live base hash to update, so
 * this is how its queued save knows the disk holds our own text.
 */
const written = new Map<string, string>();

export const noteWritten = (path: string, hash: string): void => {
  if (tails.has(path)) written.set(path, hash);
};
export const lastWritten = (path: string): string | undefined => written.get(path);

/**
 * Run `work` once everything already queued for `path` is done. A failure
 * reaches the caller and never blocks what comes after it.
 */
export function queueOnFile<T>(path: string, work: () => Promise<T>): Promise<T> {
  const run = (tails.get(path) ?? Promise.resolve()).then(work);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  tails.set(path, tail);
  inBackground(tail.then(() => {
    if (tails.get(path) !== tail) return;
    tails.delete(path);
    written.delete(path);
  }));
  return run;
}

const [holds, setHolds] = createSignal(0);

/** True while automatic saves must wait. */
export const autosaveHeld = (): boolean => holds() > 0;

/**
 * Pause automatic saves of open tabs, for as long as something else decides
 * what the files should hold: a pull that is replacing them, or a prompt asking
 * whether to throw the edit away. Call the returned function to resume.
 */
export function holdAutosave(): () => void {
  setHolds((n) => n + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    setHolds((n) => n - 1);
  };
}
