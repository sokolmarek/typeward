import { readDir, type DirEntry } from "@tauri-apps/plugin-fs";
import { ChevronRight, File as FileIcon, FileText, Folder } from "lucide-solid";
import type { Component } from "solid-js";
import {
  For,
  Show,
  createEffect,
  createResource,
  createSignal,
  on,
  onCleanup,
  onMount,
  untrack,
} from "solid-js";
import {
  anchoredMenuEvent,
  isMenuKey,
  menuEventAtRect,
} from "~/lib/menu-position";
import { isMac } from "~/lib/shortcuts";
import { openFolders, showHiddenFiles } from "~/stores/ui-store";
import { touchAffordances } from "~/stores/viewport-store";
import { fsVersion } from "~/stores/watcher-store";

export interface FileNode {
  name: string;
  /** Absolute path. */
  path: string;
  /** Path relative to root. */
  relPath: string;
  isDir: boolean;
}

interface FileTreeProps {
  rootPath: string;
  /** Relative path of the currently-open file, e.g. "main.tex". */
  activeRelPath: string | null;
  onOpen: (relPath: string) => void;
  /** Right-click or menu key on a row. Gets every selected row, or the one. */
  onMenu?: (nodes: FileNode[], e: MouseEvent) => void;
  /** Right-click on empty tree space (below/around the rows). */
  onEmptyMenu?: (e: MouseEvent) => void;
  /** F2 on a row. */
  onRename?: (node: FileNode) => void;
  /** Delete on a row. Gets every selected row, or the one. */
  onDelete?: (nodes: FileNode[]) => void;
  /** Bumped by "Collapse all" — resets every non-root directory to collapsed. */
  collapseGeneration?: number;
  /** Where the focus goes when its row disappears, for example the new path of
   *  a renamed file. */
  focusNext?: string | null;
}

async function readChildren(
  absPath: string,
  relPath: string,
  showHidden: boolean,
): Promise<FileNode[]> {
  const entries: DirEntry[] = await readDir(absPath);
  return entries
    .filter((e) => showHidden || !isHidden(e.name))
    .map((e) => ({
      name: e.name,
      path: joinPath(absPath, e.name),
      relPath: relPath ? `${relPath}/${e.name}` : e.name,
      isDir: e.isDirectory,
    }))
    .sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    });
}

/** Dot files, Typeward's own folder included, and what a LaTeX compile leaves. */
const isHidden = (name: string): boolean =>
  name.startsWith(".") || /\.(aux|fdb_latexmk|fls|out|toc|log|synctex\.gz)$/.test(name);

function joinPath(parent: string, name: string): string {
  if (parent.endsWith("/") || parent.endsWith("\\")) return parent + name;
  // Use platform-native separator: if the parent has any backslash, treat as Windows.
  return parent.includes("\\") ? `${parent}\\${name}` : `${parent}/${name}`;
}

function treeRows(container: HTMLElement): HTMLButtonElement[] {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>('[role="treeitem"]'),
  );
}

/** What the tree needs to know about a rendered row. */
interface TreeRow {
  node: FileNode;
  /** Open or close it, for a folder. */
  toggle?: () => void;
}

/** Shared by all rows of one tree. */
interface TreeState {
  register: (el: HTMLElement, row: TreeRow) => void;
  isSelected: (relPath: string) => boolean;
  /** Whether to paint the row as selected. One row needs no paint of its own:
   *  the open file is marked already, and the focus ring shows the rest. */
  isMarked: (relPath: string) => boolean;
  /** Handle a click. True when it was a plain one, which also opens the row. */
  press: (e: MouseEvent & { currentTarget: HTMLElement }, node: FileNode) => boolean;
  menu: (e: MouseEvent & { currentTarget: HTMLElement }, node: FileNode) => void;
}

const TYPE_AHEAD_MS = 700;

