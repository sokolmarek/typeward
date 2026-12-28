/**
 * The tabs each project had open, so opening it again continues where the user
 * stopped. Webview local storage rather than the project folder: which files
 * are open belongs to this machine, and anything under the project root would
 * be uploaded by cloud sync and overwrite another machine's tabs.
 */
const KEY = "typeward.open-tabs";
const MAX_PROJECTS = 40;
const MAX_TABS = 50;

export interface SavedTab {
  /** Path relative to the project root. */
  file: string;
  /** Cursor position, 1-based. */
  line: number;
  col: number;
}

export interface SavedTabs {
  tabs: SavedTab[];
  /** `file` of the tab that was in front. */
  active: string | null;
}

interface Entry extends SavedTabs {
  root: string;
}

const position = (v: unknown): number =>
  typeof v === "number" && Number.isInteger(v) && v > 0 ? v : 1;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

/** Every remembered project, most recently used first. */
function readAll(): Entry[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((e: unknown): Entry[] => {
      if (!isObject(e) || typeof e.root !== "string" || !Array.isArray(e.tabs)) return [];
      // A main file in a subfolder used to be saved as `text\main.tex` on Windows.
      const onWindows = e.root.includes("\\");
      const spelled = (file: string) => (onWindows ? file.replaceAll("\\", "/") : file);
      const seen = new Set<string>();
      const tabs = e.tabs.flatMap((t: unknown): SavedTab[] => {
        if (!isObject(t) || typeof t.file !== "string" || t.file === "") return [];
        const file = spelled(t.file);
        if (seen.has(file)) return [];
        seen.add(file);
        return [{ file, line: position(t.line), col: position(t.col) }];
      });
      return [
        { root: e.root, tabs, active: typeof e.active === "string" ? spelled(e.active) : null },
      ];
    });
  } catch {
    return [];
  }
}

export function readSavedTabs(root: string): SavedTabs | null {
  const entry = readAll().find((e) => e.root === root);
  return entry ? { tabs: entry.tabs, active: entry.active } : null;
}

export function writeSavedTabs(root: string, state: SavedTabs): void {
  const entry: Entry = { root, active: state.active, tabs: state.tabs.slice(0, MAX_TABS) };
  const others = readAll().filter((e) => e.root !== root);
  try {
    localStorage.setItem(KEY, JSON.stringify([entry, ...others].slice(0, MAX_PROJECTS)));
  } catch {
    /* Storage is full or blocked: the next open starts on the root file. */
  }
}
