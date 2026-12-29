import { msg, t, tn } from "~/i18n";
import { perfRecord } from "~/lib/perf-marks";
import { readFile } from "@tauri-apps/plugin-fs";
import { AlertTriangle, ListTodo, Loader2, MessageSquare, Play } from "lucide-solid";
// The legacy build, deliberately: the modern build references the `Iterator`
// global at module eval, which WKWebView only gained in Safari 18.4 — on any
// older macOS the import itself throws and the editor screen never mounts.
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
// Vite-resolves the worker file to a URL and serves it as a separate chunk.
import workerSrc from "pdfjs-dist/legacy/build/pdf.worker.mjs?url";
import "~/components/pdf/pdf-text-layer.css";
import type { Component, JSX, ParentComponent } from "solid-js";
import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  untrack,
} from "solid-js";
import type { EditorCommand } from "~/adapters/types";
import { PDF_COMMANDS } from "~/commands/pdf-commands";
import { registerCommand, unregisterCommand } from "~/commands/registry";
import { AiView } from "~/components/editor/AiView";
import { LogsView } from "~/components/editor/LogsDrawer";
import { PdfFindBar } from "~/components/pdf/PdfFindBar";
import { PdfOutlinePanel } from "~/components/pdf/PdfOutlinePanel";
import { LinkLayer, SearchLayer } from "~/components/pdf/PdfPageLayers";
import { PdfToolbar } from "~/components/pdf/PdfToolbar";
import { locateAnchorRects, textLineRect, type PtRect } from "~/components/pdf/annotation-rects";
import {
  currentOutlineIndex,
  linkAt,
  type FollowableLink,
  type OutlineEntry,
  type PageLink,
} from "~/components/pdf/page-links";
import { foldPage, matchRects, type TextMatch } from "~/components/pdf/page-text";
import { createPdfSearch, textRuns } from "~/components/pdf/pdf-search";
import { createRenderEngine, type PageSize } from "~/components/pdf/render-engine";
import { projectOfPdf, readSavedZoom, writeSavedZoom } from "~/components/pdf/saved-zoom";
import { computeFitScale, stepZoom, type ZoomMode } from "~/components/pdf/zoom";
import { Button } from "~/components/primitives/Button";
import { aiAssistantEnabled } from "~/integrations/ai/actions";
import { openDocumentLink } from "~/lib/external-link";
import { inBackground } from "~/lib/in-background";
import { pageScale } from "~/lib/interface-size";
import { matches as matchesShortcut } from "~/lib/shortcuts";
import { setPdfControls } from "~/stores/pdf-controls-store";
import { editorSettings } from "~/stores/settings-store";
import { isTabletViewport } from "~/stores/viewport-store";
import { isDarkTheme, theme } from "~/themes/theme-store";
import { animations, previewMode, setPreviewMode } from "~/stores/ui-store";

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;

import type { PdfAnnotation, CreateThreadInput } from "~/lib/pdf-annotations/types";
import { recordError } from "~/lib/telemetry";
export type { PdfAnnotation, CreateThreadInput };

export interface PdfViewerProps {
  /** Absolute path on disk. Reloaded whenever it changes (or version bumps). */
  path: string | null;
  /** Bump to force a reload while keeping the same path (after a recompile). */
  version?: number;
  /** Triggered when the user clicks the toolbar Recompile button. */
  onCompile?: () => void;
  /** Whether a compile is currently running (drives the button state). */
  compiling?: boolean;
  /** Cancels the in-flight compile — turns the compile button into Stop.
   *  Absent in the detached preview, which keeps the plain busy state. */
  onCancelCompile?: () => void;
  /** The running compile downloads packages first. */
  downloadingPackages?: boolean;
  /** Epoch ms of the running compile's start; null when idle. Drives the
   *  elapsed ticker next to the compile button (hidden when absent). */
  compileStartedAt?: number | null;
  /** The PDF on screen predates a failed compile — shows the stale ribbon. */
  stale?: boolean;
  /** The PDF was restored from disk at open, nothing compiled yet this session. */
  fromLastBuild?: boolean;
  /** The PDF holds the drafted chapter and not the whole document. */
  chapterOnly?: boolean;
  /** Opens the errors surface from the stale ribbon's "View errors". */
  onShowErrors?: () => void;
  /**
   * Inverse-search hook. Fires when the user clicks (or shift-clicks,
   * depending on the parent's policy) on a page. `x` and `y` are in PDF
   * points relative to that page's top-left corner — exactly what
   * `synctex edit` expects.
   */
  onPageClick?: (page: number, x: number, y: number, selectedText?: string) => void;
  /**
   * Forward-search target. When this signal changes, scroll to (page, y).
   * `y` is in PDF points from the top of that page; the viewer converts
   * to CSS pixels using the current zoom scale. A non-null `generation`
   * field guarantees re-firing on identical (page, y) repeats.
   */
  scrollTarget?: { page: number; y: number; generation: number } | null;
  /**
   * Reports the current viewport-top position (1-based page + PDF-point y) as
   * the user scrolls, so the host can inverse-search it into a source line for
   * the reload content anchor.
   */
  onViewportTop?: (page: number, y: number) => void;
  /**
   * Read-and-clear the pending scroll content anchor (a source line captured
   * at compile start) after a reload. Returning null falls back to the raw
   * scrollTop restore.
   */
  consumeScrollAnchor?: () => { relPath: string; line: number } | null;
  /** Forward-search an anchored source line to its position in the new PDF. */
  resolveScrollAnchor?: (
    relPath: string,
    line: number,
  ) => Promise<{ page: number; y: number } | null>;
  /**
   * Create a review/TODO thread from the current PDF text selection. When
   * absent, the selection chip's Comment/TODO actions are hidden (e.g. a
   * read-only host). The host owns SyncTeX inverse + source anchoring.
   */
  onCreateThread?: (input: CreateThreadInput) => void;
  /** Open the review panel targeted at a thread (highlight click). */
  onOpenThread?: (threadId: string) => void;
  /** Thread highlights to paint over the pages (E10c). */
  annotations?: PdfAnnotation[];
  /** Opens a web or mail link of the document. Defaults to asking the user
   *  here; the detached window hands it to the main one, which may ask. */
  onOpenLink?: (url: string) => void;
  /**
   * Embedded/detached-window mode: hides the Export menu and the Console/AI
   * toggles (the detached preview window is PDF-only, with no file dialogs or
   * editor-store-backed panes).
   */
  embedded?: boolean;
  /** No toolbar and narrow margins. The controls are elsewhere on the screen,
   *  see pdf-controls-store.ts. */
  bare?: boolean;
}

/** Where each PDF was left, so that Settings, the library or another project in
 *  between do not lose the reader's place. */
const places = new Map<string, PagePlace>();

/** A page and PDF points below its top. */
interface PagePlace {
  page: number;
  y: number;
  /** Points from its left edge that are in the middle of the pane. */
  x?: number;
}

/** A place on or next to a page: points into it, and pixels beside it, because
 *  the gaps around the pages do not grow with them. */
interface Offset {
  inside: number;
  beside: number;
}
const offsetFrom = (px: number, size: number, scale: number): Offset => {
  const inside = Math.min(Math.max(px, 0), size);
  return { inside: inside / scale, beside: px - inside };
};

interface RowLayout {
  tops: number[];
  heights: number[];
  lefts: number[];
  widths: number[];
}

/** Bounds of a zoom by hand. */
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 4;
const REDRAW_DELAY_MS = 120;

/** Pre-render this many CSS px above/below the viewport so a quick scroll
 *  doesn't reveal blank pages before they paint. */
const RENDER_MARGIN_PX = 800;

/** Approx one text line in PDF points — the vertical extent of a thread
 *  highlight band (SyncTeX resolves to a line, not a glyph box) and the
 *  tolerance for click hit-testing it. Fallback only: refined word rects and
 *  the SyncTeX hbox render (and hit-test) at their own geometry. */
const HIGHLIGHT_BAND_PT = 13;

/** Slop in pt around refined rects / the SyncTeX box when hit-testing clicks —
 *  a glyph-tight target would be unclickable. */
const HIT_SLOP_PT = 3;

/** A click that means something waits this long for a second one, which makes
 *  it a double-click (inverse search) instead. */
const DOUBLE_CLICK_MS = 250;

/** Room left above a place the view jumps to, in CSS px. */
const JUMP_MARGIN_PX = 60;

/** The search bar covers this much at the top when it takes two rows. */
const FIND_BAR_PX = 84;

/** Places the Back control remembers. */
const MAX_BACK = 50;

/** Longest selection that is taken over into the search box. */
const MAX_SEED = 100;