export const FileTree: Component<FileTreeProps> = (props) => {
  let treeRef: HTMLDivElement | undefined;
  const rowInfo = new WeakMap<Element, TreeRow>();
  const rows = () => (treeRef ? treeRows(treeRef) : []);
  const nodeOf = (row: Element | undefined) => row && rowInfo.get(row)?.node;

  const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set());
  // Where a range starts: the row that was last picked on its own.
  let anchor: string | null = null;

  const selectOnly = (relPath: string) => {
    anchor = relPath;
    setSelected(new Set([relPath]));
  };
  const toggleSelected = (relPath: string) => {
    anchor = relPath;
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(relPath)) next.add(relPath);
      return next;
    });
  };
  const selectUpTo = (relPath: string) => {
    const paths = rows().map((row) => nodeOf(row)?.relPath);
    const to = paths.indexOf(relPath);
    const from = anchor === null ? to : paths.indexOf(anchor);
    if (from < 0) return selectOnly(relPath);
    const range = paths.slice(Math.min(from, to), Math.max(from, to) + 1);
    setSelected(new Set(range.filter((p) => p !== undefined)));
  };
  /** The rows an action on `node` is about. Only rows on screen count, so
   *  nothing out of sight is ever deleted or moved along. */
  const targets = (node: FileNode): FileNode[] =>
    selected().has(node.relPath)
      ? rows()
          .map(nodeOf)
          .filter((n) => n !== undefined && selected().has(n.relPath))
          .map((n) => n!)
      : [node];

  // The selection follows the open file, unless several rows are picked.
  createEffect(
    on(
      () => props.activeRelPath,
      (active) => {
        if (active && !untrack(selected).has(active)) selectOnly(active);
      },
    ),
  );

  const tree: TreeState = {
    register: (el, row) => rowInfo.set(el, row),
    isSelected: (relPath) => selected().has(relPath),
    isMarked: (relPath) =>
      selected().size > 1 ? selected().has(relPath) : relPath === props.activeRelPath,
    press: (e, node) => {
      // WebKit does not focus a button when it is clicked.
      e.currentTarget.focus();
      if (e.shiftKey) {
        selectUpTo(node.relPath);
        return false;
      }
      if (isMac ? e.metaKey : e.ctrlKey) {
        toggleSelected(node.relPath);
        return false;
      }
      selectOnly(node.relPath);
      return true;
    },
    menu: (e, node) => {
      if (!selected().has(node.relPath)) selectOnly(node.relPath);
      props.onMenu?.(targets(node), anchoredMenuEvent(e));
    },
  };

  let typed = "";
  let typedAt = 0;
  /** Focus the next row whose name starts with what was typed. */
  const typeAhead = (key: string, all: HTMLElement[], current: number) => {
    const now = Date.now();
    typed = now - typedAt < TYPE_AHEAD_MS ? typed + key.toLowerCase() : key.toLowerCase();
    typedAt = now;
    const first = typed.length > 1 ? current : current + 1;
    for (let i = 0; i < all.length; i++) {
      const row = all[(Math.max(first, 0) + i) % all.length];
      if (nodeOf(row)?.name.toLowerCase().startsWith(typed)) return row.focus();
    }
  };

  // The ARIA tree pattern over the rendered row buttons, whose DOM order is the
  // visual order. Arrows move the focus and leave the selection alone.
  const onKeyDown = (e: KeyboardEvent) => {
    const all = rows();
    const current = all.findIndex((row) => row === document.activeElement);
    const row = all[current];
    const info = row && rowInfo.get(row);
    if (!row || !info) return;
    const { node, toggle } = info;
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    const expanded = row.getAttribute("aria-expanded");
    const level = (el: Element | undefined) => Number(el?.getAttribute("aria-level"));

    if (isMenuKey(e)) {
      e.stopPropagation();
      if (!selected().has(node.relPath)) selectOnly(node.relPath);
      props.onMenu?.(targets(node), menuEventAtRect(row));
    } else if (e.key === "F2" && plain) {
      props.onRename?.(node);
    } else if (
      (e.key === "Delete" && plain) ||
      (isMac && e.key === "Backspace" && e.metaKey)
    ) {
      props.onDelete?.(targets(node));
    } else if (e.key === " " && !e.altKey) {
      if (e.shiftKey) selectUpTo(node.relPath);
      else toggleSelected(node.relPath);
    } else if (e.key.toLowerCase() === "a" && mod && !e.altKey && !e.shiftKey) {
      setSelected(new Set(all.map((r) => nodeOf(r)!.relPath)));
    } else if (e.key === "Escape" && selected().size > 1) {
      // Solid runs this on the document, where the drawer of a narrow window
      // listens for Escape too.
      e.stopImmediatePropagation();
      selectOnly(node.relPath);
    } else if (!plain) {
      return;
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const next = all[current + (e.key === "ArrowDown" ? 1 : -1)];
      if (e.shiftKey) {
        if (!selected().has(node.relPath)) selectOnly(node.relPath);
        const nextNode = nodeOf(next);
        if (nextNode) selectUpTo(nextNode.relPath);
      }
      next?.focus();
    } else if (e.key === "Home") {
      all[0].focus();
    } else if (e.key === "End") {
      all[all.length - 1].focus();
    } else if (e.key === "ArrowRight") {
      if (expanded === "false") toggle?.();
      // On an open folder, on to its first child.
      else if (expanded === "true" && level(all[current + 1]) === level(row) + 1) {
        all[current + 1].focus();
      }
    } else if (e.key === "ArrowLeft") {
      if (expanded === "true") toggle?.();
      else {
        // On a file or a closed folder, up to the folder that holds it.
        all
          .slice(0, current)
          .reverse()
          .find((r) => level(r) === level(row) - 1)
          ?.focus();
      }
    } else if (e.key.length === 1) {
      typeAhead(e.key, all, current);
    } else {
      return;
    }
    e.preventDefault();
  };

  // Exactly one row is in the Tab order: the one that has or had the focus,
  // else the open file, else the first. Rows come and go on their own (folders
  // load one by one, the watcher reads them again), so this runs after every
  // change of the rows. Attributes it writes are not observed, so it cannot
  // wake itself.
  let focusedRow: HTMLElement | null = null;
  let focusedIndex = 0;
  const settleRows = () => {
    const all = rows();
    if (all.length === 0) return;
    if (focusedRow && !focusedRow.isConnected) {
      // The focused row was deleted, moved or renamed. Without this the focus
      // is lost to the page, and the next key with it.
      const lost = document.activeElement === document.body || !document.activeElement;
      focusedRow = null;
      if (lost) {
        const next =
          all.find((row) => nodeOf(row)?.relPath === props.focusNext) ??
          all[Math.min(focusedIndex, all.length - 1)];
        next.focus();
      }
    }
    if (focusedRow) focusedIndex = all.indexOf(focusedRow as HTMLButtonElement);
    const stop =
      focusedRow ??
      all.find((row) => row.getAttribute("aria-current") === "true") ??
      all[0];
    for (const row of all) row.tabIndex = row === stop ? 0 : -1;

    const shown = new Set(all.map((row) => nodeOf(row)?.relPath));
    if ([...selected()].some((p) => !shown.has(p))) {
      setSelected(new Set([...selected()].filter((p) => shown.has(p))));
    }
  };
  const onFocusIn = (e: FocusEvent) => {
    const row = e.target as HTMLElement;
    if (row.getAttribute("role") !== "treeitem") return;
    focusedRow = row;
    for (const other of rows()) other.tabIndex = other === row ? 0 : -1;
    focusedIndex = rows().indexOf(row as HTMLButtonElement);
  };

  onMount(() => {
    let queued = false;
    const schedule = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        settleRows();
      });
    };
    schedule();
    const observer = new MutationObserver(schedule);
    observer.observe(treeRef!, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-current"],
    });
    onCleanup(() => observer.disconnect());
  });

  return (
    <div
      ref={treeRef}
      role="tree"
      aria-label="Project files"
      aria-multiselectable="true"
      class="scroll h-full overflow-auto px-1.5 pb-2"
      onKeyDown={onKeyDown}
      onFocusIn={onFocusIn}
      onContextMenu={(e) => props.onEmptyMenu?.(anchoredMenuEvent(e))}
    >
      <DirectoryNode
        path={props.rootPath}
        relPath=""
        name="root"
        depth={0}
        position={1}
        siblings={1}
        activeRelPath={props.activeRelPath}
        tree={tree}
        onOpen={props.onOpen}
        collapseGeneration={props.collapseGeneration}
        startExpanded
      />
    </div>
  );
};

