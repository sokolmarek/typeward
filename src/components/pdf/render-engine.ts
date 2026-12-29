/**
 * Document loading and per-page rendering for the PDF viewer, without Solid and
 * without a static pdf.js import, so the generation and visibility races can be
 * tested. The viewer owns layout, scrolling and zoom; the engine owns the open
 * document, the canvases and the text layers.
 */
import type * as Pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  destPoint,
  flattenOutline,
  pageLinks,
  type FollowableLink,
  type LinkTarget,
  type OutlineEntry,
  type PageLink,
  type PagePoint,
} from "~/components/pdf/page-links";
import { t } from "~/i18n";
import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { perfMeasure } from "~/lib/perf-marks";

type RenderTask = ReturnType<Pdfjs.PDFPageProxy["render"]>;
// Derived rather than deep-imported from pdfjs-dist/types: those paths are
// not part of the package's export map.
export type TextContent = Awaited<ReturnType<Pdfjs.PDFPageProxy["getTextContent"]>>;
export type TextItem = Extract<TextContent["items"][number], { str: string }>;

/**
 * A TeX installation without outline fonts embeds bitmap ones, which name no
 * characters. pdf.js then reports the raw codes of TeX's T1 encoding, and its
 * quotes, dashes and ligatures sit on control codes no text has otherwise:
 * unmapped, "file" could not be found, copied or matched to its comment.
 */
const T1_CONTROLS: Record<string, string> = {
  "\x10": "\u201c",
  "\x11": "\u201d",
  "\x12": "\u201e",
  "\x13": "\u00ab",
  "\x14": "\u00bb",
  "\x15": "\u2013",
  "\x16": "\u2014",
  "\x19": "\u0131",
  "\x1b": "ff",
  "\x1c": "fi",
  "\x1d": "fl",
  "\x1e": "ffi",
  "\x1f": "ffl",
};
const legible = (content: TextContent): TextContent => {
  for (const it of content.items) {
    if ("str" in it) {
      it.str = it.str.replace(/[\x10-\x1f]/g, (c) => T1_CONTROLS[c] ?? c);
    }
  }
  return content;
};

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
  /** Another document (or none) is open now, also after a recompile that left
   *  the page sizes alone. */
  onDocument: () => void;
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
  /** loadGen of the build in flight, or null. Serializes builds, so a second
   *  call can't create a duplicate layer. Holds the generation because a build
   *  for the previous document must not block the one for the current. */
  textBuildingGen: number | null;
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
  /** The same text for a pass over the whole document: read, not kept. */
  readText(pageNum: number): Promise<TextContent | null>;
  /** Links that lead somewhere; one with a missing target is left out. */
  links(pageNum: number): Promise<PageLink[]>;
  outline(): Promise<OutlineEntry[]>;
  /** PDF space to unscaled page points (top-left origin), rotation included. */
  toPage(pageNum: number): ((x: number, y: number) => number[]) | null;
  dispose(): void;
}

/** Wait before reading a recompiled PDF a second time. */
const RELOAD_RETRY_MS = 600;

const isCancellation = (e: unknown): boolean =>
  !!e &&
  typeof e === "object" &&
  (e as { name?: string }).name === "RenderingCancelledException";

