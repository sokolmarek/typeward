/**
 * Document loading and per-page rendering for the PDF viewer, without Solid and
 * without a static pdf.js import, so the generation and visibility races can be
 * tested. The viewer owns layout, scrolling and zoom; the engine owns the open
 * document, the canvases and the text layers.
 */
import type * as Pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { describeIpcError } from "~/lib/errors";
import { perfMeasure } from "~/lib/perf-marks";

type RenderTask = ReturnType<Pdfjs.PDFPageProxy["render"]>;
// Derived rather than deep-imported from pdfjs-dist/types: those paths are
// not part of the package's export map.
export type TextContent = Awaited<ReturnType<Pdfjs.PDFPageProxy["getTextContent"]>>;
export type TextItem = Extract<TextContent["items"][number], { str: string }>;

/** Unscaled (scale 1) page dimensions in PDF points. */
export interface PageSize {
  w: number;
  h: number;
}

/**
 * How a load changed the pages. "patched": the same file was recompiled, and
 * unchanged pages keep their size object so their rows stay mounted.
 * "replaced": another document. A recompile with identical sizes reports nothing.
 */
export type PagesChange = "patched" | "replaced";

export interface RenderEngineOptions {
  pdfjs: Pick<typeof Pdfjs, "getDocument" | "TextLayer">;
  readFile: (path: string) => Promise<Uint8Array>;
  /** The zoom the viewer lays pages out at, read fresh at every step. */
  scale: () => number;
  /** Canvas pixels per CSS pixel for a page of this CSS size. */
  dpr: (cssWidth: number, cssHeight: number) => number;
  onPages: (sizes: PageSize[], change: PagesChange) => void;
  onLoading: (loading: boolean) => void;
  onError: (message: string | null) => void;
}

interface PageSlot {
  /** The canvas host (absolute inset-0 of the page box) the render mounts into. */
  host: HTMLElement;
  task: RenderTask | null;
  canvas: HTMLCanvasElement | null;
  /** Scale the current canvas was rendered at; null when nothing is mounted. */
  renderedScale: number | null;
  /** The text-layer host (absolute inset-0, above the canvas) for selection. */
  textHost: HTMLElement | null;
  /** The live pdfjs TextLayer for this page, or null when none is built. */
  textLayer: Pdfjs.TextLayer | null;
  /** loadGen the current text layer belongs to (stale ones get rebuilt). */
  textGen: number;
  /** A build is mid-flight (between the getTextContent await and assignment);
   *  serializes builds so a concurrent call can't create a duplicate layer. */
  textBuilding: boolean;
}

export interface RenderEngine {
  /** Open a document, or reload the open one after a recompile. */
  load(path: string): Promise<void>;
  /** Forget the document, for example when the project closed. */
  clear(): void;
  /** Bumps on every load and clear; compare it after an await to drop stale work. */
  generation(): number;
  hasDocument(): boolean;
  /** Register a page row; the returned function releases it. */
  addPage(pageNum: number, host: HTMLElement): () => void;
  setTextHost(pageNum: number, el: HTMLElement): void;
  /** Render a page that came into the buffer, or release one that left it. */
  setVisible(pageNum: number, visible: boolean): void;
  /** Bring the visible pages to the current scale. */
  rescale(): void;
  textContent(pageNum: number): Promise<TextContent | null>;
  dispose(): void;
}

const isCancellation = (e: unknown): boolean =>
  !!e &&
  typeof e === "object" &&
  (e as { name?: string }).name === "RenderingCancelledException";

const releaseCanvas = (canvas: HTMLCanvasElement) => {
  canvas.width = 0;
  canvas.height = 0;
};