const textContext = document.createElement("canvas").getContext("2d");
/** Relative width of some text; only ratios within one font are used. */
const textWidth = (text: string, fontFamily: string): number => {
  if (!textContext) return text.length;
  const font = `100px ${fontFamily}`;
  if (textContext.font !== font) textContext.font = font;
  return textContext.measureText(text).width;
};

/**
 * The compiled document, with its toolbar, search, outline and links.
 *
 * Pages stack vertically. Rendering is virtualized: every page gets a
 * placeholder sized to its real dimensions (so the scrollbar + scroll
 * positions are correct), but only pages near the viewport own a rendered
 * canvas. Off-screen canvases are released to bound memory — a 300pp thesis
 * at dpr 2-3 would otherwise allocate hundreds of MB and OOM mobile webviews.
 * Scroll position and zoom are retained across recompiles.
 */
export const PdfViewer: Component<PdfViewerProps> = (props) => {
  let scrollEl: HTMLDivElement | undefined;
  let rootRef: HTMLDivElement | undefined;
  // Unscaled (scale=1) page dimensions in PDF points; placeholder CSS size is
  // these times the current zoom scale. Drives the layout + scrollbar.
  const [pageSizes, setPageSizes] = createSignal<PageSize[]>([]);
  // A project opens at the zoom it was last read at, else at the default.
  const startZoom = (path: string | null): ZoomMode =>
    (path ? readSavedZoom(path) : null) ?? editorSettings().pdfDefaultZoom;
  // The zoom *intent*: a numeric percentage, or a fit mode that recomputes
  // `scale` from the container size. `scale` stays the rendering truth.
  const [zoomMode, setZoomMode] = createSignal<ZoomMode>(startZoom(props.path));
  const seed = untrack(zoomMode);
  const [scale, setScale] = createSignal(typeof seed === "number" ? seed / 100 : 1);
  // Bumped by a ResizeObserver on the scroll container so fit modes re-apply.
  const [containerSize, setContainerSize] = createSignal(0);
  const scrollBehavior = (): ScrollBehavior =>
    !animations() ||
    (typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches)
      ? "auto"
      : "smooth";

  // When the AI master switch flips off while the chat is showing, fall back to
  // the PDF so the pane never strands on a hidden mode. The one shared
  // predicate every AI surface derives from.
  const aiEnabled = aiAssistantEnabled;
  createEffect(() => {
    if (!aiEnabled() && previewMode() === "ai") setPreviewMode("pdf");
  });
  const [loading, setLoading] = createSignal(false);
  const [err, setErr] = createSignal<string | null>(null);

  const [currentPage, setCurrentPage] = createSignal(1);
  // What the reader is at: 1-based page and points into it.
  const [readingAt, setReadingAt] = createSignal({ page: 1, y: 0 });
  // Bumps when another document is open, also when its page sizes are the same.
  const [documentId, setDocumentId] = createSignal(0);
  // Pages in or near the viewport, for the layers that only those need.
  const [visiblePages, setVisiblePages] = createSignal<ReadonlySet<number>>(new Set());
  const [highlight, setHighlight] = createSignal<
    { page: number; yCss: number } | null
  >(null);
  /** Where to be after the reload that is under way. */
  let saved: number | PagePlace = 0;
  /** The PDF whose pages are laid out, which `props.path` runs ahead of. */
  let laidOut: string | null = null;
  // Behind the logs or the chat the pages are not displayed. An element in that
  // state has no size, reports 0 and ignores a new position.
  let lastTop = 0;
  let whenShown: number | PagePlace | null = null;
  const isShown = () => (scrollEl?.clientHeight ?? 0) > 0;
  const position = () => whenShown ?? (scrollEl && isShown() ? scrollEl.scrollTop : lastTop);
  const moveTo = (to: number | PagePlace) => {
    if (!scrollEl || !isShown()) {
      whenShown = to;
      return;
    }
    whenShown = null;
    const top =
      typeof to === "number"
        ? to
        : (getRowLayout()?.tops[to.page - 1] ?? 0) + to.y * scale();
    scrollEl.scrollTop = Math.max(0, top);
    if (typeof to === "number" || to.x === undefined) return;
    const left = (getRowLayout()?.lefts[to.page - 1] ?? 0) + to.x * scale();
    scrollEl.scrollLeft = Math.max(0, left - scrollEl.clientWidth / 2);
  };
  createEffect(
    on(
      () => previewMode() === "pdf",
      (shown) => {
        if (!shown) return;
        requestAnimationFrame(() => {
          if (whenShown !== null) moveTo(whenShown);
          trackScrollPage();
        });
      },
      { defer: true },
    ),
  );
  // The point of the pane that the next zoom keeps in place: the pointer, or
  // the middle between two fingers. Without one it is the top of the pane.
  let zoomPoint: { x: number; y: number } | null = null;
  /** What was at that point before the zoom that is under way. */
  let zoomAnchor: {
    at: { x: number; y: number };
    page: number;
    x: Offset;
    y: Offset;
  } | null = null;
  let redrawTimer: number | undefined;
  let observer: IntersectionObserver | null = null;

  // Cap device-pixel-ratio on small/touch viewports — full dpr on a 3× phone
  // panel is the OOM lever; 2× is visually indistinguishable at those sizes.
  const renderDpr = (): number =>
    Math.min(window.devicePixelRatio || 1, isTabletViewport() ? 2 : 3) * pageScale();

  // PDF.js refuses (or silently blanks) canvases above its pixel guard — 2^25
  // on desktop defaults, and iOS webviews cap lower still (~16.7 Mpx). Scale
  // dpr down so width*height*dpr² stays inside the budget: a tablet at
  // 400%/dpr2 otherwise asks for ~32 Mpx and renders an empty page.
  const clampedDpr = (w: number, h: number): number => {
    const dpr = renderDpr();
    const budget = isTabletViewport() ? 1 << 23 : 1 << 25;
    const px = w * h * dpr * dpr;
    return px <= budget ? dpr : Math.max(0.25, dpr * Math.sqrt(budget / px));
  };

  const engine = createRenderEngine({
    pdfjs,
    readFile,
    scale,
    dpr: clampedDpr,
    onPages: (sizes, change) => {
      const before = typeof saved === "number" ? topmostPageAt(saved) : null;
      setPageSizes(sizes);
      if (change === "replaced") {
        setBackStack([]);
        laidOut = sizes.length > 0 ? untrack(() => props.path) : null;
        // A new one starts above its first page, with the middle of it in view.
        const start = { page: 1, y: -100, x: (sizes[0]?.w ?? 0) / 2 };
        saved = (laidOut && places.get(laidOut)) || start;
      }
      if (sizes.length > 0) restoreScrollAfterReload(before, engine.generation());
    },
    onDocument: () => {
      setDocumentId((n) => n + 1);
      search.documentChanged();
    },
    onLoading: setLoading,
    onError: setErr,
  });

  const onIntersect: IntersectionObserverCallback = (entries) => {
    const next = new Set(visiblePages());
    for (const entry of entries) {
      const pageNum = Number((entry.target as HTMLElement).dataset.pidx);
      if (!pageNum) continue;
      engine.setVisible(pageNum, entry.isIntersecting);
      if (entry.isIntersecting) next.add(pageNum);
      else next.delete(pageNum);
    }
    setVisiblePages(next);
  };

  // Track the page under the reader's eye during free scrolling so the toolbar
  // indicator follows along (and prev/next anchor off it). State-only: this
  // never scrolls — setPage stays the scrolling setter for the nav buttons and
  // SyncTeX, so it can't fight forward-search or recompile scroll retention.
  //
  // Programmatic smooth scrolls DO fire scroll events, though — without a
  // hold, the tracker regresses the indicator to every page the animation
  // passes through, and a second quick "next" click re-targets a transit page.
  // Holders pass their destination; tracking resumes when the probe reaches it
  // (or after a timeout, in case the flight is interrupted).
  let scrollRaf = 0;
  let heldTarget: number | null = null;
  let holdTimer: number | undefined;
  const holdScrollTracking = (target: number) => {
    heldTarget = target;
    window.clearTimeout(holdTimer);
    holdTimer = window.setTimeout(() => {
      heldTarget = null;
    }, 1000);
  };
  // Page-row geometry cache: one DOM read per layout change instead of a
  // querySelectorAll walk per scroll frame. Rows are the <For> boxes in page
  // order, so index i ↔ page i+1. Reads happen inside scroll/rAF handlers,
  // i.e. post-layout; the effect below invalidates on anything that can move
  // rows (page set, zoom, pane resize).
  let rowLayout: RowLayout | null = null;
  const getRowLayout = (): RowLayout | null => {
    if (rowLayout) return rowLayout;
    if (!scrollEl || !isShown()) return null;
    const boxes = [...scrollEl.querySelectorAll<HTMLElement>("[data-page]")];
    if (boxes.length === 0) return null;
    rowLayout = {
      tops: boxes.map((box) => box.offsetTop),
      heights: boxes.map((box) => box.offsetHeight),
      lefts: boxes.map((box) => box.offsetLeft),
      widths: boxes.map((box) => box.offsetWidth),
    };
    return rowLayout;
  };
  createEffect(() => {
    pageSizes();
    scale();
    containerSize();
    rowLayout = null;
  });

  /** Last row whose top sits at or above `y`, as a 1-based page (1 when above all). */
  const pageIndexAt = (tops: number[], y: number): number => {
    let lo = 0;
    let hi = tops.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (tops[mid] <= y) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans + 1;
  };

  const trackScrollPage = () => {
    // The page moved away under the pointer; a focused link is still there.
    if (!document.activeElement?.matches("[role=link]")) setShownLink(null);
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      if (!scrollEl || !isShown()) return;
      const layout = getRowLayout();
      if (!layout) return;
      lastTop = scrollEl.scrollTop;
      // The page ~35% down the viewport reads as "the page you're on" — the
      // top edge flips too early, the midpoint too late on short viewports.
      // A probe inside a gap resolves to the page above (binary search takes
      // the last row starting at or above the probe line).
      const y = scrollEl.scrollTop + scrollEl.clientHeight * 0.35;
      let page = pageIndexAt(layout.tops, y);
      // A short trailing page can leave the probe stuck on its predecessor at
      // max scroll — pinned to the bottom means the last page, full stop.
      const atEnd =
        scrollEl.scrollTop + scrollEl.clientHeight >= scrollEl.scrollHeight - 1;
      if (atEnd) page = layout.tops.length;
      // Where a jump puts its target, so the section jumped to is the current one.
      const line = scrollEl.scrollTop + JUMP_MARGIN_PX + 2;
      const linePage = pageIndexAt(layout.tops, line);
      setReadingAt(
        atEnd
          ? { page, y: Number.POSITIVE_INFINITY }
          : { page: linePage, y: (line - layout.tops[linePage - 1]) / scale() },
      );
      if (heldTarget !== null) {
        if (page !== heldTarget) return;
        heldTarget = null;
        window.clearTimeout(holdTimer);
      }
      setCurrentPage(page);
      // Keep the viewport-top position (page + PDF-point y) current so the
      // compile flow can inverse-search it into a source line for the scroll
      // content anchor. The TOP edge, not the 35% probe, is what the reader is
      // looking at; convert the px offset into that page to PDF points.
      const topPage = pageIndexAt(layout.tops, scrollEl.scrollTop);
      const yPts = Math.max(0, (scrollEl.scrollTop - layout.tops[topPage - 1]) / scale());
      props.onViewportTop?.(topPage, yPts);
      if (laidOut) {
        const middle = scrollEl.scrollLeft + scrollEl.clientWidth / 2;
        const x = (middle - layout.lefts[topPage - 1]) / scale();
        places.set(laidOut, { page: topPage, y: yPts, x });
      }
    });
  };

  /** One step of a zoom by hand, around a point of the window. */
  const zoomAround = (wanted: number, clientX: number, clientY: number) => {
    if (!scrollEl || pageSizes().length === 0) return;
    const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, wanted));
    if (next === untrack(scale)) return;
    const rect = scrollEl.getBoundingClientRect();
    zoomPoint = { x: clientX - rect.left, y: clientY - rect.top };
    // A number, so that it lets go of Fit width and Fit page.
    chooseZoom(next * 100);
    zoomPoint = null;
  };

  // Ctrl/Cmd+wheel zooms the PDF pane — preventDefault deliberately shadows
  // the webview's global ctrl+scroll zoom inside this pane only; wheel without
  // the modifier stays native scroll. Steps are multiplicative (smooth for
  // both mouse notches and trackpad pinch, which webviews deliver as
  // ctrl+wheel).
  const onWheelZoom = (e: WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    zoomAround(untrack(scale) * Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY);
  };

  // WebKit (WKWebView/Safari) delivers trackpad pinch as proprietary gesture
  // events carrying a cumulative `scale`, never as the ctrl+wheel Chromium
  // synthesizes — without these listeners the PDF pane has no pinch zoom on
  // macOS. `GestureEvent` doesn't exist in lib.dom or off WebKit, hence the
  // local shape and the feature-gated registration.
  let gestureBaseScale: number | null = null;
  const onGestureStart = (e: Event) => {
    e.preventDefault();
    gestureBaseScale = untrack(scale);
  };
  const onGestureChange = (e: Event) => {
    e.preventDefault();
    if (gestureBaseScale === null) return;
    const g = e as Event & { scale: number; clientX: number; clientY: number };
    zoomAround(gestureBaseScale * g.scale, g.clientX, g.clientY);
  };
  const onGestureEnd = (e: Event) => {
    e.preventDefault();
    gestureBaseScale = null;
  };
  const hasGestureEvents = typeof window !== "undefined" && "GestureEvent" in window;

  // Two fingers on a touch screen, where there are no gesture events. What was
  // between the fingers stays between them, so they move the page as well.
  let pinch: { distance: number; scale: number; x: number; y: number } | null = null;
  const onTouch = (e: TouchEvent) => {
    if (e.touches.length !== 2) {
      pinch = null;
      return;
    }
    // Otherwise the first finger scrolls, and the browser keeps the moves of
    // both to itself.
    e.preventDefault();
    const [a, b] = e.touches;
    const x = (a.clientX + b.clientX) / 2;
    const y = (a.clientY + b.clientY) / 2;
    const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (!pinch) {
      pinch = { distance: Math.max(distance, 1), scale: untrack(scale), x, y };
      return;
    }
    if (scrollEl) {
      scrollEl.scrollTop -= y - pinch.y;
      scrollEl.scrollLeft -= x - pinch.x;
    }
    pinch.x = x;
    pinch.y = y;
    zoomAround((pinch.scale * distance) / pinch.distance, x, y);
  };
  const TOUCH_EVENTS = ["touchstart", "touchmove", "touchend", "touchcancel"] as const;

  // Ref on the scroll container. It's the IntersectionObserver root and mounts
  // exactly once (the AI/console panes overlay it rather than unmounting it),
  // so the observer + slots stay stable across preview-mode switches.
  let resizeObs: ResizeObserver | undefined;
  let resizeRaf = 0;
  const setScrollEl = (el: HTMLDivElement) => {
    scrollEl = el;
    el.addEventListener("scroll", trackScrollPage, { passive: true });
    // Non-passive on purpose: the handler preventDefault()s modifier-wheel.
    el.addEventListener("wheel", onWheelZoom, { passive: false });
    if (hasGestureEvents) {
      el.addEventListener("gesturestart", onGestureStart);
      el.addEventListener("gesturechange", onGestureChange);
      el.addEventListener("gestureend", onGestureEnd);
    } else {
      for (const type of TOUCH_EVENTS) el.addEventListener(type, onTouch, { passive: false });
    }
    observer?.disconnect();
    observer = new IntersectionObserver(onIntersect, {
      root: el,
      rootMargin: `${RENDER_MARGIN_PX}px 0px`,
      threshold: 0,
    });
    for (const host of el.querySelectorAll("[data-pidx]")) observer.observe(host);
    // Drive fit-mode recomputation on pane resize (rAF-coalesced so a drag
    // doesn't thrash). Only fit modes read containerSize().
    resizeObs?.disconnect();
    resizeObs = new ResizeObserver(() => {
      if (resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        setContainerSize((n) => n + 1);
      });
    });
    resizeObs.observe(el);
  };

  const registerPage = (pageNum: number, host: HTMLElement) => {
    const release = engine.addPage(pageNum, host);
    observer?.observe(host);
    onCleanup(() => {
      observer?.unobserve(host);
      release();
      if (untrack(visiblePages).has(pageNum)) {
        setVisiblePages((v) => {
          const next = new Set(v);
          next.delete(pageNum);
          return next;
        });
      }
    });
  };

  // Which page row sits at scroll offset `y`, and how far into it — the
  // before/after pair around a layout-changing reload quantifies the scroll
  // drift the raw scrollTop restore causes (Phase 0 baseline metric).
  const topmostPageAt = (y: number): { page: number; offset: number } | null => {
    const layout = getRowLayout();
    if (!layout) return null;
    const page = pageIndexAt(layout.tops, y);
    return { page, offset: y - layout.tops[page - 1] };
  };

  // Restore the viewport after a reload. The raw scrollTop goes back first
  // (immediate, no flash), then — if the compile flow captured a SyncTeX
  // content anchor (the source line that was at the viewport top) — the
  // position is refined to wherever that line landed in the new PDF, so the
  // reader keeps looking at the same content even when the page count shifted
  // above them. Falls back silently to the raw restore when no anchor is
  // available (no SyncTeX, or the lookup missed).
  const restoreScrollAfterReload = (
    before: { page: number; offset: number } | null,
    gen: number,
  ) => {
    requestAnimationFrame(() => {
      if (!scrollEl || gen !== engine.generation()) return;
      moveTo(saved);
      // The position may be the same number on another page, without an event.
      trackScrollPage();
      const after = topmostPageAt(scrollEl.scrollTop);
      if (before && after) {
        perfRecord(
          "pdf-reload-scroll-drift",
          Math.abs(after.page - before.page),
          `before=p${before.page}+${Math.round(before.offset)}px after=p${after.page}+${Math.round(after.offset)}px`,
        );
      }
      const anchor = props.consumeScrollAnchor?.();
      const resolve = props.resolveScrollAnchor;
      if (!anchor || !resolve) return;
      void resolve(anchor.relPath, anchor.line).then((loc) => {
        if (!loc || !scrollEl || gen !== engine.generation()) return;
        if (loc.page < 1 || loc.page > pageSizes().length) return;
        // Put the anchored source line ~60px below the viewport top, matching
        // the forward-search scroll target's framing.
        moveTo({ page: loc.page, y: loc.y - 60 / scale() });
        const settled = topmostPageAt(scrollEl.scrollTop);
        if (before && settled) {
          // `ms` = pages the anchor moved to keep the reader's source line in
          // view (i.e. how far the content shifted — and how far a raw
          // scrollTop restore would have left them off). The reader's exact
          // line is now at the viewport top, so residual reading drift is ~0.
          perfRecord(
            "pdf-reload-anchor-follow",
            Math.abs(settled.page - before.page),
            `anchored ${anchor.relPath}:${anchor.line} p${before.page}->p${settled.page}`,
          );
        }
      }).catch((e: unknown) => recordError("pdf-scroll", "following the text failed", e));
    });
  };

  // Initial + path changes: reload the doc.
  createEffect(
    on(
      () => [props.path, props.version ?? 0] as const,
      ([path]) => {
        saved = position();
        if (!path) {
          engine.clear();
          return;
        }
        inBackground(engine.load(path));
      },
    ),
  );

  // The size of the interface changed, and with it how many pixels a page gets.
  createEffect(on(pageScale, () => engine.rescale(), { defer: true }));

  // Zoom changes: the placeholder sizes update reactively (they read scale()),
  // so the layout reflows on its own; here we anchor the scroll position to the
  // pre-zoom content and re-render the pages currently in the buffer.
  createEffect(
    on(
      scale,
      (s) => {
        if (!engine.hasDocument()) return;
        const layout = getRowLayout();
        if (scrollEl && zoomAnchor && layout) {
          const { at, page, x, y } = zoomAnchor;
          scrollEl.scrollTop = layout.tops[page - 1] + y.inside * s + y.beside - at.y;
          scrollEl.scrollLeft = layout.lefts[page - 1] + x.inside * s + x.beside - at.x;
        }
        // A zoom by hand is many small steps. The pages are stretched on the
        // way and drawn again once it pauses.
        window.clearTimeout(redrawTimer);
        if (zoomPoint) redrawTimer = window.setTimeout(engine.rescale, REDRAW_DELAY_MS);
        else engine.rescale();
        // Pages move without a scroll event when the view is at the top.
        trackScrollPage();
      },
      { defer: true },
    ),
  );

  const applyScale = (s: number) => {
    const cur = untrack(scale);
    if (s === cur) return;
    const layout = getRowLayout();
    zoomAnchor = null;
    if (scrollEl && layout) {
      const at = zoomPoint ?? { x: scrollEl.clientWidth / 2, y: 0 };
      const [x, y] = [scrollEl.scrollLeft + at.x, scrollEl.scrollTop + at.y];
      const page = pageIndexAt(layout.tops, y);
      const i = page - 1;
      zoomAnchor = {
        at,
        page,
        x: offsetFrom(x - layout.lefts[i], layout.widths[i], cur),
        y: offsetFrom(y - layout.tops[i], layout.heights[i], cur),
      };
    } else if (scrollEl && !isShown() && laidOut) {
      // The place is taken up again when the pages come back.
      whenShown ??= places.get(laidOut) ?? null;
    }
    // Not left to the effect above, which can run after the one that needs it.
    rowLayout = null;
    setScale(s);
  };
  let zoomSaveTimer: number | undefined;
  let saveZoom: (() => void) | undefined;
  let chosenWithoutPdf = false;
  // A choice of the user's, as opposed to the zoom a project starts with. A
  // wheel zoom arrives in many small steps, so the write waits for the last.
  const chooseZoom = (mode: ZoomMode) => {
    setZoomMode(mode);
    const { path } = props;
    chosenWithoutPdf = !path;
    if (!path) return;
    saveZoom = () => {
      window.clearTimeout(zoomSaveTimer);
      saveZoom = undefined;
      writeSavedZoom(path, mode);
    };
    window.clearTimeout(zoomSaveTimer);
    zoomSaveTimer = window.setTimeout(saveZoom, 300);
  };
  onCleanup(() => saveZoom?.());
  createEffect(
    on(
      () => props.path,
      (path, before) => {
        if (!path || (before && projectOfPdf(before) === projectOfPdf(path))) return;
        saveZoom?.();
        // Picked in the empty pane, before the first compile.
        if (chosenWithoutPdf) chooseZoom(zoomMode());
        else setZoomMode(startZoom(path));
      },
      { defer: true },
    ),
  );
  // Resolve zoomMode → scale. Numeric applies directly; fit modes compute from
  // the container + current page and re-apply on container resize / doc reload.
  // currentPage is read untracked so scrolling across differently-sized pages
  // doesn't re-fit (which would jitter).
  createEffect(() => {
    const mode = zoomMode();
    if (typeof mode === "number") {
      applyScale(mode / 100);
      return;
    }
    containerSize();
    const sizes = pageSizes();
    // Behind the logs there is no size to fit to. It changes when they go.
    if (!scrollEl || !isShown() || sizes.length === 0) return;
    const page = sizes[untrack(currentPage) - 1] ?? sizes[0];
    applyScale(computeFitScale(scrollEl, page, mode, props.bare));
  });

  // Forward-search: scroll to (page, y) and pulse a highlight ribbon. The
  // scroll container is the page boxes' offsetParent (it's positioned), so
  // offsetTop maps straight into scrollTop space.
  createEffect(
    on(
      () => props.scrollTarget?.generation ?? 0,
      () => {
        const t = props.scrollTarget;
        if (!t || !scrollEl) return;
        const pageEl = scrollEl.querySelector<HTMLElement>(
          `[data-page="${t.page}"]`,
        );
        if (!pageEl) return;
        if (!isShown()) {
          // Asked for from the editor while the logs or the chat are here.
          moveTo({ page: t.page, y: t.y - JUMP_MARGIN_PX / scale() });
          setPreviewMode("pdf");
          pulse(t.page, t.y);
          return;
        }
        // The margin keeps the target off the top edge of the viewport.
        scrollEl.scrollTo({
          top: Math.max(0, pageEl.offsetTop + t.y * scale() - JUMP_MARGIN_PX),
          behavior: scrollBehavior(),
        });
        setCurrentPage(t.page);
        holdScrollTracking(t.page);
        pulse(t.page, t.y);
      },
      { defer: true },
    ),
  );

  // ----- Jumps inside the document, and the way back -----
  const [backStack, setBackStack] = createSignal<
    { page: number; y: number; left: number }[]
  >([]);

  /** Mark a line for a moment, so the eye finds it after the page moved. */
  const pulse = (page: number, y: number) => {
    const mark = { page, yCss: y * scale() };
    setHighlight(mark);
    window.setTimeout(() => setHighlight((h) => (h === mark ? null : h)), 1600);
  };

  const rememberPlace = () => {
    const at = scrollEl && topmostPageAt(scrollEl.scrollTop);
    if (!at || !scrollEl) return;
    const place = {
      page: at.page,
      y: at.offset / scale(),
      left: scrollEl.scrollLeft / scale(),
    };
    setBackStack((stack) => [...stack.slice(1 - MAX_BACK), place]);
  };

  /** Scroll so that `y` points into `page` is at the top edge, less `margin`. */
  const scrollToPlace = (page: number, y: number, margin: number, left?: number) => {
    const layout = getRowLayout();
    if (!scrollEl || !layout) return;
    const target = Math.min(layout.tops.length, Math.max(1, page));
    const top = Math.max(0, layout.tops[target - 1] + y * scale() - margin);
    // A long flight would draw every page on the way.
    const far = Math.abs(top - scrollEl.scrollTop) > 3 * scrollEl.clientHeight;
    setCurrentPage(target);
    holdScrollTracking(target);
    scrollEl.scrollTo({ top, left, behavior: far ? "auto" : scrollBehavior() });
  };

  const followLink = (link: FollowableLink) => {
    if ("url" in link) {
      (props.onOpenLink ?? openDocumentLink)(link.url);
      return;
    }
    rememberPlace();
    scrollToPlace(link.at.page, link.at.y, JUMP_MARGIN_PX);
    pulse(link.at.page, link.at.y);
    // A link that was chosen by keyboard scrolls away, and the focus with it.
    if (document.activeElement?.matches("[role=link]")) focusPages();
  };

  const goBack = () => {
    const stack = backStack();
    const place = stack[stack.length - 1];
    if (!place) return;
    setBackStack(stack.slice(0, -1));
    scrollToPlace(place.page, place.y, 0, place.left * scale());
    // The last step back takes its button away.
    if (stack.length === 1) focusPages();
  };

  // ----- Links on the pages -----
  const linksOnPage = new Map<number, PageLink[]>();
  const [shownLink, setShownLink] = createSignal<PageLink | null>(null);
  const linkUnder = (e: MouseEvent): PageLink | null => {
    const pageEl = (e.target as Element | null)?.closest<HTMLElement>("[data-page]");
    const links = pageEl && linksOnPage.get(Number(pageEl.dataset.page));
    if (!links) return null;
    const rect = pageEl.getBoundingClientRect();
    return linkAt(links, (e.clientX - rect.left) / scale(), (e.clientY - rect.top) / scale());
  };
  const linkLabel = (link: PageLink) =>
    "url" in link ? link.url : t("Go to page {page}", { page: link.at.page });

  const focusPages = () => scrollEl?.focus({ preventScroll: true });

  // The search bar and the outline leave and come back with the pages, for
  // example when a good build replaces the log. Only one that the user just
  // opened may take the keyboard, or typing in the editor would end up in it.
  let justOpened = false;
  const takesFocus = () => {
    const opened = justOpened;
    justOpened = false;
    return opened;
  };

  // ----- Outline -----
  const [outline, setOutline] = createSignal<OutlineEntry[]>([]);
  const [outlineOpen, setOutlineOpen] = createSignal(false);
  createEffect(
    on(documentId, () => {
      const gen = engine.generation();
      // The previous outline stays until the new one is read, so a recompile
      // does not make the panel blink.
      const show = (entries: OutlineEntry[]) => {
        if (gen === engine.generation()) setOutline(entries);
      };
      engine.outline().then(show, () => show([]));
    }),
  );
  const outlineIndex = createMemo(() =>
    outlineOpen() ? currentOutlineIndex(outline(), readingAt()) : -1,
  );
  const toggleOutline = () => {
    justOpened = !outlineOpen();
    setOutlineOpen(justOpened);
  };
  const closeOutline = () => {
    setOutlineOpen(false);
    focusPages();
  };

  // ----- Text search -----
  const rectsOf = async (
    page: number,
    matches: readonly TextMatch[],
  ): Promise<PtRect[][]> => {
    const content = await engine.textContent(page);
    const toPage = engine.toPage(page);
    if (!content || !toPage) return [];
    const runs = textRuns(content);
    const folded = foldPage(runs);
    const place = { styles: content.styles, toPage, measure: textWidth };
    return matches.map((m) => matchRects(runs, folded, m, place));
  };

  let matchShown = 0;
  const showMatch = async (page: number, match: TextMatch) => {
    const turn = ++matchShown;
    const gen = engine.generation();
    // A match whose place cannot be read still has a page to show.
    const rects = await rectsOf(page, [match]).then(
      ([r]) => r ?? [],
      () => [],
    );
    const layout = getRowLayout();
    if (turn !== matchShown || gen !== engine.generation() || !scrollEl || !layout) return;
    const s = scale();
    const first = rects[0] ?? { left: 0, top: 0, width: 0, height: 0 };
    const last = rects[rects.length - 1] ?? first;
    const top = layout.tops[page - 1] + first.top * s;
    const bottom = layout.tops[page - 1] + (last.top + last.height) * s;
    if (
      top < scrollEl.scrollTop + FIND_BAR_PX ||
      bottom > scrollEl.scrollTop + scrollEl.clientHeight - 16
    ) {
      scrollEl.scrollTop = Math.max(0, top - scrollEl.clientHeight / 3);
    }
    const pageEl = scrollEl.querySelector<HTMLElement>(`[data-page="${page}"]`);
    const left = (pageEl?.offsetLeft ?? 0) + first.left * s;
    if (
      left < scrollEl.scrollLeft ||
      left + first.width * s > scrollEl.scrollLeft + scrollEl.clientWidth
    ) {
      scrollEl.scrollLeft = Math.max(0, left - scrollEl.clientWidth / 3);
    }
  };

  const search = createPdfSearch({
    pageCount: () => pageSizes().length,
    readText: engine.readText,
    viewPage: currentPage,
    onJump: (page, match) => inBackground(showMatch(page, match)),
  });
  const [findFocus, setFindFocus] = createSignal(0);
  let focusAfterSearch: HTMLElement | null = null;

  /** Text selected on the pages, when it is short enough to look for. */
  const selectedText = (): string | undefined => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !scrollEl?.contains(sel.anchorNode)) return undefined;
    const text = sel.toString().replace(/\s+/g, " ").trim();
    return text && text.length <= MAX_SEED ? text : undefined;
  };
  const openSearch = () => {
    const text = selectedText();
    if (search.active()) {
      if (text) search.setQuery(text);
      setFindFocus((n) => n + 1);
      return;
    }
    const focused = document.activeElement;
    focusAfterSearch =
      focused instanceof HTMLElement && rootRef?.contains(focused) ? focused : null;
    justOpened = true;
    search.open(text);
  };
  const closeSearch = () => {
    search.close();
    const back = focusAfterSearch?.isConnected ? focusAfterSearch : scrollEl;
    back?.focus({ preventScroll: true });
  };

  // ----- Keys -----
  const onViewerKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || previewMode() !== "pdf" || totalPages() === 0) return;
    const inField = e.target instanceof Element && e.target.matches("input, textarea");
    let act: (() => void) | undefined;
    if (matchesShortcut(e, "Mod+F")) act = openSearch;
    else if (matchesShortcut(e, "F3") || matchesShortcut(e, "Mod+G")) {
      act = search.active() ? () => search.step(1) : openSearch;
    } else if (matchesShortcut(e, "Shift+F3") || matchesShortcut(e, "Mod+Shift+G")) {
      act = search.active() ? () => search.step(-1) : openSearch;
    } else if (matchesShortcut(e, "Alt+ArrowLeft") && !inField) act = goBack;
    else if (
      e.key === "Escape" &&
      search.active() &&
      e.target instanceof Node &&
      scrollEl?.contains(e.target)
    ) {
      act = closeSearch;
    }
    if (!act) return;
    e.preventDefault();
    e.stopPropagation();
    act();
  };
  onMount(() => {
    // The detached window is nothing but this viewer, so the keys work there
    // wherever the focus is.
    const target: HTMLElement | Document = props.embedded ? document : rootRef!;
    const listener = onViewerKey as EventListener;
    target.addEventListener("keydown", listener);
    onCleanup(() => target.removeEventListener("keydown", listener));

    if (props.embedded) return;
    setPdfControls({
      page: currentPage,
      pages: totalPages,
      setPage: onPage,
      scale,
      zoomMode,
      setZoom: chooseZoom,
      search,
      openSearch,
      closeSearch,
      hasOutline: () => outline().length > 0,
      outlineOpen,
      canGoBack: () => backStack().length > 0,
      highlightGeometry,
    });
    onCleanup(() => setPdfControls(null));
    const hasPdf = () => previewMode() === "pdf" && totalPages() > 0;
    const runs: Record<keyof typeof PDF_COMMANDS, () => void> = {
      "pdf.find": openSearch,
      "pdf.outline": toggleOutline,
      "pdf.back": goBack,
      "pdf.nextPage": () => setPage(currentPage() + 1),
      "pdf.previousPage": () => setPage(currentPage() - 1),
      "pdf.zoomIn": () => chooseZoom(stepZoom(scale() * 100, 1)),
      "pdf.zoomOut": () => chooseZoom(stepZoom(scale() * 100, -1)),
      "pdf.fitWidth": () => chooseZoom("fit-width"),
      "pdf.fitPage": () => chooseZoom("fit-page"),
    };
    const alsoNeeds: Partial<Record<string, () => boolean>> = {
      "pdf.outline": () => outline().length > 0,
      "pdf.back": () => backStack().length > 0,
      "pdf.nextPage": () => currentPage() < totalPages(),
      "pdf.previousPage": () => currentPage() > 1,
    };
    const paletteCommands = Object.entries(PDF_COMMANDS).map(
      ([id, title]): EditorCommand => ({
        id,
        title,
        group: msg("PDF"),
        when: () => hasPdf() && (alsoNeeds[id]?.() ?? true),
        run: runs[id as keyof typeof PDF_COMMANDS],
      }),
    );
    for (const c of paletteCommands) registerCommand(c);
    onCleanup(() => {
      for (const c of paletteCommands) unregisterCommand(c.id);
    });
  });

  // Where each thread highlight sits: its words where the anchor text was found
  // on the page, else the typeset line its position is on. While a load is in
  // flight the pass would read the OUTGOING document's text, so it is skipped
  // and the loading() settle re-runs it; the generation capture (mirroring the
  // engine) drops a pass a newer load superseded mid-flight, so stale rects can
  // never publish over a new PDF.
  interface Placement {
    rects: PtRect[];
    /** The commented words themselves, not just the line they are on. */
    exact: boolean;
  }
  const [placements, setPlacements] = createSignal<Map<string, Placement>>(new Map());
  createEffect(() => {
    const anns = props.annotations ?? [];
    const sizes = pageSizes();
    if (anns.length === 0 || sizes.length === 0) {
      setPlacements(new Map());
      return;
    }
    if (loading()) return;
    const gen = engine.generation();
    void (async () => {
      const next = new Map<string, Placement>();
      for (const a of anns) {
        const size = sizes[a.page - 1];
        if (!size) continue;
        const content = await engine.textContent(a.page).catch(() => null);
        if (gen !== engine.generation()) return;
        if (!content) continue;
        const items = textRuns(content);
        const words = locateAnchorRects(items, size.h, a);
        const line = words || a.box ? null : textLineRect(items, size.h, a);
        if (words) next.set(a.threadId, { rects: words, exact: true });
        else if (line) next.set(a.threadId, { rects: [line], exact: false });
      }
      if (gen !== engine.generation()) return;
      setPlacements(next);
    })().catch((e: unknown) => recordError("pdf-comments", "placing the comments failed", e));
  });

  /** Falls back to the SyncTeX hbox, then to a band across the page. */
  const placementOf = (a: PdfAnnotation, pageWidth: number): Placement =>
    placements().get(a.threadId) ?? {
      exact: false,
      rects: [
        a.box ?? {
          left: 0,
          top: a.y - HIGHLIGHT_BAND_PT + 2,
          width: pageWidth,
          height: HIGHLIGHT_BAND_PT * 1.15,
        },
      ],
    };

  /**
   * The highlight geometry for one thread, in top-origin PDF points, as the
   * page paints it. The annotated-PDF export reads it so the flattened
   * `/Highlight` lands on exactly what the reader sees here, instead of a bare
   * sticky note at the SyncTeX point.
   */
  const highlightGeometry = (
    threadId: string,
  ): { page: number; rects: PtRect[] } | null => {
    const a = (props.annotations ?? []).find((x) => x.threadId === threadId);
    const size = a && pageSizes()[a.page - 1];
    return a && size ? { page: a.page, rects: placementOf(a, size.w).rects } : null;
  };

  // Inverse search fires on double-click (double-tap on touch) — the
  // natural "take me to this" gesture — with shift+click kept as the
  // power-user shortcut. Plain single clicks stay free for text
  // selection / pan affordances.
  const triggerInverseSearch = (
    e: MouseEvent,
    pageNum: number,
    selectedText?: string,
  ) => {
    if (!props.onPageClick) return;
    // currentTarget is the page box, sized exactly to the page in CSS px.
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const xPx = e.clientX - rect.left;
    const yPx = e.clientY - rect.top;
    if (xPx < 0 || yPx < 0 || xPx > rect.width || yPx > rect.height) return;
    const s = scale();
    e.preventDefault();
    props.onPageClick(pageNum, xPx / s, yPx / s, selectedText);
  };

  // What a click does is deferred briefly so a double-click (inverse search) on
  // the same spot cancels it instead of both firing: the first `click` of a
  // double-click arrives with the selection still collapsed.
  let clickTimer: number | undefined;
  const cancelClick = () => {
    window.clearTimeout(clickTimer);
    clickTimer = undefined;
  };
  const handlePageClick = (e: MouseEvent, pageNum: number, pageWidth: number) => {
    if (e.shiftKey) {
      triggerInverseSearch(e, pageNum);
      return;
    }
    // A plain click on a link follows it, and one on a thread highlight opens
    // its panel entry. Both are hit-tested here (rather than being clickable)
    // so the text layer stays on top for selection; the click still bubbles to
    // this page box even when it lands on a glyph.
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return; // mid-selection
    const act = clickAction(e, pageNum, pageWidth);
    if (!act) return;
    e.preventDefault();
    cancelClick();
    clickTimer = window.setTimeout(() => {
      clickTimer = undefined;
      act();
    }, DOUBLE_CLICK_MS);
  };
  const clickAction = (
    e: MouseEvent,
    pageNum: number,
    pageWidth: number,
  ): (() => void) | null => {
    const link = linkUnder(e);
    if (link) return () => followLink(link);
    const onOpen = props.onOpenThread;
    if (!onOpen) return null;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const xPt = (e.clientX - rect.left) / scale();
    const yPt = (e.clientY - rect.top) / scale();
    const hit = props.annotations?.find(
      (a) =>
        a.page === pageNum &&
        placementOf(a, pageWidth).rects.some(
          (r) =>
            xPt >= r.left - HIT_SLOP_PT &&
            xPt <= r.left + r.width + HIT_SLOP_PT &&
            yPt >= r.top - HIT_SLOP_PT &&
            yPt <= r.top + r.height + HIT_SLOP_PT,
        ),
    );
    return hit ? () => onOpen(hit.threadId) : null;
  };

  // ----- Selection chip: create a review/TODO thread from a PDF selection ----
  interface SelChip {
    left: number; // clamped, root-relative px
    top: number; // root-relative px (top of the selection)
    page: number;
    xPt: number; // selection start, PDF points, page-relative
    yPt: number;
    text: string;
  }
  const [selChip, setSelChip] = createSignal<SelChip | null>(null);
  const [chipMode, setChipMode] = createSignal<"menu" | "comment" | "todo">("menu");
  const [chipBody, setChipBody] = createSignal("");
  let chipTextarea: HTMLTextAreaElement | undefined;

  const clearChip = () => {
    setSelChip(null);
    setChipMode("menu");
    setChipBody("");
  };

  const onSelectionChange = () => {
    // While composing, keep the snapshot — focusing the textarea collapses the
    // PDF selection, which would otherwise clear the chip out from under us.
    if (chipMode() !== "menu") return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !rootRef || !scrollEl) {
      setSelChip(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const text = sel.toString().trim();
    if (!text || !scrollEl.contains(range.commonAncestorContainer)) {
      setSelChip(null);
      return;
    }
    const startEl =
      range.startContainer.nodeType === Node.TEXT_NODE
        ? range.startContainer.parentElement
        : (range.startContainer as HTMLElement | null);
    const pageBox = startEl?.closest<HTMLElement>("[data-page]");
    if (!pageBox) {
      setSelChip(null);
      return;
    }
    const pageRect = pageBox.getBoundingClientRect();
    const rangeRect = range.getBoundingClientRect();
    const rootRect = rootRef.getBoundingClientRect();
    const s = scale();
    setSelChip({
      left: Math.min(Math.max(8, rangeRect.left - rootRect.left), Math.max(8, rootRect.width - 268)),
      top: rangeRect.top - rootRect.top,
      page: Number(pageBox.dataset.page),
      xPt: (rangeRect.left - pageRect.left) / s,
      yPt: (rangeRect.top - pageRect.top) / s,
      text,
    });
  };
  document.addEventListener("selectionchange", onSelectionChange);
  onCleanup(() => document.removeEventListener("selectionchange", onSelectionChange));

  const chipCompose = (kind: "comment" | "todo") => {
    setChipMode(kind);
    queueMicrotask(() => chipTextarea?.focus());
  };
  const chipSubmit = () => {
    const c = selChip();
    const mode = chipMode();
    const onCreate = props.onCreateThread;
    if (!c || mode === "menu" || !onCreate) return;
    onCreate({
      kind: mode,
      page: c.page,
      x: c.xPt,
      y: c.yPt,
      selectedText: c.text,
      body: chipBody().trim(),
    });
    clearChip();
    window.getSelection()?.removeAllRanges();
  };
  onCleanup(() => {
    observer?.disconnect();
    resizeObs?.disconnect();
    if (resizeRaf) cancelAnimationFrame(resizeRaf);
    if (scrollRaf) cancelAnimationFrame(scrollRaf);
    window.clearTimeout(holdTimer);
    window.clearTimeout(redrawTimer);
    scrollEl?.removeEventListener("scroll", trackScrollPage);
    scrollEl?.removeEventListener("wheel", onWheelZoom);
    if (hasGestureEvents) {
      scrollEl?.removeEventListener("gesturestart", onGestureStart);
      scrollEl?.removeEventListener("gesturechange", onGestureChange);
      scrollEl?.removeEventListener("gestureend", onGestureEnd);
    } else {
      for (const type of TOUCH_EVENTS) scrollEl?.removeEventListener(type, onTouch);
    }
    cancelClick();
    engine.dispose();

  });

  const totalPages = () => pageSizes().length;

  const setPage = (n: number) => {
    if (!scrollEl) return;
    const clamped = Math.max(1, Math.min(totalPages(), n));
    setCurrentPage(clamped);
    holdScrollTracking(clamped);
    const el = scrollEl.querySelector<HTMLElement>(`[data-page="${clamped}"]`);
    if (el) el.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  };

  /** A page typed into the toolbar is a jump; its arrows are just reading on. */
  const onPage = (n: number) => {
    if (Math.abs(n - currentPage()) > 1) rememberPlace();
    setPage(n);
  };

  const inverted = () => editorSettings().pdfInvertDark && isDarkTheme(theme());

  return (
    <div ref={rootRef} class="relative flex h-full min-w-0 flex-col overflow-hidden">
      <Show when={!props.bare}>
      <PdfToolbar
        host={props}
        loading={loading()}
        totalPages={totalPages()}
        currentPage={currentPage()}
        onPage={onPage}
        onFocusPages={focusPages}
        scale={scale()}
        zoomMode={zoomMode()}
        onZoom={chooseZoom}
        searchOpen={search.active()}
        onToggleSearch={() => (search.active() ? closeSearch() : openSearch())}
        hasOutline={outline().length > 0}
        outlineOpen={outlineOpen()}
        onToggleOutline={toggleOutline}
        canGoBack={backStack().length > 0}
        onBack={goBack}
        highlightGeometry={highlightGeometry}
      />
      </Show>

      <Show when={err() && previewMode() === "pdf"}>
        <div role="status" class="select-text px-3 py-2 text-xs text-[var(--color-err)]">
          {err()}
        </div>
      </Show>

      {/* Stale-preview ribbon — in normal flow between toolbar and pages so
          it can't cover chrome or intercept scroll. */}
      <Show when={props.stale && previewMode() === "pdf"}>
        <StaleRibbon onShowErrors={props.onShowErrors} />
      </Show>
      <Show when={props.fromLastBuild && !props.stale && previewMode() === "pdf"}>
        <NoticeRibbon>{t("From last build. Nothing compiled yet this session")}</NoticeRibbon>
      </Show>
      <Show when={props.chapterOnly && !props.stale && previewMode() === "pdf"}>
        <NoticeRibbon>
          {t("Only the drafted chapter. Compile to see the whole document")}
        </NoticeRibbon>
      </Show>

      {/* Content area. The PDF scroll container stays mounted at all times so
          the IntersectionObserver root + per-page slots survive preview-mode
          switches; the AI / console panes overlay it and the scroll container
          hides via display:none (which also frees its canvases while away). */}
      <div class="@container relative flex min-h-0 flex-1">
        <Show when={outlineOpen() && outline().length > 0 && previewMode() === "pdf"}>
          <PdfOutlinePanel
            entries={outline()}
            current={outlineIndex()}
            takesFocus={takesFocus}
            onFollow={followLink}
            onClose={closeOutline}
          />
        </Show>
        <div class="relative min-w-0 flex-1 overflow-hidden">
        <Show when={previewMode() === "ai"}>
          <div class="absolute inset-0 overflow-hidden">
            <AiView />
          </div>
        </Show>
        <Show when={previewMode() === "console"}>
          <div class="absolute inset-0 overflow-hidden">
            <LogsView />
          </div>
        </Show>
        {/* `scrollbar-gutter: stable` reserves the scrollbar's width so
            toggling PDF / Logs / AI never reflows the pane. WebKit < 18.2
            drops the property, so overflow-y-scroll keeps the (transparent-
            track) scrollbar area permanently reserved there instead. */}
        <div
          ref={setScrollEl}
          // Focusable, so a click on a page gives the preview the keyboard:
          // arrows and Page Down scroll it, and the find shortcut means it.
          tabindex={0}
          role="region"
          aria-label={t("PDF pages")}
          onPointerMove={(e) => {
            if (e.pointerType === "mouse") setShownLink(e.buttons ? null : linkUnder(e));
          }}
          onPointerLeave={() => setShownLink(null)}
          class="scroll absolute inset-0 overflow-x-auto overflow-y-scroll focus-visible:-outline-offset-2"
          classList={{ "pdf-link-hover": shownLink() !== null }}
          style={{
            background: "var(--color-overlay-dim)",
            "scrollbar-gutter": "stable",
            // Two fingers are ours, see onTouch.
            "touch-action": "pan-x pan-y",
            display: previewMode() === "pdf" ? undefined : "none",
          }}
        >
          <Show
            when={pageSizes().length > 0}
            fallback={
              <div class="flex h-full flex-col items-center justify-center gap-3 text-sm text-fg-3">
                <Show
                  when={loading()}
                  fallback={
                    <Show
                      when={props.onCompile}
                      fallback={
                        <span>
                          {props.path
                            ? t("No PDF yet. Click Recompile")
                            : t("Compile to render PDF")}
                        </span>
                      }
                    >
                      <Button
                        variant="primary"
                        size="compact"
                        onClick={() => props.onCompile?.()}
                        loading={props.compiling}
                        leadingIcon={<Play size={12} stroke-width={2.2} />}
                        class="glow-accent rounded-lg font-semibold"
                      >
                        {t("Compile to render PDF")}
                      </Button>
                      <Show when={props.compiling && props.downloadingPackages}>
                        <p role="status" class="max-w-[300px] px-4 text-center text-fg-2">
                          {t(
                            "Downloading the packages this document needs. That happens the first time, and can take a minute or two.",
                          )}
                        </p>
                      </Show>
                    </Show>
                  }
                >
                  <span class="flex items-center gap-2" role="status">
                    <Loader2 size={14} class="animate-spin" />
                    {t("Loading the PDF…")}
                  </span>
                </Show>
              </div>
            }
          >
            {/* As wide as its widest page. A centered page that sticks out of
                its container on the left cannot be scrolled to. */}
            <div
              class={`flex w-max min-w-full flex-col items-center gap-4 ${props.bare ? "p-3" : "p-6"}`}
            >
              <For each={pageSizes()}>
                {(sz, i) => {
                  const pageNum = i() + 1;
                  return (
                    <div
                      data-page={pageNum}
                      class="relative isolate rounded-md shadow-[0_18px_60px_rgba(0,0,0,0.35),0_2px_6px_rgba(0,0,0,0.25)]"
                      style={{
                        width: `${Math.round(sz.w * scale())}px`,
                        height: `${Math.round(sz.h * scale())}px`,
                        // Drives the text layer's glyph font-size + container
                        // size (pdfjs reads --total-scale-factor); the round-step
                        // vars keep its round() width expressions valid.
                        "--total-scale-factor": `${scale()}`,
                        "--scale-round-x": "1px",
                        "--scale-round-y": "1px",
                      }}
                      onClick={(e) => handlePageClick(e, pageNum, sz.w)}
                      onDblClick={(e) => {
                        cancelClick();
                        // A double-click always jumps to source; when it landed
                        // on a word, mirror that word's selection in the editor.
                        const selText =
                          window.getSelection()?.toString().trim() || undefined;
                        triggerInverseSearch(e, pageNum, selText);
                      }}
                      title={shownLink() ? undefined : t("Double-click to jump to source")}
                    >
                      <div class="mono absolute -left-12 top-1.5 select-none text-[10px] text-fg-3">
                        {t("p. {page}", { page: pageNum })}
                      </div>
                      <div
                        data-pidx={pageNum}
                        ref={(el) => registerPage(pageNum, el)}
                        class="absolute inset-0 overflow-hidden rounded-md bg-white"
                        // Reading in the dark: invert + hue-rotate keeps color
                        // figures roughly true while flipping the white page.
                        // On the page image alone, so the highlights, the
                        // selection and the search marks keep their own colors.
                        style={{
                          filter: inverted() ? "invert(0.92) hue-rotate(180deg)" : undefined,
                        }}
                      />
                      {/* Thread highlights: per open review/TODO thread placed on
                          this page. Painted under the text layer (z:1 < z:2),
                          pointer-events none; clicks are hit-tested on the page
                          box (handlePageClick) so the text layer keeps
                          selection. */}
                      <For each={props.annotations?.filter((a) => a.page === pageNum) ?? []}>
                        {(a) => {
                          const tint =
                            a.kind === "todo" ? "var(--color-warn)" : "var(--color-accent-1)";
                          const placed = () => placementOf(a, sz.w);
                          return (
                            <For each={placed().rects}>
                              {(r) => (
                                <div
                                  data-thread={a.threadId}
                                  class="pointer-events-none absolute rounded-[2px]"
                                  style={{
                                    left: `${(r.left - 1) * scale()}px`,
                                    top: `${(r.top - 1) * scale()}px`,
                                    width: `${(r.width + 2) * scale()}px`,
                                    height: `${(r.height + 2) * scale()}px`,
                                    "z-index": 1,
                                    background: `color-mix(in srgb, ${tint} ${placed().exact ? 30 : 20}%, transparent)`,
                                    "border-left": placed().exact
                                      ? undefined
                                      : `2px solid ${tint}`,
                                  }}
                                />
                              )}
                            </For>
                          );
                        }}
                      </For>
                      <Show when={visiblePages().has(pageNum)}>
                        <LinkLayer
                          page={pageNum}
                          scale={scale()}
                          document={documentId()}
                          load={engine.links}
                          onLinks={(page, links) => {
                            if (links.length > 0) linksOnPage.set(page, links);
                            else linksOnPage.delete(page);
                          }}
                          onFocusLink={setShownLink}
                          onFollow={followLink}
                        />
                        <Show when={search.active()}>
                          <SearchLayer
                            page={pageNum}
                            scale={scale()}
                            inverted={inverted()}
                            search={search}
                            rectsOf={rectsOf}
                          />
                        </Show>
                      </Show>
                      <div
                        ref={(el) => engine.setTextHost(pageNum, el)}
                        class="pdf-text-layer"
                      />
                      <Show when={highlight()?.page === pageNum}>
                        <div
                          class="pointer-events-none absolute left-0 right-0"
                          style={{
                            top: `${highlight()!.yCss - 2}px`,
                            height: "4px",
                            "z-index": 4,
                            background:
                              "linear-gradient(90deg, var(--color-accent-1), var(--color-accent-2))",
                            "box-shadow":
                              "0 0 12px var(--color-accent-1), 0 0 24px var(--color-accent-2)",
                            animation: "synctex-pulse 1.6s ease-out forwards",
                          }}
                        />
                      </Show>
                    </div>
                  );
                }}
              </For>
              <div class="mono mt-2 text-[10px] text-fg-3">
                {tn(totalPages(), "End of preview ({n} page)", "End of preview ({n} pages)")}
              </div>
            </div>
          </Show>
        </div>
          <Show when={!props.bare && search.active() && previewMode() === "pdf"}>
            <PdfFindBar
              search={search}
              takesFocus={takesFocus}
              focusRequest={findFocus()}
              onClose={closeSearch}
            />
          </Show>
          {/* Where a link leads, the way a browser shows it. */}
          <Show when={previewMode() === "pdf" && shownLink()}>
            {(link) => (
              <div
                class="pointer-events-none absolute bottom-2 left-2 z-20 max-w-[calc(100%-32px)] truncate rounded-md border border-glass-stroke px-2 py-1 text-xs text-fg-1"
                style={{ background: "var(--color-popover-bg)" }}
              >
                {linkLabel(link())}
              </div>
            )}
          </Show>
        </div>
      </div>

      {/* Selection chip: floats above a PDF text selection with Comment / TODO.
          Rendered at the viewer root (NOT inside the scroll
          container, which may carry the dark-invert `filter` that would both
          re-tint the chip and break its positioning). */}
      <Show when={selChip() && props.onCreateThread}>
        <div
          class="glass absolute z-50 rounded-lg shadow-lg"
          style={{
            left: `${selChip()!.left}px`,
            top: `${selChip()!.top}px`,
            transform: "translateY(calc(-100% - 8px))",
            background: "var(--color-popover-bg)",
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              clearChip();
            }
          }}
        >
          <Show
            when={chipMode() === "menu"}
            fallback={
              <div class="flex w-[248px] flex-col gap-1.5 p-2">
                <div class="label-xs px-0.5 text-fg-3">
                  {chipMode() === "todo" ? t("New TODO") : t("New comment")}
                </div>
                <textarea
                  ref={chipTextarea}
                  value={chipBody()}
                  onInput={(e) => setChipBody(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      chipSubmit();
                    }
                  }}
                  rows={3}
                  placeholder={t("Add a note…")}
                  class="w-full resize-none rounded-md bg-[var(--color-control-fill)] p-2 text-sm text-fg-1 outline-none placeholder:text-fg-3"
                />
                <div class="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={clearChip}
                    class="rounded-md px-2 py-1 text-xs text-fg-3 hover:text-fg-1"
                  >
                    {t("Cancel")}
                  </button>
                  <button
                    type="button"
                    onClick={chipSubmit}
                    class="lift rounded-md accent-grad px-2.5 py-1 text-xs font-semibold"
                  >
                    {chipMode() === "todo" ? t("Add TODO") : t("Add comment")}
                  </button>
                </div>
              </div>
            }
          >
            {/* preventDefault keeps the click from collapsing the PDF selection
                before the action handler snapshots it. */}
            <div class="flex items-center gap-0.5 p-1" onMouseDown={(e) => e.preventDefault()}>
              <Show when={props.onCreateThread}>
                <ChipAction
                  icon={<MessageSquare size={13} />}
                  label={t("Comment")}
                  onClick={() => chipCompose("comment")}
                />
                <ChipAction
                  icon={<ListTodo size={13} />}
                  label="TODO"
                  onClick={() => chipCompose("todo")}
                />
              </Show>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
};

