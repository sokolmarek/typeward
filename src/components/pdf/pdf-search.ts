import { batch, createMemo, createSignal, onCleanup } from "solid-js";
import { compileQuery, findMatches, foldPage, type TextMatch } from "~/components/pdf/page-text";
import type { TextContent, TextItem } from "~/components/pdf/render-engine";
import { inBackground } from "~/lib/in-background";

export interface PdfSearchOptions {
  pageCount: () => number;
  readText: (page: number) => Promise<TextContent | null>;
  /** The page the reader is looking at: a new search starts there. */
  viewPage: () => number;
  /** Bring a match into view. */
  onJump: (page: number, match: TextMatch) => void;
}

/** The match the reader is on: 1-based page, index among that page's matches. */
export interface CurrentMatch {
  page: number;
  index: number;
}

export type PdfSearch = ReturnType<typeof createPdfSearch>;

const TYPING_MS = 120;
/** After a recompile the visible pages are drawn first; they share the worker. */
const RELOAD_MS = 250;
/** Longest stretch of matching before other work gets a turn. */
const SLICE_MS = 10;
const PROGRESS_MS = 120;
const NONE: readonly TextMatch[] = [];

export const textRuns = (content: TextContent): TextItem[] =>
  content.items.filter((it): it is TextItem => "str" in it);

/**
 * Search over the whole document. Page text is read one page at a time, only
 * once a search needs it, and kept until the document changes, so typing more
 * letters does not read a long PDF again.
 */