export function createRenderEngine(opts: RenderEngineOptions): RenderEngine {
  const { pdfjs, scale } = opts;

  let docRef: Pdfjs.PDFDocumentProxy | null = null;
  // v6 removed PDFDocumentProxy.destroy(); teardown now goes through the
  // loading task. We keep both: docRef (proxy) for getPage/re-render, taskRef
  // (loading task) to destroy the doc + release the worker.
  let taskRef: Pdfjs.PDFDocumentLoadingTask | null = null;
  // Bumps on every load() / path change. Older async chains compare this to
  // their captured `gen` after each await and bail if superseded: without it
  // a slow load completing after a newer one wipes the screen.
  let loadGen = 0;
  // Path of the last successfully-wired document: gates the recompile fast
  // path in load() (same path + same layout keeps old canvases on screen).
  let lastLoadedPath: string | null = null;
  let pageSizes: PageSize[] = [];

  // Per-page render registry, keyed by 1-based page number. Page proxies are
  // cached for re-render; `visible` tracks which pages the viewer currently
  // considers in or near the viewport.
  const slots = new Map<number, PageSlot>();
  const pageProxies = new Map<number, Pdfjs.PDFPageProxy>();
  const visible = new Set<number>();

  const getPage = async (n: number): Promise<Pdfjs.PDFPageProxy | null> => {
    let p = pageProxies.get(n);
    if (!p) {
      if (!docRef) return null;
      p = await docRef.getPage(n);
      pageProxies.set(n, p);
    }
    return p;
  };

  // Per-load text-content cache: getTextContent is a worker round-trip, and
  // the highlight refinement pass may consult the same page once per thread.
  // Cleared wherever pageProxies is (load + path clear), because a recompile
  // can change page text without changing the layout.
  const textContentCache = new Map<number, Promise<TextContent | null>>();
  const textContent = (n: number): Promise<TextContent | null> => {
    let p = textContentCache.get(n);
    if (!p) {
      p = getPage(n).then((pg) => (pg ? pg.getTextContent() : null));
      textContentCache.set(n, p);
    }
    return p;
  };

  const renderPage = async (pageNum: number) => {
    const slot = slots.get(pageNum);
    if (!slot || !docRef) return;
    const s = scale();
    if (slot.renderedScale === s && slot.canvas) return;
    // Supersede any in-flight render for this page (e.g. a zoom mid-render).
    slot.task?.cancel();
    slot.task = null;
    const gen = loadGen;
    try {
      const page = await getPage(pageNum);
      if (!page || gen !== loadGen || s !== scale() || !slots.has(pageNum)) {
        return;
      }
      const viewport = page.getViewport({ scale: s });
      const dpr = opts.dpr(viewport.width, viewport.height);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
      canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      canvas.style.display = "block";
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.scale(dpr, dpr);
      const task = page.render({ canvasContext: ctx, viewport, canvas });
      slot.task = task;
      await task.promise;
      // Discard if the doc/scale moved on, the slot was torn down, or the page
      // scrolled out of the buffer while we rendered.
      if (
        gen !== loadGen ||
        s !== scale() ||
        !slots.has(pageNum) ||
        !visible.has(pageNum)
      ) {
        releaseCanvas(canvas);
        return;
      }
      if (slot.canvas) releaseCanvas(slot.canvas);
      slot.host.replaceChildren(canvas);
      slot.canvas = canvas;
      slot.renderedScale = s;
      slot.task = null;
    } catch (e) {
      if (isCancellation(e)) return;
      // Swallow per-page render failures: keep the rest of the document
      // intact rather than blanking the whole viewer on one bad page. But a
      // slot whose renderedScale was nulled (recompile fast path) still holds
      // the PREVIOUS document's bitmap: blank it rather than show stale pages
      // next to fresh ones.
      const cur = slots.get(pageNum);
      if (cur?.canvas && cur.renderedScale === null) unrenderPage(pageNum);
    }
  };

  // Build (or, on a pure zoom, cheaply re-layout) the selectable text layer for
  // a visible page. The transparent glyph boxes sit above the canvas so native
  // selection works; the font-size + container size track `--total-scale-factor`
  // (set reactively on the page box), so only the baked per-span `--scale-x`
  // needs the update({viewport}) re-layout on zoom.
  const renderTextLayer = async (pageNum: number) => {
    const slot = slots.get(pageNum);
    if (!slot || !slot.textHost || !docRef) return;
    const gen = loadGen;
    const s = scale();
    const page = await getPage(pageNum);
    if (
      !page ||
      gen !== loadGen ||
      !slots.has(pageNum) ||
      !visible.has(pageNum) ||
      !slot.textHost
    ) {
      return;
    }
    const viewport = page.getViewport({ scale: s });
    if (slot.textLayer && slot.textGen === gen) {
      slot.textLayer.update({ viewport });
      return;
    }
    // `slot.textLayer` isn't assigned until after the getTextContent await, so a
    // second concurrent call (intersection + zoom / recompile fast-path) would
    // slip past the null check above and build a duplicate layer into the same
    // host, leaking the first. Serialize builds per slot, the analogue of
    // renderPage cancelling its in-flight task at entry.
    if (slot.textBuilding) return;
    slot.textBuilding = true;
    try {
      slot.textLayer?.cancel();
      slot.textLayer = null;
      slot.textHost.replaceChildren();
      let textSource;
      try {
        textSource = await page.getTextContent();
      } catch {
        return;
      }
      // The page may have scrolled out (canvas released) during the await:
      // don't build a live text layer over an unrendered page.
      if (
        gen !== loadGen ||
        !slots.has(pageNum) ||
        !visible.has(pageNum) ||
        !slot.textHost
      ) {
        return;
      }
      const tl = new pdfjs.TextLayer({
        textContentSource: textSource,
        container: slot.textHost,
        viewport,
      });
      slot.textLayer = tl;
      slot.textGen = gen;
      try {
        await tl.render();
      } catch {
        return; // cancelled (superseded / torn down)
      }
      if (gen !== loadGen || !slots.has(pageNum) || !visible.has(pageNum)) {
        tl.cancel();
        slot.textHost?.replaceChildren();
        if (slot.textLayer === tl) slot.textLayer = null;
        return;
      }
      // A zoom during the build left the baked per-span --scale-x at the old
      // scale: re-layout to the current one.
      const cur = scale();
      if (cur !== s) tl.update({ viewport: page.getViewport({ scale: cur }) });
    } finally {
      slot.textBuilding = false;
    }
  };

  const clearTextLayer = (slot: PageSlot) => {
    slot.textLayer?.cancel();
    slot.textLayer = null;
    slot.textGen = 0;
    slot.textHost?.replaceChildren();
  };

  const unrenderPage = (pageNum: number) => {
    const slot = slots.get(pageNum);
    if (!slot) return;
    slot.task?.cancel();
    slot.task = null;
    clearTextLayer(slot);
    if (slot.canvas) {
      releaseCanvas(slot.canvas);
      slot.host.replaceChildren();
      slot.canvas = null;
    }
    slot.renderedScale = null;
    // Release the page's re-fetchable operator-list cache (not the proxy
    // itself) to bound memory on a long scroll through a large doc. pdf.js
    // no-ops this while a render is in flight and rebuilds it on the next
    // render(), so re-entry still paints correctly.
    pageProxies.get(pageNum)?.cleanup();
  };

  const releaseSlot = (slot: PageSlot) => {
    slot.task?.cancel();
    slot.textLayer?.cancel();
    if (slot.canvas) releaseCanvas(slot.canvas);
  };

  const resetSlots = () => {
    for (const slot of slots.values()) releaseSlot(slot);
    slots.clear();
    visible.clear();
  };

  // Re-render the visible pages of a recompiled document in place. Nulling
  // renderedScale defeats renderPage's same-scale early return; renderPage
  // then swaps each canvas via replaceChildren only after the new page has
  // rasterized, so the old bitmap stays on screen the whole time
  // (double-buffer). The viewer's observer won't re-fire for unchanged
  // intersections, so the visible set is walked here.
  const refreshVisible = (gen: number) => {
    for (const slot of slots.values()) {
      slot.renderedScale = null;
      clearTextLayer(slot);
    }
    const renders: Promise<unknown>[] = [];
    for (const pageNum of [...visible]) {
      if (!slots.has(pageNum)) continue;
      renders.push(renderPage(pageNum));
      void renderTextLayer(pageNum);
    }
    void Promise.allSettled(renders).then(() => {
      if (gen !== loadGen) return;
      perfMeasure("pdf-reload-to-rendered", "pdf-reload", `pages=${renders.length}`);
    });
  };

  const setPages = (sizes: PageSize[], change: PagesChange) => {
    pageSizes = sizes;
    opts.onPages(sizes, change);
  };

  const load = async (path: string) => {
    const gen = ++loadGen;
    opts.onLoading(true);
    opts.onError(null);
    let task: Pdfjs.PDFDocumentLoadingTask | null = null;
    try {
      const bytes = await opts.readFile(path);
      if (gen !== loadGen) return;
      const buf = new Uint8Array(bytes.byteLength);
      buf.set(bytes);
      task = pdfjs.getDocument({ data: buf });
      const doc = await task.promise;
      if (gen !== loadGen) {
        task.destroy();
        return;
      }
      // Page proxies are cheap (no rasterization); fetching them up front gives
      // every placeholder its true size so the scrollbar + scroll math are
      // correct before a single canvas is drawn. Deliberately done BEFORE any
      // teardown of the mounted canvases: the old document must stay visible
      // through the worker round-trip or every recompile flashes white.
      const proxies = await Promise.all(
        Array.from({ length: doc.numPages }, (_, i) => doc.getPage(i + 1)),
      );
      if (gen !== loadGen) {
        task.destroy();
        return;
      }
      const dims = proxies.map((p) => {
        const vp = p.getViewport({ scale: 1 });
        return { w: vp.width, h: vp.height };
      });
      const prevTask = taskRef;
      taskRef = task;
      docRef = doc;
      pageProxies.clear();
      textContentCache.clear();
      proxies.forEach((p, i) => pageProxies.set(i + 1, p));

      const prev = pageSizes;
      const samePath = path === lastLoadedPath;
      const sameLayout =
        samePath &&
        dims.length === prev.length &&
        dims.every((d, i) => d.w === prev[i].w && d.h === prev[i].h);
      if (sameLayout) {
        // Recompile fast path: identical page geometry, so the viewer keeps
        // its rows AND the mounted canvases.
        refreshVisible(gen);
      } else if (samePath && prev.length > 0) {
        // Recompile with a changed layout (a page-count shift is the common
        // case). Update the rows IN PLACE instead of tearing the column down:
        // reusing the previous size object wherever dims are unchanged keeps
        // <For> from unmounting those rows, so their slots and canvases,
        // and the scroll container itself, survive. Only rows whose size
        // actually changed (plus appended/removed tail) remount.
        setPages(
          dims.map((d, i) => {
            const p = prev[i];
            return p && p.w === d.w && p.h === d.h ? p : d;
          }),
          "patched",
        );
        refreshVisible(gen);
      } else {
        resetSlots();
        setPages(dims, "replaced");
      }
      perfMeasure("pdf-reload-to-doc", "pdf-reload", `pages=${dims.length}`);
      perfMeasure("compile-to-pdf-doc", "compile", `pages=${dims.length}`, 900_000);
      lastLoadedPath = path;
      prevTask?.destroy();
    } catch (e) {
      // A task created but never wired into taskRef has no other owner:
      // destroy it here or its document + dedicated worker leak on every
      // failed load (e.g. getPage rejecting on a truncated PDF).
      if (task && taskRef !== task) task.destroy();
      if (gen !== loadGen) return;
      // PDF.js throws this when an in-flight render is replaced by a newer
      // one: expected during quick recompile sequences, not a failure.
      if (isCancellation(e)) return;
      opts.onError(describeIpcError(e));
      setPages([], "replaced");
    } finally {
      if (gen === loadGen) opts.onLoading(false);
    }
  };

  const clear = () => {
    ++loadGen;
    lastLoadedPath = null;
    resetSlots();
    pageProxies.clear();
    textContentCache.clear();
    setPages([], "replaced");
  };

  return {
    load,
    clear,
    generation: () => loadGen,
    hasDocument: () => docRef !== null,
    addPage(pageNum, host) {
      const slot: PageSlot = {
        host,
        task: null,
        canvas: null,
        renderedScale: null,
        textHost: null,
        textLayer: null,
        textGen: 0,
        textBuilding: false,
      };
      slots.set(pageNum, slot);
      return () => {
        releaseSlot(slot);
        visible.delete(pageNum);
        // Guarded: a stale teardown must not evict a freshly re-registered
        // slot for the same page number.
        if (slots.get(pageNum) === slot) slots.delete(pageNum);
      };
    },
    setTextHost(pageNum, el) {
      const slot = slots.get(pageNum);
      if (!slot) return;
      slot.textHost = el;
      if (visible.has(pageNum)) void renderTextLayer(pageNum);
    },
    setVisible(pageNum, isVisible) {
      if (!slots.has(pageNum)) return;
      if (isVisible) {
        visible.add(pageNum);
        void renderPage(pageNum);
        void renderTextLayer(pageNum);
      } else {
        visible.delete(pageNum);
        unrenderPage(pageNum);
      }
    },
    rescale() {
      for (const pageNum of [...visible]) {
        void renderPage(pageNum);
        void renderTextLayer(pageNum);
      }
    },
    textContent,
    dispose() {
      for (const slot of slots.values()) {
        slot.task?.cancel();
        slot.textLayer?.cancel();
      }
      taskRef?.destroy();
    },
  };
}