interface DirectoryNodeProps {
  path: string;
  relPath: string;
  name: string;
  depth: number;
  /** Its place among the entries of its folder, from 1. */
  position: number;
  siblings: number;
  activeRelPath: string | null;
  tree: TreeState;
  onOpen: (relPath: string) => void;
  collapseGeneration?: number;
  startExpanded?: boolean;
}

const DirectoryNode: Component<DirectoryNodeProps> = (props) => {
  const [expanded, setExpanded] = createSignal(props.startExpanded ?? openFolders.has(props.path));
  createEffect(() => {
    if (expanded()) openFolders.add(props.path);
    else openFolders.delete(props.path);
  });
  // "Collapse all" bump: fold every non-root directory. The root (depth 0)
  // stays open so the tree never fully disappears.
  createEffect(
    on(
      () => props.collapseGeneration,
      () => {
        if (props.depth > 0) setExpanded(false);
        // Those inside a closed folder are not here to hear of it.
        else openFolders.clear();
      },
      { defer: true },
    ),
  );
  // Source bundles the expanded path with fsVersion so any watcher event
  // bumps the cache key and forces a re-read. Cheap for shallow trees;
  // refine to a per-directory invalidation if it becomes a hotspot.
  // Reuse the previous fetch's node objects for unchanged entries so the
  // reference-keyed <For> below keeps row DOM alive across watcher bumps —
  // otherwise every save collapses nested folders (fresh DirectoryNode =
  // fresh `expanded` signal) and drops the focused row.
  let prevByRelPath = new Map<string, FileNode>();
  let fetchGen = 0;
  const [children] = createResource(
    () =>
      expanded() ? `${props.path}|${fsVersion()}|${showHiddenFiles()}` : null,
    async (key) => {
      if (!key) return [];
      const gen = ++fetchGen;
      const fresh = await readChildren(
        props.path,
        props.relPath,
        untrack(showHiddenFiles),
      );
      const merged = fresh.map((node) => {
        const prev = prevByRelPath.get(node.relPath);
        // path must match too: the tree survives in-editor project switches,
        // and a relPath collision across roots would resurrect the previous
        // project's node (stale absolute path) in the new project's tree.
        return prev && prev.isDir === node.isDir && prev.path === node.path
          ? prev
          : node;
      });
      // Only the newest in-flight fetch may commit the identity map —
      // createResource is latest-wins for the value, and the map must track
      // the node objects actually rendered.
      if (gen === fetchGen) {
        prevByRelPath = new Map(merged.map((node) => [node.relPath, node]));
      }
      return merged;
    },
  );

  const selfNode = (): FileNode => ({
    name: props.name,
    path: props.path,
    relPath: props.relPath,
    isDir: true,
  });

  return (
    <div>
      <Show when={props.depth > 0}>
        <button
          ref={(el) =>
            props.tree.register(el, {
              node: selfNode(),
              toggle: () => setExpanded((v) => !v),
            })
          }
          type="button"
          role="treeitem"
          // depth already counts from 1 for the first visible ring (the depth-0
          // root renders no row), which is exactly aria-level's 1-based scale.
          aria-level={props.depth}
          aria-posinset={props.position}
          aria-setsize={props.siblings}
          tabIndex={-1}
          onClick={(e) => {
            if (props.tree.press(e, selfNode())) setExpanded((v) => !v);
          }}
          onContextMenu={(e) => props.tree.menu(e, selfNode())}
          aria-expanded={expanded()}
          aria-selected={props.tree.isSelected(props.relPath)}
          class={`lift flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-base ${
            props.tree.isMarked(props.relPath)
              ? "bg-[var(--color-selection-bg)] text-fg-1"
              : "text-fg-2 hover:bg-[var(--color-control-fill)]"
          }`}
          // 44px rows + a wider indent step on coarse pointers — keying this
          // on width gave landscape tablets the small desktop rows.
          classList={{ "min-h-11": touchAffordances() }}
          style={{
            "padding-left": `${4 + props.depth * (touchAffordances() ? 16 : 12)}px`,
          }}
        >
          <ChevronRight
            class={`ui-icon-menu transition ${expanded() ? "rotate-90" : ""}`}
          />
          <Folder class="ui-icon-menu text-fg-3" />
          <span class="truncate">{props.name}</span>
        </button>
      </Show>
      <Show when={expanded() || props.depth === 0}>
        <Show when={children.error}>
          <div
            class="flex items-center gap-1.5 px-1.5 py-1 text-xs text-[var(--color-err)]"
            style={{ "padding-left": `${22 + props.depth * 12}px` }}
            title={String(children.error)}
          >
            <span class="truncate">Couldn't read this folder</span>
          </div>
        </Show>
        {/* Guard the For: a Solid resource value accessor re-throws once the
            fetcher rejected, so reading children() while errored would abort
            this node's render (the error row above would never commit) and
            emit a recurring unhandled rejection on each watcher re-key. */}
        <Show when={!children.error}>
          <For each={children() ?? []}>
            {(child, index) =>
              child.isDir ? (
                <DirectoryNode
                  path={child.path}
                  relPath={child.relPath}
                  name={child.name}
                  depth={props.depth + 1}
                  position={index() + 1}
                  siblings={children()!.length}
                  activeRelPath={props.activeRelPath}
                  tree={props.tree}
                  onOpen={props.onOpen}
                  collapseGeneration={props.collapseGeneration}
                />
              ) : (
                <FileEntry
                  node={child}
                  depth={props.depth + 1}
                  position={index() + 1}
                  siblings={children()!.length}
                  active={props.activeRelPath === child.relPath}
                  tree={props.tree}
                  onOpen={props.onOpen}
                />
              )
            }
          </For>
        </Show>
      </Show>
    </div>
  );
};

