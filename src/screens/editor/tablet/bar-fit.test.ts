import { createRoot } from "solid-js";
import { expect, it, vi } from "vitest";
import { LEAVE_OUT, createBarFit, firstFitting } from "./bar-fit";

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
  },
);

it("leaves out no more than it has to", () => {
  expect(firstFitting(10, () => true)).toBe(0);
  expect(firstFitting(10, (step) => step >= LEAVE_OUT.share)).toBe(LEAVE_OUT.share);
});

it("ends with the smallest bar when not even that fits", () => {
  expect(firstFitting(LEAVE_OUT.findOptions, () => false)).toBe(LEAVE_OUT.findOptions);
});

it("keeps Undo and Find longer than what has another place", () => {
  const { undoAndFind, share, page, redo, result } = LEAVE_OUT;
  expect(Math.max(share, page, redo, result)).toBeLessThan(undoAndFind);
});

it("really leaves everything out in a bar where nothing fits", async () => {
  const bar = document.createElement("div");
  Object.defineProperties(bar, { scrollWidth: { value: 500 }, clientWidth: { value: 100 } });
  const { refit, leftOut } = createRoot(() => createBarFit(() => bar));
  refit();
  await vi.waitFor(() => expect(leftOut(LEAVE_OUT.findOptions)).toBe(true));
});
