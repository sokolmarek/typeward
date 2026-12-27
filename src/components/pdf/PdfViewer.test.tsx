import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PageLink } from "./page-links";
import { PdfViewer, type PdfViewerProps } from "./PdfViewer";
import type { RenderEngineOptions } from "./render-engine";
import { readSavedZoom, writeSavedZoom } from "./saved-zoom";
import { previewMode, setPreviewMode } from "~/stores/ui-store";

vi.mock("~/ipc", async () => (await import("~/test/ipc-mock")).ipcMock({ saveSettings: async () => {} }));
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({ GlobalWorkerOptions: {} }));
vi.mock("pdfjs-dist/legacy/build/pdf.worker.mjs?url", () => ({ default: "" }));
// Three pages, and one link on the first that leads to the third.
vi.mock("~/components/pdf/render-engine", () => ({
  createRenderEngine: (opts: RenderEngineOptions) => ({
    load: async () => {
      opts.onPages(
        [1, 2, 3].map(() => ({ w: 600, h: 800 })),
        "replaced",
      );
      opts.onDocument();
    },
    clear: () => opts.onPages([], "replaced"),
    generation: () => 1,
    hasDocument: () => true,
    addPage: () => () => {},
    setTextHost: () => {},
    setVisible: () => {},
    rescale: () => {},
    textContent: async () => null,
    readText: async () => null,
    links: async (page: number): Promise<PageLink[]> =>
      page === 1
        ? [{ at: { page: 3, x: 0, y: 0 }, rects: [{ left: 100, top: 100, width: 50, height: 10 }] }]
        : [],
    outline: async () => [{ title: "Method", level: 0, link: { at: { page: 2, x: 0, y: 0 } } }],
    toPage: () => null,
    dispose: () => {},
  }),
}));

const PDF = "/work/thesis/.typeward/build/main.pdf";

