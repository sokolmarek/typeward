import { createSignal, onCleanup, onMount } from "solid-js";

/**
 * What a bar without enough room leaves out, in this order. What has no other
 * place on the bar is in the More sheet all the time.
 */
export const LEAVE_OUT = {
  tabs: 1,
  viewWords: 2,
  compileWord: 3,
  share: 4,
  tools: 5,
  page: 6,
  redo: 7,
  result: 8,
  undoAndFind: 9,
  bothPanes: 10,
  // For a third of the screen. The page sheet has the steps between pages too.
  findProject: 10,
  findScope: 11,
  pageSteps: 11,
  findOptions: 12,
} as const;
const LAST = LEAVE_OUT.findOptions;

/** The first step at which everything fits, or the last one. */
export function firstFitting(last: number, fits: (step: number) => boolean): number {
  for (let step = 0; step < last; step++) if (fits(step)) return step;
  return last;
}

/**
 * Measured, and not keyed on a width: what fits depends on the language, the
 * font and the names of the files too. Parts marked `data-fit` have to show all
 * of their content; the rest may scroll or cut itself off.
 */
export function createBarFit(bar: () => HTMLElement | undefined) {
  const [step, setStep] = createSignal(0);
  const fits = (at: number): boolean => {
    setStep(at);
    const el = bar();
    if (!el) return true;
    const parts = [el, ...el.querySelectorAll<HTMLElement>("[data-fit]")];
    return parts.every((part) => part.scrollWidth <= part.clientWidth);
  };
  let queued = false;
  /** Later, because a signal set inside an effect reaches the page only after it. */
  const refit = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      setStep(firstFitting(LAST, fits));
    });
  };
  onMount(() => {
    const observer = new ResizeObserver(refit);
    observer.observe(bar()!);
    onCleanup(() => observer.disconnect());
  });
  return { refit, leftOut: (at: number): boolean => step() >= at };
}
