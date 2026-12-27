import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfFindBar } from "./PdfFindBar";
import { createPdfSearch, type PdfSearch } from "./pdf-search";
import type { TextContent } from "./render-engine";

describe("PDF find bar", () => {
  const pages = ["The Method", "a method and the method"];
  let search: PdfSearch;
  const onClose = vi.fn();
  const input = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Find in PDF" });
  const status = () => screen.getByRole("status").textContent;
  const type = (value: string) => fireEvent.input(input(), { target: { value } });

  beforeEach(() => {
    onClose.mockClear();
    render(() => {
      search = createPdfSearch({
        pageCount: () => pages.length,
        viewPage: () => 1,
        readText: async (p) =>
          ({ items: [{ str: pages[p - 1] }], styles: {}, lang: null }) as unknown as TextContent,
        onJump: () => {},
      });
      search.open();
      return <PdfFindBar search={search} takesFocus={() => true} focusRequest={0} onClose={onClose} />;
    });
  });
  afterEach(() => search.close());

  it("takes the focus and says which match of how many is current", async () => {
    await waitFor(() => expect(document.activeElement).toBe(input()));
    expect(status()).toBe("");
    type("method");
    await waitFor(() => expect(status()).toBe("1 of 3"));
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(status()).toBe("2 of 3");
    fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
    fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
    expect(status()).toBe("3 of 3");
    fireEvent.click(screen.getByRole("button", { name: "Next match" }));
    expect(status()).toBe("1 of 3");
  });

  it("narrows the matches to the typed case", async () => {
    type("Method");
    await waitFor(() => expect(status()).toBe("1 of 3"));
    const toggle = screen.getByRole("button", { name: "Match case" });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(status()).toBe("1 of 1"));
  });

  it("says so when nothing matches", async () => {
    type("absent");
    await waitFor(() => expect(status()).toBe("No results"));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Next match" }).disabled).toBe(true);
  });

  it("closes on Escape, but not while an input method uses the key", () => {
    fireEvent.keyDown(input(), { key: "Escape", isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });
});
