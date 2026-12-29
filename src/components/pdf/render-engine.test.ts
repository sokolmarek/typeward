import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createRenderEngine,
  type PageSize,
  type RenderEngine,
  type RenderEngineOptions,
} from "./render-engine";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

interface FakePage {
  size: PageSize;
  text: string;
  /** Holds back getTextContent until the test releases it. */
  textGate?: Deferred<void>;
}

/** A pdf.js stand-in: documents are looked up by the bytes readFile returns. */
function fakePdfjs() {
  const docs: { pages: FakePage[]; broken?: boolean; gate?: Deferred<void> }[] = [];
  const destroyed: number[] = [];
  class TextLayer {
    container: HTMLElement;
    text: string;
    cancelled = false;
    constructor(o: {
      textContentSource: { items: { str: string }[] };
      container: HTMLElement;
    }) {
      this.container = o.container;
      this.text = o.textContentSource.items[0]!.str;
    }
    async render() {
      await Promise.resolve();
      if (this.cancelled) throw new Error("cancelled");
      const span = document.createElement("span");
      span.textContent = this.text;
      this.container.append(span);
    }
    update() {}
    cancel() {
      this.cancelled = true;
    }
  }
  const getDocument = ({ data }: { data: Uint8Array }) => {
    const id = data[0]!;
    const doc = docs[id]!;
    const page = (p: FakePage) => ({
      getViewport: ({ scale }: { scale: number }) => ({
        width: p.size.w * scale,
        height: p.size.h * scale,
      }),
      render: () => ({ promise: Promise.resolve(), cancel() {} }),
      getTextContent: async () => {
        await p.textGate?.promise;
        return { items: [{ str: p.text }] };
      },
      cleanup() {},
    });
    return {
      promise: (async () => {
        await doc.gate?.promise;
        if (doc.broken) throw new Error("Invalid PDF structure.");
        return {
          numPages: doc.pages.length,
          getPage: async (n: number) => page(doc.pages[n - 1]!),
        };
      })(),
      destroy: () => {
        destroyed.push(id);
        return Promise.resolve();
      },
    };
  };
  return {
    docs,
    destroyed,
    api: { getDocument, TextLayer } as unknown as RenderEngineOptions["pdfjs"],
  };
}

const A4 = { w: 595, h: 842 };
const page = (text: string, size: PageSize = A4): FakePage => ({ size: { ...size }, text });

