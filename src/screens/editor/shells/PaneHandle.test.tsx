import { fireEvent, render, screen } from "@solidjs/testing-library";
import Resizable from "corvu/resizable";
import { expect, it, vi } from "vitest";
import { createUserResize } from "~/lib/user-resize";
import { __setCoarsePointerForTest } from "~/stores/viewport-store";
import { PaneHandle } from "./PaneHandle";

// The panes themselves need a layout, which jsdom does not have.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

it("can be taken hold of beyond its gap, and goes back on a double click", () => {
  const onReset = vi.fn();
  render(() => (
    <Resizable>
      <Resizable.Panel>a</Resizable.Panel>
      <PaneHandle label="Resize preview" resize={createUserResize()} onReset={onReset} />
      <Resizable.Panel>b</Resizable.Panel>
    </Resizable>
  ));
  const handle = screen.getByLabelText("Resize preview");
  const reach = () =>
    6 + 2 * Number(/-inset-x-\[(\d+)px\]/.exec(handle.firstElementChild!.className)![1]);
  expect(reach()).toBeGreaterThanOrEqual(12);
  __setCoarsePointerForTest(true);
  try {
    expect(reach()).toBeGreaterThanOrEqual(24);
  } finally {
    __setCoarsePointerForTest(false);
  }
  fireEvent.dblClick(handle);
  expect(onReset).toHaveBeenCalledOnce();
});
