import { listen } from "@tauri-apps/api/event";
import { batch, createSignal } from "solid-js";
import { createStore, reconcile } from "solid-js/store";

import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { openFiles, project } from "~/stores/editor-store";

/**
 * Find and replace in the project. The state outlives the sidebar tab that
 * shows it, and ends with the project.
 */
export type SearchOptions = Omit<ipc.SearchQuery, "replacement">;

export interface FoundMatch extends ipc.SearchMatch {
  id: string;
}
export interface FoundFile extends ipc.SearchedFile {
  id: string;
  matches: FoundMatch[];
}

const EMPTY: SearchOptions = {
  text: "",
  regex: false,
  matchCase: false,
  wholeWord: false,
  files: "",
};

const [searchOptions, setSearchOptions] = createStore<SearchOptions>({ ...EMPTY });
const [replacing, setReplacing] = createSignal(false);
const [replacement, setReplacement] = createSignal("");
const [found, setFound] = createStore<{ files: FoundFile[] }>({ files: [] });
const [searchState, setSearchState] = createSignal<"idle" | "searching" | "stopped" | "done">(
  "idle",
);
const [searchSummary, setSearchSummary] = createSignal<ipc.SearchSummary | null>(null);
const [searchError, setSearchError] = createSignal<string | null>(null);

const currentQuery = (): ipc.SearchQuery => ({
  ...searchOptions,
  replacement: replacing() && searchOptions.regex ? replacement() : null,
});
/** The query that the listed matches were found with. */
const [answered, setAnswered] = createSignal("");
/**
 * Whether the list is what the fields ask for. For a moment after a change, or
 * after a search that was stopped early, it still answers the query before, and
 * replacing would then change something else than the fields say.
 */
export const listIsCurrent = (): boolean => answered() === JSON.stringify(currentQuery());

/** Set when the search field should take the focus once it is on screen. */
const [searchFocusWanted, setSearchFocusWanted] = createSignal(false);
/** "Show the search in the sidebar" intent. The editor shell consumes it. */
const [searchPanelWanted, setSearchPanelWanted] = createSignal(false);

export {
  found,
  replacement,
  replacing,
  searchError,
  searchFocusWanted,
  searchOptions,
  searchPanelWanted,
  searchState,
  searchSummary,
  setReplacement,
  setReplacing,
  setSearchFocusWanted,
  setSearchOptions,
  setSearchPanelWanted,
};

let running: {
  id: string;
  apply: (event: ipc.SearchEvent) => void;
  show: () => void;
} | null = null;
let searchSeq = 0;
let listening: Promise<unknown> | null = null;

const startListening = (): Promise<unknown> =>
  (listening ??= listen<ipc.SearchEvent>("project-search", ({ payload }) => {
    if (payload.searchId === running?.id) running.apply(payload);
  }));

/** Matches keep their place in the list, so the row that has the focus stays. */
const withIds = (files: ipc.SearchedFile[]): FoundFile[] =>
  files.map((f) => ({
    ...f,
    id: f.relPath,
    matches: f.matches.map((m, i) => ({ replacement: undefined, ...m, id: String(i) })),
  }));

/**
 * Search again. Results show as they arrive, except when `quietly` repeats a
 * search after a change in the files: the list is replaced in one go then.
 */
export async function runSearch(opts?: { quietly?: boolean }): Promise<void> {
  const p = project();
  if (!p || !searchOptions.text) {
    clearResults();
    return;
  }
  const id = `${Date.now().toString(36)}-${++searchSeq}`;
  const query = currentQuery();
  let files: FoundFile[] = [];
  const show = () =>
    batch(() => {
      setFound("files", reconcile(files, { key: "id" }));
      setAnswered(JSON.stringify(query));
    });
  const finish = (summary: ipc.SearchSummary) =>
    batch(() => {
      running = null;
      show();
      setSearchSummary(summary);
      setSearchState("done");
    });
  running = {
    id,
    show,
    apply: (event) => {
      files = [...files, ...withIds(event.files)];
      if (event.done) finish(event.done);
      else if (!opts?.quietly) show();
    },
  };
  if (!opts?.quietly) {
    batch(() => {
      setSearchState("searching");
      setSearchError(null);
      setSearchSummary(null);
    });
  }
  try {
    await startListening();
    await ipc.searchProject(
      id,
      p.rootPath,
      query,
      openFiles()
        .filter((f) => f.dirty)
        .map((f) => ({ relPath: f.relPath, text: f.content })),
    );
  } catch (e) {
    if (running?.id !== id) return;
    clearResults();
    setSearchError(describeIpcError(e));
  }
}

export function stopSearch(): void {
  const stopped = running;
  if (!stopped) return;
  cancel();
  batch(() => {
    // Not one match was found yet, so the list is still that of another query.
    if (!listIsCurrent()) stopped.show();
    setSearchState("stopped");
  });
}

function cancel(): void {
  if (!running) return;
  void ipc.searchStop(running.id).catch(() => {
    // It is bounded and ends by itself.
  });
  running = null;
}

function clearResults(): void {
  cancel();
  batch(() => {
    setFound("files", []);
    setAnswered("");
    setSearchSummary(null);
    setSearchError(null);
    setSearchState("idle");
  });
}

/** The project is closing. */
export function resetSearch(): void {
  clearResults();
  batch(() => {
    setSearchOptions({ ...EMPTY });
    setReplacement("");
    setReplacing(false);
    setSearchPanelWanted(false);
    setSearchFocusWanted(false);
  });
}

/** Show the search with the cursor in its field, prefilled when `text` is given. */
export function openProjectSearch(text?: string): void {
  if (text) {
    setSearchOptions(
      "text",
      searchOptions.regex ? text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&") : text,
    );
  }
  setSearchPanelWanted(true);
  setSearchFocusWanted(true);
}

/**
 * Take the replaced matches off the list and move the ones behind them, so that
 * the next one can be replaced before the search has run again. The search that
 * is running may have read the old text, so it ends here; the caller repeats it.
 */
export function dropReplaced(
  relPath: string,
  replaced: { from: number; to: number; text: string }[],
  hash: string,
): void {
  cancel();
  const lengths = new Map(replaced.map((e) => [e.from, e.text.length]));
  const files = found.files.flatMap((file) => {
    if (file.relPath !== relPath) return [file];
    let shift = 0;
    const matches = file.matches.flatMap((m) => {
      const length = lengths.get(m.from);
      if (length === undefined) return [{ ...m, from: m.from + shift, to: m.to + shift }];
      shift += length - (m.to - m.from);
      return [];
    });
    return matches.length > 0 ? withIds([{ ...file, hash, matches }]) : [];
  });
  setFound("files", reconcile(files, { key: "id" }));
}
