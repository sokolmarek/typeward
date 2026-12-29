import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPreviewMode } from "~/stores/ui-store";
import { PdfToolbar, type PdfToolbarProps } from "./PdfToolbar";

vi.mock("~/ipc", async () => (await import("~/test/ipc-mock")).ipcMock({ saveSettings: async () => {} }));

describe("PDF toolbar", () => {
  const measure = Element.prototype.getBoundingClientRect;
  /** Room in the bar, against controls that always want 600. */
  let room = 0;

  beforeEach(() => {
    setPreviewMode("pdf");
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const right = this.getAttribute("role") === "toolbar" ? room : 600;
      return { right, left: 0, top: 0, bottom: 0, width: right, height: 0 } as DOMRect;
    };
  });
  afterEach(() => {
    Element.prototype.getBoundingClientRect = measure;
    vi.unstubAllGlobals();
  });

  const setup = (host: Partial<PdfToolbarProps["host"]> = {}) => {
    const props: PdfToolbarProps = {
      host: { path: "/p/main.pdf", version: 1, onCompile: vi.fn(), ...host },
      loading: false,
      totalPages: 12,
      currentPage: 3,
      onPage: vi.fn(),
      onFocusPages: vi.fn(),
      scale: 1.1,
      zoomMode: 110,
      onZoom: vi.fn(),
      searchOpen: false,
      onToggleSearch: vi.fn(),
      hasOutline: true,
      outlineOpen: false,
      onToggleOutline: vi.fn(),
      canGoBack: false,
      onBack: vi.fn(),
      highlightGeometry: () => null,
    };
    render(() => <PdfToolbar {...props} />);
    return props;
  };
  const shown = (name: string) => screen.queryByRole("button", { name }) !== null;

  it("shows every control when there is room", async () => {
    room = 900;
    setup();
    await Promise.resolve();
    for (const name of ["Recompile", "Compile options", "PDF outline", "Find in PDF", "Next page"]) {
      expect(shown(name), name).toBe(true);
    }
    expect(shown("More")).toBe(false);
  });

  it("keeps the essentials in a narrow pane and moves the rest into a menu", async () => {
    room = 300;
    const props = setup();
    await waitFor(() => expect(shown("More")).toBe(true));
    for (const name of ["Recompile", "Find in PDF", "Zoom, 110%"]) {
      expect(shown(name), name).toBe(true);
    }
    expect(screen.getByRole("textbox", { name: "Current page" })).toBeTruthy();
    for (const name of ["Compile options", "PDF outline", "Next page"]) {
      expect(shown(name), name).toBe(false);
    }

    const more = screen.getByRole("button", { name: "More" });
    more.focus();
    fireEvent.keyDown(more, { key: "Enter" });
    const next = await screen.findByRole("menuitem", { name: "Next page" });
    expect(screen.getByRole("menuitemcheckbox", { name: "PDF outline" })).toBeTruthy();
    expect(screen.getByRole("menuitemcheckbox", { name: "Compile after autosave" })).toBeTruthy();
    next.focus();
    fireEvent.keyDown(next, { key: "Enter" });
    expect(props.onPage).toHaveBeenCalledWith(4);
  });

  it("does not offer the PDF for export after a failed build", async () => {
    room = 900;
    setup({ stale: true });
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    const item = await screen.findByRole<HTMLButtonElement>("menuitem", { name: /^Export PDF/ });
    expect(item.disabled).toBe(true);
  });

  it("goes to a typed page and puts the number back after a wrong one", async () => {
    room = 900;
    const props = setup();
    const page = screen.getByRole<HTMLInputElement>("textbox", { name: "Current page" });
    page.focus();
    fireEvent.input(page, { target: { value: "7" } });
    fireEvent.keyDown(page, { key: "Enter" });
    expect(props.onPage).toHaveBeenCalledWith(7);
    expect(props.onFocusPages).toHaveBeenCalledOnce();
    fireEvent.input(page, { target: { value: "x" } });
    fireEvent.blur(page);
    expect(props.onPage).toHaveBeenCalledTimes(1);
    expect(page.value).toBe("3");
  });
});
