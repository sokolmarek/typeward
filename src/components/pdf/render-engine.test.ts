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
    constructor(o: { textContentSource: { text: string }; container: HTMLElement }) {
      this.container = o.container;
      this.text = o.textContentSource.text;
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
        return { items: [], text: p.text };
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
});
