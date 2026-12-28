import { readDir, type DirEntry } from "@tauri-apps/plugin-fs";
import { Command, FileText, Search, Settings, X } from "lucide-solid";
import type { Component } from "solid-js";
import {
  For,
  Show,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  on,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import type { EditorCommand, Project } from "~/adapters/types";
import { closePalette, openSettings } from "~/commands/actions";
import {
  navigateTo,
  noteRecentCommand,
  paletteOpen_,
  paletteSeedGeneration_,
  recentCommandIds_,
  takePaletteSeedQuery,
} from "~/commands/palette-store";
import { commands as registryCommands } from "~/commands/registry";
import { dispatchCommand } from "~/commands/run";
import { BrandMark } from "~/components/primitives/BrandMark";
import { IconButton } from "~/components/primitives/IconButton";
import { type Msg, english, msg, t, tr } from "~/i18n";
import { editorOnScreen } from "~/lib/editor-screen";
import { isTextFile } from "~/lib/file-kinds";
import { type FuzzyField, scoreFields } from "~/lib/fuzzy";
import { shortcutTokens } from "~/lib/shortcuts";
import {
  SECTIONS,
  type SettingsHit,
  isSection,
  searchSettings,
  sectionsHere,
} from "~/screens/settings/settings-index";
import { project, requestOpenFile } from "~/stores/editor-store";
import { getActiveEditorView } from "~/stores/editor-view-store";
import { isTrashed, projects, recentProjects } from "~/stores/projects-store";
import { hasKeyboard, touchAffordances } from "~/stores/viewport-store";
import { fsVersion } from "~/stores/watcher-store";

/**
 * Shared command palette overlay. Renders once at the App root so Cmd+K
 * works on every screen. Reads commands from the registry, recent projects
 * from projects-store, and (when a project is open) the project's text files
 * for quick-open — a "file:" query prefix (what Mod+P seeds) narrows to files
 * only. Matching is the scored fuzzy matcher in lib/fuzzy; with a query the
 * results flatten into one rank-ordered list, with the settings in a group of
 * their own. Without one the grouped view returns with a "Recently used"
 * section on top. Arrow keys navigate; Enter
 * runs the highlighted row. Esc dismissal goes through `core.closePalette`
 * from the keyboard router.
 */

interface PaletteRow {
  kind: "command" | "project" | "file" | "setting";
  /** Stable id used for selection state. */
  id: string;
  /** Display title, in the language of the user like the subtitle. */
  title: string;
  /** Secondary line under the title. */
  subtitle?: string;
  /** Tokens rendered as <kbd> chips on the right. */
  shortcut?: string;
  /** Shown above the first row of each group, and compared in English. */
  group: Msg;
  run: () => void;
}

const ROW_ICON = { command: Command, project: Command, file: FileText, setting: Settings };

// Per-field fuzzy weights: title hits outrank subtitle hits outrank id/group.
const W_TITLE = 1;
const W_ALIAS = 0.9;
const W_SUBTITLE = 0.7;
const W_META = 0.4;

/** Both languages are searched: somebody may know a command from an English guide. */
const inBoth = (text: Msg | undefined, weight: number): FuzzyField[] =>
  text === undefined
    ? []
    : [
        { text: tr(text), weight },
        { text: english(text), weight },
      ];

/** Hard cap on rendered rows in ranked/file mode — the listbox scrolls, but
 *  thousands of buttons would make every keystroke re-render sluggish. */
const RANKED_ROW_CAP = 250;

interface FileHit {
  name: string;
  relPath: string;
}

const FILE_INDEX_CAP = 2000;
const FILE_INDEX_MAX_DEPTH = 12;


// Mirrors FileTree's shouldHide pruning (dotfiles cover .git/.typeward) plus
// the junk directories the walker must not descend into.
const skipEntry = (name: string): boolean => {
  if (name.startsWith(".")) return true;
  return (
    name === "node_modules" || name === "build" || name === "out" || name === "dist"
  );
};

const joinPath = (parent: string, name: string): string => {
  if (parent.endsWith("/") || parent.endsWith("\\")) return parent + name;
  return parent.includes("\\") ? `${parent}\\${name}` : `${parent}/${name}`;
};

async function walkProjectFiles(root: string): Promise<FileHit[]> {
  const out: FileHit[] = [];
  const walk = async (abs: string, rel: string, depth: number): Promise<void> => {
    if (out.length >= FILE_INDEX_CAP || depth > FILE_INDEX_MAX_DEPTH) return;
    let entries: DirEntry[];
    try {
      entries = await readDir(abs);
    } catch {
      // Unreadable subtree (permissions, race with a delete) — index the rest.
      return;
    }
    for (const e of entries) {
      if (out.length >= FILE_INDEX_CAP) return;
      if (skipEntry(e.name)) continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory) {
        await walk(joinPath(abs, e.name), childRel, depth + 1);
      } else if (isTextFile(e.name)) {
        out.push({ name: e.name, relPath: childRel });
      }
    }
  };
  await walk(root, "", 0);
  return out;
}