const FileEntry: Component<{
  node: FileNode;
  depth: number;
  position: number;
  siblings: number;
  active: boolean;
  tree: TreeState;
  onOpen: (relPath: string) => void;
}> = (props) => {
  const Icon = pickIcon(props.node.name);
  return (
    <button
      ref={(el) => props.tree.register(el, { node: props.node })}
      type="button"
      role="treeitem"
      aria-level={props.depth}
      aria-posinset={props.position}
      aria-setsize={props.siblings}
      tabIndex={-1}
      onClick={(e) => {
        if (props.tree.press(e, props.node)) props.onOpen(props.node.relPath);
      }}
      onContextMenu={(e) => props.tree.menu(e, props.node)}
      aria-selected={props.tree.isSelected(props.node.relPath)}
      // The open file, which is not always the selected one.
      aria-current={props.active ? "true" : undefined}
      class={`lift flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-base ${
        props.active ? "side-active" : ""
      } ${
        props.tree.isMarked(props.node.relPath)
          ? "bg-[var(--color-selection-bg)] text-fg-1"
          : "text-fg-2 hover:bg-[var(--color-control-fill)]"
      }`}
      classList={{ "min-h-11": touchAffordances() }}
      style={{
        "padding-left": `${22 + props.depth * (touchAffordances() ? 16 : 12)}px`,
      }}
    >
      <Icon class="ui-icon-menu text-fg-3" />
      <span class="truncate">{props.node.name}</span>
    </button>
  );
};

function pickIcon(name: string): Component<{ size?: number; class?: string }> {
  const lower = name.toLowerCase();
  if (lower.endsWith(".tex") || lower.endsWith(".typ") || lower.endsWith(".md") || lower.endsWith(".markdown")) {
    return FileText;
  }
  return FileIcon;
}
