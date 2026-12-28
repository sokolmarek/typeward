import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IconButton } from "./IconButton";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("does not cover what it opened with its tooltip", () => {
  const [open, setOpen] = createSignal(false);
  render(() => (
    <IconButton label="Layout" aria-expanded={open()} onClick={() => setOpen((v) => !v)}>
      x
    </IconButton>
  ));
  const button = screen.getByRole("button", { name: "Layout" });
  fireEvent.pointerEnter(button);
  // Sooner than the tooltip would show.
  fireEvent.click(button);
  vi.advanceTimersByTime(1000);
  expect(screen.queryByRole("tooltip")).toBeNull();

  fireEvent.click(button);
  fireEvent.pointerLeave(button);
  fireEvent.pointerEnter(button);
  vi.advanceTimersByTime(1000);
  expect(screen.getByRole("tooltip").textContent).toBe("Layout");
});
