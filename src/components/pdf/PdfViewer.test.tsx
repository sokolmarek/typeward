import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PageLink } from "./page-links";
import { PdfViewer, type PdfViewerProps } from "./PdfViewer";
import type { RenderEngineOptions } from "./render-engine";
import { readSavedZoom } from "./saved-zoom";
import { setPreviewMode } from "~/stores/ui-store";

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

  beforeEach(() => {
    localStorage.clear();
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
        observe() {}
        disconnect() {}
      },
    );
    Element.prototype.scrollTo = vi.fn();
  });
  afterEach(() => {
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
    // Page points times the default zoom of 110%.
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