// Cached across palette opens; the key folds in fsVersion so any watcher
// event invalidates it (same re-key scheme FileTree uses).
let fileIndexCache: { key: string; files: FileHit[] } | null = null;

const isRunnable = (cmd: EditorCommand): boolean => {
  if (!cmd.when) return true;
  try {
    return cmd.when();
  } catch {
    return false;
  }
};

export const CommandPalette: Component = () => {
  const [query, setQuery] = createSignal("");
  const [selectedIdx, setSelectedIdx] = createSignal(0);
  let inputRef: HTMLInputElement | undefined;
  let restoreFocusTo: HTMLElement | null = null;

  createEffect(() => {
    if (paletteOpen_()) {
      restoreFocusTo =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setQuery(takePaletteSeedQuery() ?? "");
      setSelectedIdx(0);
      // Defer focus until the input has actually rendered.
      queueMicrotask(() => inputRef?.focus());
    } else if (restoreFocusTo) {
      // Hand focus back on close — otherwise it drops to <body> and the
      // keyboard router gates every editor-scoped shortcut until a click.
      if (restoreFocusTo.isConnected) restoreFocusTo.focus();
      else getActiveEditorView()?.focus();
      restoreFocusTo = null;
    }
  });

  // Seeding an ALREADY-open palette (Mod+P while Mod+K is up): the open state
  // doesn't change, so adopt the new query here. On a fresh open the seed was
  // already consumed by the open effect above and this finds nothing.
  createEffect(
    on(
      paletteSeedGeneration_,
      () => {
        if (!paletteOpen_()) return;
        const q = takePaletteSeedQuery();
        if (q === null) return;
        setQuery(q);
        setSelectedIdx(0);
        queueMicrotask(() => inputRef?.focus());
      },
      { defer: true },
    ),
  );

  // Quick-open file index: walked lazily on palette open, re-keyed by watcher
  // events, served from the module cache when nothing changed.
  const [fileIndex] = createResource(
    () => {
      const proj = project();
      return paletteOpen_() && proj ? `${proj.rootPath}|${fsVersion()}` : null;
    },
    async (key) => {
      if (fileIndexCache?.key === key) return fileIndexCache.files;
      const root = project()?.rootPath;
      if (!root) return [];
      const files = await walkProjectFiles(root);
      fileIndexCache = { key, files };
      return files;
    },
  );

  const rows = createMemo<PaletteRow[]>(() => {
    // Whether a command can run depends on the text of the open file, which
    // changes with every key, and on the page, which nothing here follows. So
    // it is asked while the palette is open, and again each time it opens.
    if (!paletteOpen_()) return [];
    const raw = query().trim();
    // "file:" prefix = quick-open mode (what Mod+P seeds): files only,
    // matched against the remainder of the query.
    const fileMode = raw.toLowerCase().startsWith("file:");
    const q = fileMode ? raw.slice("file:".length).trim() : raw;

    const toCommandRow = (c: EditorCommand, group: Msg): PaletteRow => ({
      kind: "command",
      id: c.id,
      title: tr(c.title),
      subtitle: c.subtitle && tr(c.subtitle),
      shortcut: c.shortcut,
      group,
      run: () => {
        noteRecentCommand(c.id);
        closePalette();
        dispatchCommand(c);
      },
    });
    const toProjectRow = (p: Project, group: Msg): PaletteRow => ({
      kind: "project",
      id: `project:${p.rootPath}`,
      title: p.name,
      subtitle: `${p.format === "latex" ? "LaTeX" : "Typst"} · ${p.rootFile}`,
      group,
      run: () => {
        closePalette();
        openProject(p);
      },
    });
    const toFileRow = (f: FileHit, group: Msg): PaletteRow => ({
      kind: "file",
      id: `file:${f.relPath}`,
      title: f.name,
      subtitle: f.relPath,
      group,
      run: () => {
        // The file takes the focus, not the button that the palette came from.
        if (!restoreFocusTo?.closest(".cm-content")) restoreFocusTo = null;
        closePalette();
        const root = project()?.rootPath;
        if (root) requestOpenFile(root, f.relPath);
      },
    });

    const toSettingRow = ({ id, label, section }: Omit<SettingsHit, "score">): PaletteRow => ({
      kind: "setting",
      id: `setting:${id}`,
      title: label,
      subtitle: isSection(id) ? undefined : SECTIONS[section].label,
      group: msg("Settings"),
      run: () => {
        closePalette();
        openSettings(id);
      },
    });

    let fileHits: FileHit[] = [];
    // File rows only make sense with the editor mounted — from the Projects/
    // Settings screens their goto intent has no consumer (same gate as the
    // core.quickOpen command).
    if (editorOnScreen()) {
      try {
        fileHits = fileIndex() ?? [];
      } catch {
        // Resource accessor re-throws a failed walk — the palette still works
        // without file rows.
      }
    }

    if (fileMode) {
      return fileHits
        .map((f) => ({
          f,
          score: scoreFields(q, [
            { text: f.name, weight: W_TITLE },
            { text: f.relPath, weight: W_META },
          ]),
        }))
        .filter((s): s is { f: FileHit; score: number } => s.score !== null)
        .sort((a, b) => b.score - a.score || a.f.relPath.length - b.f.relPath.length)
        .slice(0, RANKED_ROW_CAP)
        .map((s) => toFileRow(s.f, msg("Files")));
    }

    const visibleCommands = registryCommands()
      .filter(isRunnable)
      // Hide bookkeeping commands like the Esc-to-close binding — they
      // exist for the keyboard router, not the palette UI.
      .filter((c) => c.id !== "core.closePalette" && c.id !== "core.togglePalette");
    const openProjects = projects().filter((p) => !isTrashed(p));

    if (!q) {
      // Grouped browse view: recently-used commands first, then recent
      // projects, then every command under its own group.
      const byId = new Map(visibleCommands.map((c) => [c.id, c]));
      const recentRows = recentCommandIds_()
        .map((id) => byId.get(id))
        .filter((c): c is EditorCommand => c !== undefined)
        .map((c) => toCommandRow(c, msg("Recently used")));
      const projectRows = recentProjects(5).map((p) => toProjectRow(p, msg("Recent projects")));
      const groups = new Map<Msg, PaletteRow[]>();
      for (const c of visibleCommands) {
        const group = c.group ?? msg("Commands");
        groups.set(group, [...(groups.get(group) ?? []), toCommandRow(c, group)]);
      }
      const settingRows = sectionsHere().map((id) =>
        toSettingRow({ id, label: SECTIONS[id].label, section: id }),
      );
      // As many as somebody has, and found by their names.
      const snippetGroup = msg("Snippets");
      const snippets = groups.get(snippetGroup) ?? [];
      groups.delete(snippetGroup);
      return [
        ...recentRows,
        ...projectRows,
        ...[...groups.values()].flat(),
        ...settingRows,
        ...snippets,
      ];
    }

    // Ranked mode: one flat list across commands, projects, and files,
    // highest score first; ties break toward shorter titles. Settings stay
    // together, above that list only when one of them is the best match.
    const scored: Array<{ row: PaletteRow; score: number }> = [];
    const found = msg("Results");
    for (const c of visibleCommands) {
      const score = scoreFields(q, [
        ...inBoth(c.title, W_TITLE),
        ...(c.aliases ?? []).map((text) => ({ text, weight: W_ALIAS })),
        ...inBoth(c.subtitle, W_SUBTITLE),
        { text: c.id, weight: W_META },
        ...inBoth(c.group, W_META),
      ]);
      if (score !== null) scored.push({ row: toCommandRow(c, found), score });
    }
    for (const p of openProjects) {
      const score = scoreFields(q, [
        { text: p.name, weight: W_TITLE },
        { text: p.rootFile, weight: W_SUBTITLE },
        { text: p.format, weight: W_META },
      ]);
      if (score !== null) scored.push({ row: toProjectRow(p, found), score });
    }
    for (const f of fileHits) {
      const score = scoreFields(q, [
        { text: f.name, weight: W_TITLE },
        { text: f.relPath, weight: W_META },
      ]);
      if (score !== null) scored.push({ row: toFileRow(f, found), score });
    }
    const results = scored
      .sort((a, b) => b.score - a.score || a.row.title.length - b.row.title.length)
      .slice(0, RANKED_ROW_CAP)
      .map((s) => s.row);
    const settings = searchSettings(q);
    const settingRows = settings.map(toSettingRow);
    return (settings[0]?.score ?? 0) > (scored[0]?.score ?? 0)
      ? [...settingRows, ...results]
      : [...results, ...settingRows];
  });

  // Render sections with the group label as a header. `rows` has the rows of a
  // group next to each other. The absolute index rides along so rows don't need
  // an O(n) indexOf per render.
  const groupedRows = createMemo(() => {
    const list = rows();
    const groups: Array<{
      label: Msg;
      rows: Array<{ row: PaletteRow; idx: number }>;
    }> = [];
    list.forEach((row, idx) => {
      const last = groups[groups.length - 1];
      if (last && last.label === row.group) {
        last.rows.push({ row, idx });
      } else {
        groups.push({ label: row.group, rows: [{ row, idx }] });
      }
    });
    return groups;
  });

  createEffect(() => {
    // Clamp the selection when the row count shrinks.
    const max = rows().length;
    if (selectedIdx() >= max) setSelectedIdx(Math.max(0, max - 1));
  });

  // Selection is aria-activedescendant, not DOM focus, so keyboard moves
  // don't scroll natively — keep the highlighted row inside the fold.
  createEffect(
    on(selectedIdx, (i) => {
      document
        .getElementById(`palette-option-${i}`)
        ?.scrollIntoView({ block: "nearest" });
    }),
  );

  const handleKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const max = rows().length;
      setSelectedIdx((i) => (max === 0 ? 0 : (i + 1) % max));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const max = rows().length;
      setSelectedIdx((i) => (max === 0 ? 0 : (i - 1 + max) % max));
    } else if (e.key === "Enter") {
      if (e.isComposing) return;
      e.preventDefault();
      const row = rows()[selectedIdx()];
      if (row) row.run();
    } else if (e.key === "Escape") {
      e.preventDefault();
      closePalette();
    } else if (e.key === "Tab") {
      // Focus trap: the palette is the only interactive surface while open;
      // letting Tab walk into the obscured background loses the keyboard user.
      e.preventDefault();
    }
  };

  return (
    <Show when={paletteOpen_()}>
      <div
        class="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[max(var(--safe-top),min(120px,14vh))]"
        // Dim only, no blur: the palette card is this scrim's child, and a
        // backdrop-filtered ancestor is a backdrop-root boundary Chromium and
        // WebKit resolve differently (nested backdrop-filters are a WebKit
        // flicker/no-op zone). The card's opaque popover-bg carries the
        // legibility either way.
        style={{ background: "var(--color-overlay-scrim)" }}
        onClick={() => closePalette()}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t("Command palette")}
          class="glass glow-accent w-[560px] max-w-full overflow-hidden rounded-2xl"
          onClick={(e) => e.stopPropagation()}
          style={{ background: "var(--color-popover-bg)" }}
          onKeyDown={handleKey}
        >
          <div class="flex h-[52px] items-center gap-3 border-b border-glass-stroke px-4">
            <Search size={14} class="flex-shrink-0" style={{ opacity: 0.6 }} />
            <input
              ref={(el) => (inputRef = el)}
              placeholder={t("Search commands, files, projects, and settings…")}
              value={query()}
              role="combobox"
              aria-label={t("Search commands, files, projects, and settings")}
              aria-expanded="true"
              aria-controls="palette-listbox"
              aria-activedescendant={
                rows().length > 0 ? `palette-option-${selectedIdx()}` : undefined
              }
              onInput={(e) => {
                setQuery(e.currentTarget.value);
                setSelectedIdx(0);
              }}
              class="-ml-1.5 h-8 min-w-0 flex-1 rounded-md bg-transparent px-1.5 text-base text-fg-1 placeholder:text-fg-2 outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-accent-1)]"
            />
            <Show
              when={!touchAffordances()}
              fallback={
                <IconButton
                  label={t("Close command palette")}
                  touchTarget
                  class="-mr-2.5"
                  onClick={() => closePalette()}
                >
                  <X size={16} />
                </IconButton>
              }
            >
              <kbd
                class="mono rounded px-1.5 py-0.5 text-[10px] text-fg-2"
                style={{
                  background: "var(--color-control-fill)",
                  border: "1px solid var(--color-control-stroke)",
                }}
              >
                esc
              </kbd>
            </Show>
          </div>

          <div
            id="palette-listbox"
            role="listbox"
            aria-label={t("Results")}
            class="max-h-[min(360px,60vh)] overflow-auto scroll p-2"
          >
            <Show
              when={rows().length > 0}
              fallback={
                <div class="px-3 py-8 text-center text-sm text-fg-3">
                  {t('No matches for "{query}"', { query: query() })}
                </div>
              }
            >
              <For each={groupedRows()}>
                {(g) => (
                  <div>
                    <div class="label-xs px-2.5 pb-1.5 pt-2 text-fg-3">{tr(g.label)}</div>
                    <For each={g.rows}>
                      {({ row, idx }) => {
                        const active = () => idx === selectedIdx();
                        return (
                          <button
                            type="button"
                            id={`palette-option-${idx}`}
                            role="option"
                            aria-selected={active()}
                            onClick={() => row.run()}
                            // Not on entering a row: a list that opens or
                            // scrolls under a resting pointer would change what
                            // Enter runs.
                            onPointerMove={(e) => {
                              // WebKit also reports a move, by nothing, when
                              // the row under the pointer is another one.
                              const still = e.movementX === 0 && e.movementY === 0;
                              if (e.pointerType !== "touch" && !still) setSelectedIdx(idx);
                            }}
                            class={`flex ${touchAffordances() ? "h-12" : "h-10"} w-full items-center gap-3 rounded-lg px-2.5 text-left ${
                              active()
                                ? "bg-[var(--color-control-fill-hover)]"
                                : ""
                            }`}
                          >
                            <div
                              class="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-fg-2"
                              style={{ background: "var(--color-control-fill)" }}
                            >
                              <Dynamic component={ROW_ICON[row.kind]} size={12} />
                            </div>
                            <div class="min-w-0 flex-1">
                              <div class="truncate text-base text-fg-1">
                                {row.title}
                              </div>
                              <Show when={row.subtitle}>
                                <div class="mono truncate text-[10px] text-fg-3">
                                  {row.subtitle}
                                </div>
                              </Show>
                            </div>
                            <Show when={hasKeyboard() && row.shortcut}>
                              <div class="flex items-center gap-0.5">
                                <For each={shortcutTokens(row.shortcut!)}>
                                  {(tok) => (
                                    <kbd
                                      class="mono rounded px-1.5 py-0.5 text-[10px] text-fg-2"
                                      style={{
                                        background: "var(--color-control-fill)",
                                        border: "1px solid var(--color-control-stroke)",
                                      }}
                                    >
                                      {tok}
                                    </kbd>
                                  )}
                                </For>
                              </div>
                            </Show>
                          </button>
                        );
                      }}
                    </For>
                  </div>
                )}
              </For>
            </Show>
          </div>

          <div class="mono flex min-h-[34px] items-center gap-3 border-t border-glass-stroke px-3 text-xs text-fg-3">
            <Show when={!touchAffordances()}>
              <span class="flex items-center gap-1">
                <kbd
                  class="rounded px-1 py-0.5 text-[10px]"
                  style={{
                    background: "var(--color-control-fill)",
                    border: "1px solid var(--color-control-stroke)",
                  }}
                >
                  ↑↓
                </kbd>
                {t("navigate##what the arrow keys do in a list")}
              </span>
              <span class="flex items-center gap-1">
                <kbd
                  class="rounded px-1 py-0.5 text-[10px]"
                  style={{
                    background: "var(--color-control-fill)",
                    border: "1px solid var(--color-control-stroke)",
                  }}
                >
                  ↵
                </kbd>
                {t("run##what Enter does with a command")}
              </span>
            </Show>
            <Show when={editorOnScreen()}>
              <button
                type="button"
                // The keyboard stays in the field.
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => {
                  setQuery("file:");
                  setSelectedIdx(0);
                  inputRef?.focus();
                }}
                class={`lift flex items-center gap-1 rounded px-1 hover:text-fg-1 ${
                  touchAffordances() ? "h-11" : "h-6"
                }`}
              >
                <span
                  class="rounded px-1 py-0.5 text-[10px]"
                  style={{
                    background: "var(--color-control-fill)",
                    border: "1px solid var(--color-control-stroke)",
                  }}
                >
                  file:
                </span>{" "}
                {t("only files")}
              </button>
            </Show>
            <span class="ml-auto flex items-center gap-1.5">
              <BrandMark size={12} class="flex-shrink-0" />
              Typeward
            </span>
          </div>
        </div>
      </div>
    </Show>
  );
};

const openProject = (p: Project) => {
  navigateTo(`/editor?path=${encodeURIComponent(p.rootPath)}`);
};