/**
 * Slim warn-tinted banner pinned above the page scroll area while the PDF on
 * screen predates a failed compile. Fades in over 200ms via a mount-flipped
 * opacity transition; the global motion kill-switch (motion.css) zeroes the
 * duration under reduced motion, so no per-surface guard is needed.
 */
const NoticeRibbon: ParentComponent = (props) => {
  const [shown, setShown] = createSignal(false);
  onMount(() => requestAnimationFrame(() => setShown(true)));
  return (
    <div
      class={`flex flex-shrink-0 items-center gap-2 border-b border-glass-stroke px-3 py-1.5 text-xs text-fg-1 transition-opacity duration-200 ${
        shown() ? "opacity-100" : "opacity-0"
      }`}
      style={{
        background: "color-mix(in srgb, var(--color-accent-1) 10%, transparent)",
      }}
    >
      <span class="min-w-0 flex-1 truncate">{props.children}</span>
    </div>
  );
};

const StaleRibbon: Component<{ onShowErrors?: () => void }> = (props) => {
  const [shown, setShown] = createSignal(false);
  onMount(() => requestAnimationFrame(() => setShown(true)));
  return (
    <div
      class={`flex flex-shrink-0 items-center gap-2 border-b border-glass-stroke px-3 py-1.5 text-xs text-fg-1 transition-opacity duration-200 ${
        shown() ? "opacity-100" : "opacity-0"
      }`}
      style={{
        background: "color-mix(in srgb, var(--color-warn) 12%, transparent)",
      }}
    >
      <AlertTriangle
        size={12}
        class="flex-shrink-0"
        style={{ color: "var(--color-warn)" }}
      />
      <span class="min-w-0 flex-1 truncate">
        {t("Preview is stale. Showing the last successful compile")}
      </span>
      <Show when={props.onShowErrors}>
        <button
          type="button"
          onClick={() => props.onShowErrors?.()}
          class="flex-shrink-0 font-medium underline-offset-2 hover:underline"
          style={{ color: "var(--color-warn)" }}
        >
          {t("View errors")}
        </button>
      </Show>
    </div>
  );
};

const ChipAction: Component<{
  icon: JSX.Element;
  label: string;
  onClick: () => void;
}> = (props) => (
  <button
    type="button"
    onClick={props.onClick}
    class="lift flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-fg-2 hover:bg-[var(--color-control-fill)] hover:text-fg-1"
  >
    {props.icon}
    <span>{props.label}</span>
  </button>
);
