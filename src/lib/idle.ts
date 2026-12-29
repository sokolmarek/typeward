type IdleWindow = typeof globalThis & {
  requestIdleCallback?: (run: () => void, options?: { timeout: number }) => number;
};

/** Run something heavy when nobody waits for the main thread, or soon anyway. */
export function whenIdle(run: () => void): void {
  const w = globalThis as IdleWindow;
  // WebKit does not have it.
  if (typeof w.requestIdleCallback === "function") w.requestIdleCallback(run, { timeout: 200 });
  else setTimeout(run, 50);
}