export function createPdfSearch(opts: PdfSearchOptions) {
  const [active, setActive] = createSignal(false);
  const [query, setQuerySignal] = createSignal("");
  const [matchCase, setMatchCaseSignal] = createSignal(false);
  const [scanning, setScanning] = createSignal(false);
  const [current, setCurrent] = createSignal<CurrentMatch | null>(null);
  const [version, setVersion] = createSignal(0);

  let texts: (string | undefined)[] = [];
  let reading = new Map<number, Promise<string>>();
  let found: (TextMatch[] | undefined)[] = [];
  let documentId = 0;
  let runId = 0;
  let timer: number | undefined;
  // Where the next run looks first, so refining a query stays at the match it
  // was on instead of returning to the top.
  let origin = { page: 1, start: 0 };
  // The match to come back to once a recompiled document was read.
  let resume: CurrentMatch | null = null;
  // A step that has to wait, because the page it leads to is not read yet.
  let pendingStep: 1 | -1 | null = null;

  const changed = () => setVersion((v) => v + 1);

  const readPage = (page: number): Promise<string> => {
    const known = reading.get(page);
    if (known) return known;
    const doc = documentId;
    const read = opts.readText(page).then(
      (content) => {
        const text = content ? foldPage(textRuns(content)).text : "";
        if (doc === documentId) {
          texts[page - 1] = text;
          reading.delete(page);
        }
        return text;
      },
      () => {
        // One unreadable page must not end the search; a later run retries it.
        if (doc === documentId) reading.delete(page);
        return "";
      },
    );
    reading.set(page, read);
    return read;
  };

  const select = (page: number, index: number, jump: boolean) => {
    const match = found[page - 1]![index]!;
    origin = { page, start: match.start };
    resume = null;
    pendingStep = null;
    setCurrent({ page, index });
    if (jump) opts.onJump(page, match);
  };

  const run = async (jump: boolean) => {
    window.clearTimeout(timer);
    timer = undefined;
    const id = ++runId;
    pendingStep = null;
    const re = compileQuery(query(), matchCase());
    const pages = opts.pageCount();
    const back = resume;
    batch(() => {
      found = [];
      setCurrent(null);
      setScanning(re !== null && pages > 0);
      changed();
    });
    if (!re || pages === 0) return;

    const first = Math.min(pages, Math.max(1, back?.page ?? origin.page));
    const from = origin.start;
    let sliceStart = performance.now();
    let shownAt = sliceStart;
    for (let i = 0; i < pages; i++) {
      const page = ((first - 1 + i) % pages) + 1;
      let text = texts[page - 1];
      if (text === undefined) {
        text = await readPage(page);
        if (id !== runId) return;
        sliceStart = performance.now();
      }
      const matches = findMatches(text, re);
      found[page - 1] = matches;
      if (matches.length > 0 && !current()) {
        const index =
          i > 0
            ? 0
            : back
              ? Math.min(back.index, matches.length - 1)
              : matches.findIndex((m) => m.start >= from);
        if (index >= 0) {
          batch(() => {
            changed();
            select(page, index, jump);
          });
        }
      } else if (pendingStep !== null) {
        stepPages(pendingStep);
      }
      const now = performance.now();
      if (now - shownAt > PROGRESS_MS) {
        shownAt = now;
        changed();
      }
      if (now - sliceStart > SLICE_MS) {
        await new Promise((r) => setTimeout(r));
        if (id !== runId) return;
        sliceStart = performance.now();
      }
    }
    batch(() => {
      changed();
      setScanning(false);
      // Only matches before the starting point on the starting page are left.
      if (!current() && found[first - 1]!.length > 0) select(first, 0, jump);
    });
  };

  /** Go to the nearest match on another page, or wait for a page on the way. */
  const stepPages = (direction: 1 | -1) => {
    const cur = current();
    if (!cur) return;
    const pages = opts.pageCount();
    for (let i = 1; i <= pages; i++) {
      const p = (((cur.page - 1 + i * direction) % pages) + pages) % pages;
      const matches = found[p];
      if (!matches) {
        pendingStep = direction;
        return;
      }
      if (matches.length > 0) {
        select(p + 1, direction === 1 ? 0 : matches.length - 1, true);
        return;
      }
    }
  };

  const schedule = (jump: boolean, delay: number) => {
    // Waiting for the next letter is not yet an answer.
    if (count() === 0) setScanning(query().trim() !== "");
    window.clearTimeout(timer);
    timer = window.setTimeout(() => inBackground(run(jump)), delay);
  };

  onCleanup(() => {
    runId++;
    window.clearTimeout(timer);
  });

  const count = createMemo(() => {
    version();
    return found.reduce((n, m) => n + (m?.length ?? 0), 0);
  });
  /** 1-based place of the current match in the document, 0 without one. */
  const position = createMemo(() => {
    version();
    const cur = current();
    if (!cur) return 0;
    let before = 0;
    for (let p = 0; p < cur.page - 1; p++) before += found[p]?.length ?? 0;
    return before + cur.index + 1;
  });

  return {
    active,
    query,
    matchCase,
    scanning,
    current,
    count,
    position,
    matchesOn(page: number): readonly TextMatch[] {
      version();
      return found[page - 1] ?? NONE;
    },
    open(initial?: string) {
      setActive(true);
      origin = { page: opts.viewPage(), start: 0 };
      if (initial) setQuerySignal(initial);
      schedule(true, 0);
    },
    close() {
      runId++;
      window.clearTimeout(timer);
      timer = undefined;
      resume = null;
      batch(() => {
        found = [];
        setActive(false);
        setScanning(false);
        setCurrent(null);
        changed();
      });
    },
    setQuery(q: string) {
      setQuerySignal(q);
      resume = null;
      schedule(true, TYPING_MS);
    },
    setMatchCase(on: boolean) {
      setMatchCaseSignal(on);
      resume = null;
      schedule(true, 0);
    },
    step(direction: 1 | -1) {
      // Enter right after typing means "find this", not "skip the first one".
      if (timer !== undefined) {
        inBackground(run(true));
        return;
      }
      const cur = current();
      if (!cur) return;
      const next = cur.index + direction;
      if (found[cur.page - 1]?.[next]) {
        select(cur.page, next, true);
        return;
      }
      stepPages(direction);
    },
    /** Another document is on screen: forget its text, and search it again
     *  without moving the reader. */
    documentChanged() {
      documentId++;
      runId++;
      texts = [];
      reading = new Map();
      resume = current() ?? resume;
      batch(() => {
        found = [];
        setCurrent(null);
        changed();
      });
      if (active()) schedule(false, RELOAD_MS);
    },
  };
}