describe("PDF viewer", () => {
  let show: IntersectionObserverCallback;
  const onResize: (() => void)[] = [];
  // The others live on Element, so removing ours brings them back.
  const offsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetTop")!;
  const measured: string[] = [];

  beforeEach(() => {
    localStorage.clear();
    onResize.length = 0;
    writeSavedZoom(PDF, 110);
    setPreviewMode("pdf");
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: IntersectionObserverCallback) {
          show = cb;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          onResize.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    Element.prototype.scrollTo = vi.fn();
    // A viewport of 600, and pages of 880 one below the other. Both are 0 in an
    // element that is not displayed, and so is the scroll position.
    const measure = (
      name: string,
      of: (el: HTMLElement) => number,
      set?: (el: HTMLElement, value: number) => void,
    ) => {
      const shown = (el: HTMLElement) => !el.closest("[style*='display: none']");
      Object.defineProperty(HTMLElement.prototype, name, {
        configurable: true,
        get(this: HTMLElement) {
          return shown(this) ? of(this) : 0;
        },
        set(this: HTMLElement, value: number) {
          if (shown(this)) set?.(this, value);
        },
      });
      measured.push(name);
    };
    const tops = new WeakMap<Element, number>();
    measure("clientHeight", () => 600);
    // Wide enough for a page of 600 points with the margin beside it.
    measure("clientWidth", () => 648);
    measure("scrollHeight", () => 3 * 880);
    measure("offsetTop", (el) => (Number(el.dataset.page ?? 1) - 1) * 880);
    measure("scrollTop", (el) => tops.get(el) ?? 0, (el, top) => tops.set(el, top));
  });
  afterEach(() => {
    for (const name of measured.splice(0)) {
      if (name === "offsetTop") Object.defineProperty(HTMLElement.prototype, name, offsetTop);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
    }
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const setup = (over: Partial<PdfViewerProps> = {}) => {
    const [path, setPath] = createSignal<string | null>(null);
    render(() => <PdfViewer path={path()} {...over} />);
    return setPath;
  };
  const zoom = () => screen.getByRole("button", { name: /^Zoom/ });

  it("keeps a zoom that was chosen before the first compile", async () => {
    const setPath = setup();
    fireEvent.click(zoom());
    fireEvent.click(screen.getByRole("option", { name: "150%" }));
    expect(zoom().getAttribute("aria-label")).toBe("Zoom, 150%");

    setPath(PDF);
    await Promise.resolve();
    expect(zoom().getAttribute("aria-label")).toBe("Zoom, 150%");
    await new Promise((r) => setTimeout(r, 350));
    expect(readSavedZoom(PDF)).toBe(150);
  });

  const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
  const pages = () => screen.getByLabelText("PDF pages");
  const scrollPagesTo = async (top: number) => {
    pages().scrollTop = top;
    fireEvent.scroll(pages());
    await frame();
  };
  const pageBox = () => screen.getByRole<HTMLInputElement>("textbox", { name: /page/i }).value;

  it("returns to where each document was left", async () => {
    const other = "/work/other/.typeward/build/main.pdf";
    let setPath = setup();
    setPath(PDF);
    await frame();
    await scrollPagesTo(900);
    expect(pageBox()).toBe("2");

    // Another project, which starts at its first page.
    setPath(null);
    setPath(other);
    await frame();
    await frame();
    expect([pages().scrollTop, pageBox()]).toEqual([0, "1"]);
    // And back, by way of a screen without the viewer.
    cleanup();
    setPath = setup();
    setPath(PDF);
    await frame();
    await frame();
    expect([pages().scrollTop, pageBox()]).toEqual([900, "2"]);
  });

  it("keeps the place when a build ends behind the logs", async () => {
    const [version, setVersion] = createSignal(0);
    render(() => <PdfViewer path={PDF} version={version()} />);
    await frame();
    await scrollPagesTo(1000);
    setPreviewMode("console");
    setVersion(1);
    await frame();
    setPreviewMode("pdf");
    await frame();
    expect(pages().scrollTop).toBe(1000);
  });

  it("keeps the fitted zoom and the place behind the logs", async () => {
    writeSavedZoom(PDF, "fit-width");
    render(() => <PdfViewer path={PDF} />);
    await frame();
    expect(zoom().textContent).toContain("100%");
    await scrollPagesTo(1000);
    for (const mode of ["console", "pdf"] as const) {
      setPreviewMode(mode);
      for (const resized of onResize) resized();
      await frame();
      await frame();
    }
    expect(zoom().textContent).toContain("100%");
    expect([pages().scrollTop, pageBox()]).toEqual([1000, "2"]);
  });

  it("shows the pages for a jump from the editor", async () => {
    const [target, setTarget] = createSignal<PdfViewerProps["scrollTarget"]>(null);
    render(() => <PdfViewer path={PDF} scrollTarget={target()} />);
    await frame();
    setPreviewMode("console");
    setTarget({ page: 3, y: 100, generation: 1 });
    expect(previewMode()).toBe("pdf");
    await frame();
    expect(pages().scrollTop).toBeGreaterThan(1760);
  });

  it("does not take the focus out of the editor when the pages come back", async () => {
    const setPath = setup();
    setPath(PDF);
    fireEvent.click(await screen.findByRole("button", { name: "PDF outline" }));
    expect(document.activeElement?.textContent).toBe("Method");
    fireEvent.click(screen.getByRole("button", { name: "Find in PDF" }));
    const find = screen.getByRole("textbox", { name: "Find in PDF" });
    await vi.waitFor(() => expect(document.activeElement).toBe(find));

    const editor = document.body.appendChild(document.createElement("textarea"));
    editor.focus();
    // A failed build shows the log in the pane, and the next good one the PDF.
    setPreviewMode("console");
    setPreviewMode("pdf");
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(screen.getByRole("textbox", { name: "Find in PDF" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "PDF outline" })).toBeTruthy();
    expect(document.activeElement).toBe(editor);
    editor.remove();
  });

  it("follows a link on one click and leaves a double-click to the source jump", async () => {
    const onPageClick = vi.fn();
    const setPath = setup({ onPageClick });
    setPath(PDF);
    await Promise.resolve();
    const page = document.querySelector<HTMLElement>('[data-page="1"]')!;
    const host = page.querySelector("[data-pidx]")!;
    show([{ target: host, isIntersecting: true } as never], {} as IntersectionObserver);
    await vi.waitFor(() => expect(screen.getAllByRole("link")).toHaveLength(1));
    const back = () => screen.queryByRole("button", { name: /^Back to where/ });
    page.getBoundingClientRect = () => ({ left: 0, top: 0, width: 660, height: 880 }) as DOMRect;
    // Page points times the zoom of 110%.
    const at = { clientX: 120 * 1.1, clientY: 105 * 1.1, bubbles: true };

    vi.useFakeTimers();
    fireEvent.click(page, at);
    fireEvent.click(page, at);
    fireEvent.dblClick(page, at);
    vi.advanceTimersByTime(1000);
    expect(back()).toBeNull();
    expect(onPageClick).toHaveBeenCalledTimes(1);
    expect(onPageClick.mock.calls[0]!.slice(0, 1)).toEqual([1]);

    fireEvent.click(page, at);
    expect(back()).toBeNull();
    vi.advanceTimersByTime(1000);
    expect(back()).not.toBeNull();
  });
});