/** A document that is let go of has nobody left who could use the reason. */
const discard = (task: Pdfjs.PDFDocumentLoadingTask | null | undefined): void => {
  task?.destroy().catch(() => {});
};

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

  const extractText = async (n: number): Promise<TextContent | null> => {
    const pg = await getPage(n);
    return pg ? legible(await pg.getTextContent()) : null;
  };

  // Per-load text-content cache: getTextContent is a worker round-trip, and
  // the highlight refinement pass may consult the same page once per thread.
  // Cleared wherever pageProxies is (load + path clear), because a recompile
  // can change page text without changing the layout.
  const textContentCache = new Map<number, Promise<TextContent | null>>();
  const textContent = (n: number): Promise<TextContent | null> => {
    let p = textContentCache.get(n);
    if (!p) {
      const read = extractText(n);
      p = read;
      textContentCache.set(n, read);
      // A failed read must not answer for this page until the next recompile.
      read.catch(() => {
        if (textContentCache.get(n) === read) textContentCache.delete(n);
      });
    }
    return p;
  };

  const readText = (n: number): Promise<TextContent | null> =>
    textContentCache.get(n) ?? extractText(n);

  const toPage = (n: number) => {
    const viewport = pageProxies.get(n)?.getViewport({ scale: 1 });
    return viewport
      ? (x: number, y: number): number[] => viewport.convertToViewportPoint(x, y)
      : null;
  };

  const lookUp = async (
    doc: Pdfjs.PDFDocumentProxy,
    named: string | unknown[],
  ): Promise<PagePoint | null> => {
    const dest = typeof named === "string" ? await doc.getDestination(named) : named;
    const ref: unknown = dest?.[0];
    if (!dest || ref == null) return null;
    const page =
      typeof ref === "number"
        ? ref + 1
        : (doc.cachedPageNumber(ref as { num: number; gen: number }) ??
          (await doc.getPageIndex(ref as { num: number; gen: number })) + 1);
    const convert = doc === docRef ? toPage(page) : null;
    const size = pageSizes[page - 1];
    if (!convert || !size) return null;
    const point = destPoint(dest);
    // An open coordinate is the page's own edge. The other one still goes
    // through the conversion, which is what handles a rotated page.
    const [x = 0, y = 0] = convert(point.x ?? 0, point.y ?? 0);
    const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));
    return {
      page,
      x: point.x === null ? 0 : clamp(x, size.w),
      y: point.y === null ? 0 : clamp(y, size.h),
    };
  };

  // A page of references names the same few places again and again.
  const destinations = new Map<string, Promise<PagePoint | null>>();
  const follow = async (target: LinkTarget): Promise<FollowableLink | null> => {
    if (target.kind === "external") return { url: target.url };
    const doc = docRef;
    if (!doc) return null;
    const { dest } = target;
    const key = typeof dest === "string" ? dest : null;
    let at = key === null ? undefined : destinations.get(key);
    if (!at) {
      // pdf.js rejects on a broken target; the link then leads nowhere.
      at = lookUp(doc, dest).catch(() => null);
      if (key !== null) destinations.set(key, at);
    }
    const point = await at;
    return point && { at: point };
  };

  const links = async (n: number): Promise<PageLink[]> => {
    const page = await getPage(n);
    const convert = toPage(n);
    if (!page || !convert) return [];
    const raw = pageLinks(await page.getAnnotations({ intent: "display" }), convert);
    const followed = await Promise.all(raw.map((l) => follow(l.target)));
    return raw.flatMap(({ rects }, i) => {
      const link = followed[i];
      return link ? [{ ...link, rects }] : [];
    });
  };

  const outline = async (): Promise<OutlineEntry[]> => {
    if (!docRef) return [];
    const entries = flattenOutline(await docRef.getOutline());
    return Promise.all(
      entries.map(async ({ title, level, target }) => ({
        title,
        level,
        link: target ? await follow(target) : null,
      })),
    );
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
    const wanted = () =>
      gen === loadGen && slots.get(pageNum) === slot && visible.has(pageNum);
    let building = false;
    try {
      const page = await getPage(pageNum);
      if (!page || !wanted()) return;
      const viewport = page.getViewport({ scale: s });
      if (slot.textLayer && slot.textGen === gen) {
        slot.textLayer.update({ viewport });
        return;
      }
      // `slot.textLayer` isn't assigned until after the text await, so a second
      // concurrent call (intersection + zoom / recompile fast-path) would slip
      // past the null check above and build a duplicate layer into the same
      // host, leaking the first.
      if (slot.textBuildingGen === gen) return;
      slot.textBuildingGen = gen;
      building = true;
      slot.textLayer?.cancel();
      slot.textLayer = null;
      slot.textHost.replaceChildren();
      const text = await textContent(pageNum);
      // The page may have scrolled out (canvas released) during the await:
      // don't build a live text layer over an unrendered page.
      if (!text || !wanted()) return;
      const tl = new pdfjs.TextLayer({
        textContentSource: text,
        container: slot.textHost,
        viewport,
      });
      slot.textLayer = tl;
      slot.textGen = gen;
      await tl.render();
      if (!wanted()) {
        tl.cancel();
        // Only its own spans: a newer build may already fill this host.
        if (slot.textLayer === tl) clearTextLayer(slot);
        return;
      }
      // A zoom during the build left the baked per-span --scale-x at the old
      // scale: re-layout to the current one.
      const cur = scale();
      if (cur !== s) tl.update({ viewport: page.getViewport({ scale: cur }) });
    } catch {
      // Cancelled, or the page could not be read: the page stays readable as
      // an image, and the next visit or recompile tries again.
    } finally {
      if (building && slot.textBuildingGen === gen) slot.textBuildingGen = null;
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
    textContentCache.delete(pageNum);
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
      inBackground(renderTextLayer(pageNum));
    }
    inBackground(Promise.allSettled(renders).then(() => {
      if (gen !== loadGen) return;
      perfMeasure("pdf-reload-to-rendered", "pdf-reload", `pages=${renders.length}`);
    }));
  };

  const setPages = (sizes: PageSize[], change: PagesChange) => {
    pageSizes = sizes;
    opts.onPages(sizes, change);
  };

  /**
   * Open a document and fetch every page proxy, or null when a newer load took
   * over. Page proxies are cheap (no rasterization); having them all gives
   * every placeholder its true size, so the scrollbar and the scroll math are
   * correct before a single canvas is drawn.
   */
  const open = async (path: string, gen: number) => {
    const bytes = await opts.readFile(path);
    if (gen !== loadGen) return null;
    const buf = new Uint8Array(bytes.byteLength);
    buf.set(bytes);
    const task = pdfjs.getDocument({ data: buf });
    // Until the caller wires it up, nobody else owns the task: destroy it on
    // every way out, or its document and worker leak on each failed load.
    let handedOver = false;
    try {
      const doc = await task.promise;
      if (gen !== loadGen) return null;
      const proxies = await Promise.all(
        Array.from({ length: doc.numPages }, (_, i) => doc.getPage(i + 1)),
      );
      if (gen !== loadGen) return null;
      handedOver = true;
      return { task, doc, proxies };
    } finally {
      if (!handedOver) discard(task);
    }
  };

  /** Swap the opened document in. The previous one stays on screen until here. */
  const adopt = (
    path: string,
    gen: number,
    { task, doc, proxies }: NonNullable<Awaited<ReturnType<typeof open>>>,
  ) => {
    const dims = proxies.map((p) => {
      const vp = p.getViewport({ scale: 1 });
      return { w: vp.width, h: vp.height };
    });
    const prevTask = taskRef;
    taskRef = task;
    docRef = doc;
    pageProxies.clear();
    textContentCache.clear();
    destinations.clear();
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
    opts.onDocument();
    discard(prevTask);
  };

  /** Let go of the document and its pages. */
  const release = () => {
    lastLoadedPath = null;
    resetSlots();
    pageProxies.clear();
    textContentCache.clear();
    destinations.clear();
    docRef = null;
    discard(taskRef);
    taskRef = null;
    setPages([], "replaced");
    opts.onDocument();
  };

  const load = async (path: string) => {
    const gen = ++loadGen;
    const reload = path === lastLoadedPath && pageSizes.length > 0;
    opts.onLoading(true);
    opts.onError(null);
    try {
      let opened;
      try {
        opened = await open(path, gen);
      } catch (e) {
        if (!reload || gen !== loadGen) throw e;
        // The engine may still be writing the file it just told us about.
        await new Promise((r) => setTimeout(r, RELOAD_RETRY_MS));
        if (gen !== loadGen) return;
        opened = await open(path, gen);
      }
      if (opened) adopt(path, gen, opened);
    } catch (e) {
      if (gen !== loadGen) return;
      const reason = describeIpcError(e);
      if (reload) {
        opts.onError(
          t("The new PDF could not be read, so this is still the previous version. {reason}", {
            reason,
          }),
        );
      } else {
        release();
        opts.onError(reason);
      }
    } finally {
      if (gen === loadGen) opts.onLoading(false);
    }
  };

  const clear = () => {
    ++loadGen;
    release();
    // The load this interrupts no longer reports its own end.
    opts.onLoading(false);
    opts.onError(null);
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
        textBuildingGen: null,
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
      if (visible.has(pageNum)) inBackground(renderTextLayer(pageNum));
    },
    setVisible(pageNum, isVisible) {
      if (!slots.has(pageNum)) return;
      if (isVisible) {
        visible.add(pageNum);
        inBackground(renderPage(pageNum));
        inBackground(renderTextLayer(pageNum));
      } else {
        visible.delete(pageNum);
        unrenderPage(pageNum);
      }
    },
    rescale() {
      for (const pageNum of [...visible]) {
        inBackground(renderPage(pageNum));
        inBackground(renderTextLayer(pageNum));
      }
    },
    textContent,
    readText,
    links,
    outline,
    toPage,
    dispose() {
      ++loadGen;
      for (const slot of slots.values()) {
        slot.task?.cancel();
        slot.textLayer?.cancel();
      }
      discard(taskRef);
    },
  };
}