describe("render engine", () => {
  let pdf: ReturnType<typeof fakePdfjs>;
  /** Index of the document each path holds right now; a recompile changes it. */
  let files: Record<string, number>;
  let sizes: PageSize[];
  let loading: boolean;
  let error: string | null;
  let engine: RenderEngine;
  const canvasContext = HTMLCanvasElement.prototype.getContext;

  beforeEach(() => {
    HTMLCanvasElement.prototype.getContext = (() => ({
      scale() {},
    })) as unknown as typeof canvasContext;
    pdf = fakePdfjs();
    files = {};
    sizes = [];
    loading = false;
    error = null;
    engine = createRenderEngine({
      pdfjs: pdf.api,
      readFile: async (path) => new Uint8Array([files[path]!]),
      scale: () => 1,
      dpr: () => 1,
      onPages: (s) => {
        sizes = s;
      },
      onDocument: () => {},
      onLoading: (l) => {
        loading = l;
      },
      onError: (m) => {
        error = m;
      },
    });
  });
  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = canvasContext;
    vi.useRealTimers();
  });

  /** What the viewer does for a page row: mount both hosts, then report it visible. */
  const mountPage = (n: number) => {
    const canvasHost = document.createElement("div");
    const textHost = document.createElement("div");
    engine.addPage(n, canvasHost);
    engine.setTextHost(n, textHost);
    engine.setVisible(n, true);
    return { canvasHost, textHost };
  };

  it("ignores a load that finishes after a newer one started", async () => {
    pdf.docs.push(
      { pages: [page("old")], gate: deferred() },
      { pages: [page("new"), page("new 2")] },
    );
    files["a.pdf"] = 0;
    const slow = engine.load("a.pdf");
    await flush();
    files["a.pdf"] = 1;
    await engine.load("a.pdf");
    pdf.docs[0]!.gate!.resolve();
    await slow;
    expect(sizes).toHaveLength(2);
    expect(pdf.destroyed).toEqual([0]);
    expect(loading).toBe(false);
    expect(error).toBeNull();
  });

  it("keeps the size objects of unchanged pages when a recompile adds one", async () => {
    pdf.docs.push(
      { pages: [page("1"), page("2")] },
      { pages: [page("1"), page("2", { w: 842, h: 595 }), page("3")] },
    );
    files["a.pdf"] = 0;
    await engine.load("a.pdf");
    const before = sizes;
    files["a.pdf"] = 1;
    await engine.load("a.pdf");
    expect(sizes).toHaveLength(3);
    expect(sizes[0]).toBe(before[0]);
    expect(sizes[1]).toEqual({ w: 842, h: 595 });
  });

  it("swaps the canvas and the text of a visible page after a recompile", async () => {
    pdf.docs.push({ pages: [page("draft one")] }, { pages: [page("draft two")] });
    files["a.pdf"] = 0;
    await engine.load("a.pdf");
    const { canvasHost, textHost } = mountPage(1);
    await flush();
    const first = canvasHost.firstChild;
    expect(first).toBeInstanceOf(HTMLCanvasElement);
    expect(textHost.textContent).toBe("draft one");
    files["a.pdf"] = 1;
    await engine.load("a.pdf");
    // The old bitmap stays until the new one is drawn.
    expect(canvasHost.childNodes).toHaveLength(1);
    await flush();
    expect(canvasHost.firstChild).not.toBe(first);
    expect(textHost.textContent).toBe("draft two");
  });

  it("releases the canvas and the text of a page that scrolled away", async () => {
    pdf.docs.push({ pages: [page("text")] });
    files["a.pdf"] = 0;
    await engine.load("a.pdf");
    const { canvasHost, textHost } = mountPage(1);
    await flush();
    engine.setVisible(1, false);
    expect(canvasHost.childNodes).toHaveLength(0);
    expect(textHost.childNodes).toHaveLength(0);
  });

  it("builds the text again when a recompile lands while it was being read", async () => {
    const gate = deferred<void>();
    pdf.docs.push(
      { pages: [{ ...page("first"), textGate: gate }] },
      { pages: [page("second")] },
    );
    files["a.pdf"] = 0;
    await engine.load("a.pdf");
    const { textHost } = mountPage(1);
    await flush();
    files["a.pdf"] = 1;
    await engine.load("a.pdf");
    await flush();
    gate.resolve();
    await flush();
    expect(textHost.textContent).toBe("second");
  });

  it("reads a page's text again after a failed read", async () => {
    const gate = deferred<void>();
    pdf.docs.push({ pages: [{ ...page("words"), textGate: gate }] });
    files["a.pdf"] = 0;
    await engine.load("a.pdf");
    const failing = engine.textContent(1);
    gate.reject(new Error("worker busy"));
    await expect(failing).rejects.toThrow("worker busy");
    pdf.docs[0]!.pages[0]!.textGate = undefined;
    await expect(engine.textContent(1)).resolves.toMatchObject({ items: [{ str: "words" }] });
  });

  it("stops the spinner and drops the document when the path is cleared mid-load", async () => {
    pdf.docs.push({ pages: [page("1")] }, { pages: [page("1")], gate: deferred() });
    files["a.pdf"] = 0;
    await engine.load("a.pdf");
    files["a.pdf"] = 1;
    const pending = engine.load("a.pdf");
    await flush();
    engine.clear();
    expect(loading).toBe(false);
    expect(sizes).toEqual([]);
    expect(engine.hasDocument()).toBe(false);
    pdf.docs[1]!.gate!.resolve();
    await pending;
    expect(sizes).toEqual([]);
    expect(pdf.destroyed.sort((a, b) => a - b)).toEqual([0, 1]);
  });

  it("keeps the last good pages when a recompiled PDF cannot be read", async () => {
    vi.useFakeTimers();
    pdf.docs.push({ pages: [page("good")] }, { pages: [], broken: true });
    files["a.pdf"] = 0;
    await engine.load("a.pdf");
    const { canvasHost, textHost } = mountPage(1);
    await flush();
    files["a.pdf"] = 1;
    const reload = engine.load("a.pdf");
    await vi.runAllTimersAsync();
    await reload;
    expect(sizes).toHaveLength(1);
    expect(canvasHost.childNodes).toHaveLength(1);
    expect(textHost.textContent).toBe("good");
    expect(loading).toBe(false);
    expect(error).toMatch(/previous version/i);
  });

  it("tries a recompiled PDF once more before giving up on it", async () => {
    vi.useFakeTimers();
    pdf.docs.push(
      { pages: [page("good")] },
      { pages: [], broken: true },
      { pages: [page("new"), page("new 2")] },
    );
    files["a.pdf"] = 0;
    await engine.load("a.pdf");
    files["a.pdf"] = 1;
    const reload = engine.load("a.pdf");
    await flush();
    files["a.pdf"] = 2; // the writer finished
    await vi.runAllTimersAsync();
    await reload;
    expect(sizes).toHaveLength(2);
    expect(error).toBeNull();
  });

  it("blanks the pane when a document that was never shown cannot be read", async () => {
    pdf.docs.push({ pages: [page("a")] }, { pages: [], broken: true });
    files["a.pdf"] = 0;
    files["b.pdf"] = 1;
    await engine.load("a.pdf");
    await engine.load("b.pdf");
    expect(sizes).toEqual([]);
    expect(error).toMatch(/invalid pdf/i);
  });

  it("releases a document that finishes opening after the viewer is gone", async () => {
    pdf.docs.push({ pages: [page("late")], gate: deferred() });
    files["a.pdf"] = 0;
    const pending = engine.load("a.pdf");
    await flush();
    engine.dispose();
    pdf.docs[0]!.gate!.resolve();
    await pending;
    expect(sizes).toEqual([]);
    expect(pdf.destroyed).toEqual([0]);
  });

  it("reads the letters a bitmap TeX font only gives codes for", async () => {
    pdf.docs.push({ pages: [page("the \x1crst \x10e\x1ecient\x11 \x1ble")] });
    files["a.pdf"] = 0;
    await engine.load("a.pdf");
    const letters = "the first \u201cefficient\u201d ffle";
    expect((await engine.readText(1))!.items).toEqual([{ str: letters }]);
    expect((await engine.textContent(1))!.items).toEqual([{ str: letters }]);
  });
});
