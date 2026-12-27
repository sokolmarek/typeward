import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { PdfOutlinePanel } from "./PdfOutlinePanel";
import type { OutlineEntry } from "./page-links";

const entries: OutlineEntry[] = [
  { title: "Introduction", level: 0, link: { at: { page: 1, x: 0, y: 0 } } },
  { title: "A heading without a place", level: 1, link: null },
  { title: "Results", level: 0, link: { at: { page: 5, x: 0, y: 90 } } },
];

describe("PDF outline panel", () => {
  const [current, setCurrent] = createSignal(0);
  const setup = () => {
    const onFollow = vi.fn();
    const onClose = vi.fn();
    render(() => (
      <PdfOutlinePanel
        takesFocus={() => true}
        entries={entries}
        current={current()}
        onFollow={onFollow}
        onClose={onClose}
      />
    ));
    return { onFollow, onClose };
  };
  const entry = (name: string) => screen.getByRole("button", { name });
  const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });

  it("marks the section the reader is in", () => {
    setCurrent(0);
    setup();
    expect(entry("Introduction").getAttribute("aria-current")).toBe("location");
    setCurrent(2);
    expect(entry("Introduction").hasAttribute("aria-current")).toBe(false);
    expect(entry("Results").getAttribute("aria-current")).toBe("location");
  });

  it("starts at the current section and is walked with the arrow keys", () => {
    setCurrent(2);
    const { onClose } = setup();
    expect(document.activeElement).toBe(entry("Results"));
    press("ArrowDown");
    expect(document.activeElement).toBe(entry("Results"));
    press("Home");
    expect(document.activeElement).toBe(entry("Introduction"));
    press("ArrowDown");
    press("ArrowDown");
    expect(document.activeElement).toBe(entry("Results"));
    press("Escape");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("goes to the chosen section, and nowhere from one without a place", () => {
    setCurrent(0);
    const { onFollow } = setup();
    fireEvent.click(entry("A heading without a place"));
    expect(onFollow).not.toHaveBeenCalled();
    fireEvent.click(entry("Results"));
    expect(onFollow).toHaveBeenCalledWith(entries[2]!.link);
  });
});
