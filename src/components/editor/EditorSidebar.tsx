import { t, tn } from "~/i18n";
import { compare } from "~/i18n/format";
import { joinProjectPath as joinAbs, isProtectedPath } from "~/lib/project-paths";
import { describeIpcError } from "~/lib/errors";
import {
  BookMarked,
  ChevronsDownUp,
  ClipboardCopy,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Files,
  FilePlus,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Import,
  GitBranch,
  ListTodo,
  MessageSquare,
  Pencil,
  Search,
  Settings2,
  Trash2,
} from "lucide-solid";
import { exists, readDir, type DirEntry } from "@tauri-apps/plugin-fs";
import type { Component } from "solid-js";
import {
  For,
  Show,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  onCleanup,
  onMount,
  untrack,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { FileTree, type FileNode } from "~/components/editor/FileTree";
import { OutlinePanel } from "~/components/editor/OutlinePanel";
import { ReferencesPanel } from "~/components/references/ReferencesPanel";
import { WordCounts } from "~/components/editor/WordCounts";
import { SearchPanel } from "~/components/editor/SearchPanel";
import { TodoPanel } from "~/components/editor/TodoPanel";
import { CommitPanel } from "~/components/vcs/CommitPanel";
import { ReviewPanel } from "~/components/reviews/ReviewPanel";
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
  createContextMenuState,
} from "~/components/primitives/ContextMenu";
import { Dialog } from "~/components/primitives/Dialog";
import { Button } from "~/components/primitives/Button";
import { deletePathAndCloseTabs } from "~/commands/actions";
import { copyRelPath, revealInFileManager } from "~/commands/file-actions";
import * as ipc from "~/ipc";
import { notifyLocalPathsChanged } from "~/integrations/cloud/init";
import { recordError } from "~/lib/telemetry";
import { notifyError, notifySuccess } from "~/lib/toast";
import { showRefs } from "~/integrations/references/availability";
import {
  activeFile,
  project,
  remapOpenFilesUnderDir,
  renameOpenFile,
  updateProject,
} from "~/stores/editor-store";
import { openProjectSettings } from "~/components/editor/ProjectSettingsDialog";
import { isTextFile } from "~/lib/file-kinds";
import { inBackground } from "~/lib/in-background";
import { handleTablistKeydown, rovingTabIndex } from "~/lib/tablist-nav";
import { pickFiles } from "~/lib/pick-files";
import { isTauriMobile } from "~/lib/platform";
import { fileManagerLabel } from "~/lib/platform-nouns";
import { isMac } from "~/lib/shortcuts";
import {
  openCommentThreadCount,
  remapThreadDir,
  remapThreadFile,
} from "~/stores/review-store";
import { todoCount } from "~/stores/todo-store";
import {
  setShowHiddenFiles,
  setSidebarAction,
  showHiddenFiles,
  sidebarAction,
} from "~/stores/ui-store";
import { getActiveEditorView } from "~/stores/editor-view-store";
import { touchAffordances } from "~/stores/viewport-store";
import { isGitRepo, recheckGitRepo } from "~/stores/git-store";

/**
 * Shared left sidebar for the editor's TextShell.
 * Owns search + tabs + FileTree + outline + project footer. Lives in its
 * own file to keep the shell component lean.
 *
 * Selection state (which tab is active, whether the outline is
 * collapsed) is owned by the parent shell — keeps the sidebar reusable
 * and lets future shells decide what tabs they support.
 */

export type LeftTab = "files" | "search" | "references" | "scm" | "review" | "todo";

interface SidebarTab {
  id: LeftTab;
  label: string;
  icon: Component<{ size?: number }>;
  count?: number;
}

interface EditorSidebarProps {
  tab: LeftTab;
  setTab: (t: LeftTab) => void;
  outlineCollapsed: boolean;
  setOutlineCollapsed: (fn: (v: boolean) => boolean) => void;
  /** Resolves to whether the file is in front in the editor now. */
  onSelectFile: (relPath: string) => Promise<boolean>;
  /** Reports the tab strip's natural width so the shell can fit the sidebar. */
  onTabsMeasured?: (px: number) => void;
  /** Inside the sheet of the tablet layout: no frame, and what one taps at the
   *  bottom, within reach. Words and project settings are in its More sheet. */
  inSheet?: boolean;
}

/** What the shared NamePromptDialog is currently asking for. */
interface PromptRequest {
  title: string;
  placeholder: string;
  initial: string;
  confirmLabel: string;
  /** Throws (Error/string) to surface an inline error; resolve = success + close.
   *  Resolves to true to put the cursor in the editor afterwards. */
  onConfirm: (value: string) => Promise<boolean | void> | void;
}

/** Payload for the FileTree context menu (which surface was right-clicked). */
type FileMenuPayload = { nodes: FileNode[] } | "empty";

/** Without the entries that lie in a folder that is in the list itself. */
const topmost = (nodes: FileNode[]): FileNode[] =>
  nodes.filter(
    (n) => !nodes.some((dir) => dir.isDir && n.relPath.startsWith(`${dir.relPath}/`)),
  );

/** The names for a question, one per line, not more than fit a dialog. */
const listNames = (nodes: FileNode[]): string => {
  const names = nodes.slice(0, 10).map((n) => n.relPath);
  const rest = nodes.length - names.length;
  return [...names, ...(rest > 0 ? [tn(rest, "and {n} more", "and {n} more")] : [])].join("\n");
};

/** The question before the files are deleted for good, or go to the trash. */
const askToDelete = (nodes: FileNode[], forGood: boolean): string => {
  const [{ name, isDir }] = nodes;
  if (nodes.length > 1) {
    const n = nodes.length;
    const question = forGood
      ? tn(
          n,
          "Delete {n} item? You cannot undo this.",
          "Delete {n} items? You cannot undo this.",
        )
      : tn(
          n,
          "Move {n} item to the trash? Any unsaved changes in these files will be lost. You can restore them from your system trash.",
          "Move {n} items to the trash? Any unsaved changes in these files will be lost. You can restore them from your system trash.",
        );
    return `${question}\n\n${listNames(nodes)}`;
  }
  if (forGood) {
    return isDir
      ? t('Delete the folder "{name}" and its contents? You cannot undo this.', { name })
      : t('Delete "{name}"? You cannot undo this.', { name });
  }
  return isDir
    ? t(
        'Move the folder "{name}" and its contents to the trash? Any unsaved changes in its files will be lost. You can restore it from your system trash.',
        { name },
      )
    : t(
        'Move "{name}" to the trash? Any unsaved changes in this file will be lost. You can restore it from your system trash.',
        { name },
      );
};

/**
 * Flat list of the project's directories (rel paths, forward slashes) for the
 * Move to… picker. Depth/entry-capped walk; hidden and dependency dirs are
 * skipped like the FileTree hides them.
 */
async function listProjectDirs(rootPath: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (abs: string, rel: string, depth: number): Promise<void> => {
    if (depth >= 6 || out.length >= 200) return;
    let entries: DirEntry[];
    try {
      entries = await readDir(abs);
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory || e.name.startsWith(".") || e.name === "node_modules") continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      out.push(childRel);
      await walk(joinAbs(abs, e.name), childRel, depth + 1);
    }
  };
  await walk(rootPath, "", 0);
  return out.sort(compare);
}

const DELETE_KEY = isMac ? "Mod+Backspace" : "Delete";

/** The entries that may be renamed, moved or deleted here. */
const changeable = (nodes: FileNode[]): FileNode[] =>
  nodes.filter((n) => !isProtectedPath(n.relPath));

export const EditorSidebar: Component<EditorSidebarProps> = (props) => {
  const [prompt, setPrompt] = createSignal<PromptRequest | null>(null);
  const [collapseGen, setCollapseGen] = createSignal(0);
  const fileMenu = createContextMenuState<FileMenuPayload>();
  // The path that a renamed or moved row comes back under.
  const [focusNext, setFocusNext] = createSignal<string | null>(null);

  // When the sidebar is dragged narrower than the tab strip's natural width,
  // tabs collapse to icon-only. The natural width is measured off a hidden
  // full-label clone (below) so it stays known even while compact renders.
  const [compact, setCompact] = createSignal(false);
  let naturalWidth = 0;
  let measureStripRef: HTMLDivElement | undefined;

  // Mobile has no git IPC at all (the commands are cfg-gated off), so the tab
  // never appears there rather than offering actions that cannot run.
  const showScm = () => ipc.gitAvailable() && isGitRepo();
  onMount(recheckGitRepo);

  // If SCM was active and the project switched to a non-repo, the tab strip
  // no longer shows it — bounce to Files.
  createEffect(() => {
    if (!showScm() && props.tab === "scm") props.setTab("files");
  });

  createEffect(() => {
    if (!showRefs() && props.tab === "references") props.setTab("files");
  });

  // ---- File-tree operations (header buttons + context menus) --------------

  /** Directory portion of a rel path ("chapters/intro.tex" -> "chapters"). */
  const parentRel = (relPath: string): string => {
    const i = relPath.replace(/\\/g, "/").lastIndexOf("/");
    return i < 0 ? "" : relPath.slice(0, i);
  };

  const openNewFilePrompt = (dirRel: string) => {
    const seed = dirRel ? `${dirRel}/` : "";
    setPrompt({
      title: t("New file"),
      placeholder: "name.tex",
      initial: seed,
      confirmLabel: t("Create"),
      onConfirm: async (value) => {
        const p = project();
        const name = value.trim().replace(/\\/g, "/");
        if (!p || !name) return;
        // The write IPC replaces the target unconditionally — an existing name
        // would silently wipe that file.
        if (await exists(`${p.rootPath}/${name}`)) {
          throw new Error(t("A file with this name already exists"));
        }
        try {
          // Validates the project-relative path and creates parent dirs, so
          // "chapters/intro.tex" also works as a folder shortcut.
          await ipc.writeProjectTextFile(p.rootPath, name, "");
        } catch (e) {
          recordError("new-file", `creating ${name} failed`, e);
          throw e;
        }
        notifyLocalPathsChanged(p.rootPath, { changed: [name] });
        return props.onSelectFile(name);
      },
    });
  };

  const openNewFolderPrompt = (dirRel: string) => {
    const seed = dirRel ? `${dirRel}/` : "";
    setPrompt({
      title: t("New folder"),
      placeholder: t("chapters##an example of a folder name"),
      initial: seed,
      confirmLabel: t("Create"),
      onConfirm: async (value) => {
        const p = project();
        const name = value.trim().replace(/\\/g, "/").replace(/\/+$/, "");
        if (!p || !name) return;
        if (await exists(`${p.rootPath}/${name}`)) {
          throw new Error(t("A folder with this name already exists"));
        }
        try {
          await ipc.createProjectDir(p.rootPath, name);
        } catch (e) {
          recordError("new-folder", `creating ${name} failed`, e);
          throw e;
        }
      },
    });
  };

  /**
   * Post-move/rename bookkeeping shared by Rename… and Move to…: repoint open
   * buffers, keep comment/TODO threads attached, and re-target the project's
   * entry file when it travelled with the move.
   */
  const afterPathMove = async (node: FileNode, newRel: string) => {
    const p = project();
    if (!p) return;
    if (node.isDir) {
      remapOpenFilesUnderDir(node.relPath, newRel, p.rootPath);
      remapThreadDir(node.relPath, newRel);
      const prefix = `${node.relPath}/`;
      if (p.rootFile.startsWith(prefix)) {
        const newRoot = `${newRel}/${p.rootFile.slice(prefix.length)}`;
        try {
          updateProject(await ipc.setProjectRootFile(p.rootPath, newRoot));
        } catch (e) {
          recordError("move-path", `repointing rootFile to ${newRoot} failed`, e);
        }
      }
    } else {
      // Keep an open buffer attached (content + dirty preserved).
      renameOpenFile(node.relPath, newRel, joinAbs(p.rootPath, newRel));
      if (p.rootFile === node.relPath) {
        try {
          updateProject(await ipc.setProjectRootFile(p.rootPath, newRel));
        } catch (e) {
          recordError("move-path", `repointing rootFile to ${newRel} failed`, e);
        }
      }
      remapThreadFile(node.relPath, newRel);
    }
  };

  const openRenamePrompt = (node: FileNode) => {
    const dir = parentRel(node.relPath);
    setPrompt({
      title: node.isDir ? t("Rename folder") : t("Rename file"),
      placeholder: node.isDir ? t("chapters##an example of a folder name") : "name.tex",
      initial: node.name,
      confirmLabel: t("Rename"),
      onConfirm: async (value) => {
        const p = project();
        const trimmed = value.trim().replace(/\\/g, "/");
        if (!p || !trimmed || trimmed === node.name) return;
        const newRel = dir ? `${dir}/${trimmed}` : trimmed;
        if (newRel === node.relPath) return;
        try {
          await ipc.renameProjectFile(p.rootPath, node.relPath, newRel);
        } catch (e) {
          recordError("rename-file", `renaming ${node.relPath} failed`, e);
          throw e;
        }
        setFocusNext(newRel);
        notifyLocalPathsChanged(p.rootPath, { removed: [node.relPath], changed: [newRel] });
        await afterPathMove(node, newRel);
      },
    });
  };

  // Pick files anywhere on disk and copy them into `dirRel` ("" = project
  // root). The dialog returns absolute paths, which is exactly why the copy
  // happens in the Rust import IPC rather than through the fs plugin.
  const addFiles = async (dirRel: string) => {
    const p = project();
    if (!p) return;
    try {
      const paths = await pickFiles("any", { multiple: true, title: t("Add files to project") });
      if (paths.length === 0) return;
      const created = await ipc.importFilesIntoProject(p.rootPath, dirRel, paths);
      if (created.length === 0) return;
      notifyLocalPathsChanged(p.rootPath, { changed: created });
      notifySuccess(
        created.length === 1
          ? t("Added {name}", { name: created[0].split("/").pop()! })
          : tn(created.length, "Added {n} file", "Added {n} files"),
      );
    } catch (e) {
      notifyError(t("Couldn't add files"), describeIpcError(e));
      recordError("import-files", `importing into ${dirRel || "the project root"} failed`, e);
    }
  };

  // ---- Move to… dialog ----------------------------------------------------

  const [moveNodes, setMoveNodes] = createSignal<FileNode[]>([]);
  const [moveDirs] = createResource(
    () => (moveNodes().length > 0 ? (project()?.rootPath ?? null) : null),
    async (root) => (root ? await listProjectDirs(root) : []),
    { initialValue: [] },
  );
  // Valid destinations: the root plus every project dir, minus the one that
  // holds everything already (a no-op move) and the subtree of a moved folder.
  const moveTargets = createMemo<string[]>(() => {
    const nodes = moveNodes();
    if (nodes.length === 0) return [];
    return ["", ...(moveDirs() ?? [])].filter(
      (d) =>
        !nodes.every((n) => parentRel(n.relPath) === d) &&
        !nodes.some(
          (n) => n.isDir && (d === n.relPath || d.startsWith(`${n.relPath}/`)),
        ),
    );
  });

  const doMove = async (destRel: string) => {
    const nodes = moveNodes().filter((n) => parentRel(n.relPath) !== destRel);
    const p = project();
    setMoveNodes([]);
    if (!p) return;
    const failed: string[] = [];
    for (const node of nodes) {
      try {
        const newRel = await ipc.moveProjectPath(p.rootPath, node.relPath, destRel);
        setFocusNext(newRel);
        notifyLocalPathsChanged(p.rootPath, { removed: [node.relPath], changed: [newRel] });
        await afterPathMove(node, newRel);
      } catch (e) {
        failed.push(`"${node.relPath}": ${describeIpcError(e)}`);
        recordError("move-path", `moving ${node.relPath} failed`, e);
      }
    }
    if (failed.length > 0) notifyError(t("Couldn't move"), failed.join("\n"));
  };

  const duplicateFile = async (node: FileNode) => {
    const p = project();
    if (!p) return;
    try {
      const newRel = await ipc.duplicateProjectFile(p.rootPath, node.relPath);
      notifyLocalPathsChanged(p.rootPath, { changed: [newRel] });
      // A copy of a figure has nothing to show in the editor.
      if (isTextFile(newRel)) await props.onSelectFile(newRel);
      else notifySuccess(t('Duplicated as "{name}"', { name: newRel.split("/").pop()! }));
    } catch (e) {
      notifyError(t("Couldn't duplicate file"), describeIpcError(e));
      recordError("duplicate-file", `duplicating ${node.relPath} failed`, e);
    }
  };

  const deletePaths = async (picked: FileNode[]) => {
    const p = project();
    const nodes = topmost(picked);
    if (!p || nodes.length === 0) return;
    const { ask } = await import("@tauri-apps/plugin-dialog");
    // A tablet has no trash that an app could move a file to.
    const forGood = isTauriMobile();
    const ok = await ask(askToDelete(nodes, forGood), {
      title: t("Delete"),
      kind: "warning",
      okLabel: forGood ? t("Delete") : t("Move to trash"),
      cancelLabel: t("Cancel"),
    });
    if (!ok) return;
    // On to the neighbour, not back to the row that was renamed last.
    setFocusNext(null);
    const failed: string[] = [];
    for (const node of nodes) {
      try {
        // Review threads are left in place: the file is trash-recoverable.
        await deletePathAndCloseTabs(p, node.relPath);
        notifyLocalPathsChanged(p.rootPath, { removed: [node.relPath] });
      } catch (e) {
        failed.push(`"${node.relPath}": ${describeIpcError(e)}`);
        recordError("delete-path", `deleting ${node.relPath} failed`, e);
      }
    }
    if (failed.length > 0) notifyError(t("Couldn't delete"), failed.join("\n"));
  };

  const collapseAll = () => setCollapseGen((g) => g + 1);

  // The commands for a file are about the open one.
  createEffect(() => {
    const action = sidebarAction();
    if (!action) return;
    setSidebarAction(null);
    untrack(() => {
      const p = project();
      const relPath = activeFile()?.relPath;
      const node: FileNode | undefined =
        p && relPath
          ? {
              name: relPath.split("/").pop()!,
              path: joinAbs(p.rootPath, relPath),
              relPath,
              isDir: false,
            }
          : undefined;
      if (action === "newFile") openNewFilePrompt("");
      else if (action === "newFolder") openNewFolderPrompt("");
      else if (action === "addFiles") inBackground(addFiles(""));
      else if (action === "collapseAll") collapseAll();
      else if (!node) return;
      else if (action === "renameFile") openRenamePrompt(node);
      else if (action === "duplicateFile") inBackground(duplicateFile(node));
      else if (action === "moveFile") setMoveNodes([node]);
      else inBackground(deletePaths([node]));
    });
  });

  // The tabs shown, in order. Files always; Review/TODO carry live counters.
  // The label + icon serve the full and compact renderings.
  const tabDefs = createMemo<SidebarTab[]>(() => [
    { id: "files", label: t("Files"), icon: Files },
    { id: "search", label: t("Search"), icon: Search },
    ...(showRefs()
      ? [{ id: "references" as LeftTab, label: t("Refs"), icon: BookMarked }]
      : []),
    ...(showScm() ? [{ id: "scm" as LeftTab, label: t("SCM"), icon: GitBranch }] : []),
    { id: "review", label: t("Review"), icon: MessageSquare, count: openCommentThreadCount() },
    { id: "todo", label: "TODO", icon: ListTodo, count: todoCount() },
    // History moved to the top-bar HistoryMenu popover (2026-07-19).
  ]);

  // Natural width is measured off the hidden full-label clone, not the visible
  // strip — so a compact (icon-only) render can't shrink the measured width and
  // trap the strip in compact mode. The shell sizes the sidebar to this width.
  let tabStripRef: HTMLDivElement | undefined;
  const measureTabs = () => {
    const el = measureStripRef;
    if (!el) return;
    const style = getComputedStyle(el);
    const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    const gap = parseFloat(style.columnGap) || 0;
    const kids = Array.from(el.children) as HTMLElement[];
    let content = padX;
    for (const k of kids) content += k.offsetWidth;
    if (kids.length > 1) content += gap * (kids.length - 1);
    naturalWidth = Math.ceil(content);
    props.onTabsMeasured?.(naturalWidth);
    evaluateCompact();
  };
  // Flip to icons when the visible strip can't fit full labels; expand back with
  // an 8px hysteresis band so it doesn't oscillate at the threshold.
  const evaluateCompact = () => {
    const el = tabStripRef;
    if (!el || naturalWidth === 0) return;
    const avail = el.clientWidth;
    if (!compact() && avail < naturalWidth) setCompact(true);
    else if (compact() && avail >= naturalWidth + 8) setCompact(false);
  };
  createEffect(() => {
    // The tabs, their counters or the language of their names changed.
    tabDefs();
    queueMicrotask(measureTabs);
  });
  onMount(() => {
    if (!tabStripRef) return;
    const ro = new ResizeObserver(() => evaluateCompact());
    ro.observe(tabStripRef);
    onCleanup(() => ro.disconnect());
  });

  // ---- File-tree menus ----------------------------------------------------

  type MenuAction = { act: (run: () => void) => () => void };

  const NodeMenu: Component<MenuAction & { node: FileNode }> = (menu) => {
    const { node } = menu;
    const dir = node.isDir ? node.relPath : parentRel(node.relPath);
    return (
      <>
        <Show when={!node.isDir}>
          <ContextMenuItem
            icon={FolderOpen}
            label={t("Open")}
            onClick={menu.act(() => inBackground(props.onSelectFile(node.relPath)))}
          />
        </Show>
        <Show when={!isProtectedPath(node.relPath)}>
          <ContextMenuItem
            icon={Pencil}
            label={t("Rename…")}
            shortcut="F2"
            onClick={menu.act(() => openRenamePrompt(node))}
          />
          <Show when={!node.isDir}>
            <ContextMenuItem
              icon={Copy}
              label={t("Duplicate")}
              onClick={menu.act(() => inBackground(duplicateFile(node)))}
            />
          </Show>
          <ContextMenuItem
            icon={FolderInput}
            label={t("Move to…")}
            onClick={menu.act(() => setMoveNodes([node]))}
          />
          <ContextMenuSeparator />
          <ContextMenuItem
            icon={FilePlus}
            label={t("New file here")}
            onClick={menu.act(() => openNewFilePrompt(dir))}
          />
          <ContextMenuItem
            icon={FolderPlus}
            label={t("New folder here")}
            onClick={menu.act(() => openNewFolderPrompt(dir))}
          />
          <ContextMenuItem
            icon={Import}
            label={t("Add files here…")}
            onClick={menu.act(() => inBackground(addFiles(dir)))}
          />
          <ContextMenuSeparator />
        </Show>
        <ContextMenuItem
          icon={ClipboardCopy}
          label={t("Copy relative path")}
          onClick={menu.act(() => inBackground(copyRelPath(node.relPath)))}
        />
        <Show when={!isProtectedPath(node.relPath)}>
          <Show when={ipc.isDesktop()}>
            <ContextMenuItem
              icon={ExternalLink}
              label={fileManagerLabel()}
              onClick={menu.act(() => inBackground(revealInFileManager(node.relPath)))}
            />
          </Show>
          <ContextMenuSeparator />
          <ContextMenuItem
            icon={Trash2}
            label={t("Delete…")}
            danger
            shortcut={DELETE_KEY}
            onClick={menu.act(() => inBackground(deletePaths([node])))}
          />
        </Show>
      </>
    );
  };

  const SeveralNodesMenu: Component<MenuAction & { nodes: FileNode[] }> = (menu) => (
    <>
      <ContextMenuItem
        icon={FolderInput}
        label={tn(menu.nodes.length, "Move {n} item to…", "Move {n} items to…")}
        disabled={menu.nodes.length === 0}
        onClick={menu.act(() => setMoveNodes(topmost(menu.nodes)))}
      />
      <ContextMenuSeparator />
      <ContextMenuItem
        icon={Trash2}
        label={tn(menu.nodes.length, "Delete {n} item…", "Delete {n} items…")}
        danger
        disabled={menu.nodes.length === 0}
        shortcut={DELETE_KEY}
        onClick={menu.act(() => inBackground(deletePaths(menu.nodes)))}
      />
    </>
  );

  const EmptyTreeMenu: Component<MenuAction> = (menu) => (
    <>
      <ContextMenuItem
        icon={FilePlus}
        label={t("New file")}
        onClick={menu.act(() => openNewFilePrompt(""))}
      />
      <ContextMenuItem
        icon={FolderPlus}
        label={t("New folder")}
        onClick={menu.act(() => openNewFolderPrompt(""))}
      />
      <ContextMenuItem
        icon={Import}
        label={t("Add files…")}
        onClick={menu.act(() => inBackground(addFiles("")))}
      />
      <ContextMenuSeparator />
      <ContextMenuItem
        icon={ChevronsDownUp}
        label={t("Collapse all")}
        onClick={menu.act(collapseAll)}
      />
      <ContextMenuItem
        icon={showHiddenFiles() ? EyeOff : Eye}
        label={showHiddenFiles() ? t("Hide hidden files") : t("Show hidden files")}
        onClick={menu.act(() => setShowHiddenFiles((shown) => !shown))}
      />
    </>
  );

  return (
    <div
      data-pane="sidebar"
      class={`flex h-full flex-col overflow-hidden ${props.inSheet ? "" : "glass rounded-xl"}`}
    >
      {/* Tab row — Files / Review / TODO. SCM shows only inside git repos and
          Refs only with a configured citation provider. */}
      <div
        ref={tabStripRef}
        role="tablist"
        aria-label={t("Sidebar panels")}
        onKeyDown={(e) =>
          handleTablistKeydown(e, {
            count: tabDefs().length,
            activeIndex: tabDefs().findIndex((t) => t.id === props.tab),
            activate: (i) => props.setTab(tabDefs()[i].id),
          })
        }
        class={`flex flex-shrink-0 items-center overflow-x-auto scroll border-glass-stroke px-2 ${
          props.inSheet ? "order-last justify-around border-t py-1" : "gap-0 border-b pt-1.5"
        }`}
      >
        <For each={tabDefs()}>
          {(t) => {
            const active = () => props.tab === t.id;
            const tab = {
              id: `sidebar-tab-${t.id}`,
              role: "tab" as const,
              "aria-controls": "sidebar-tabpanel",
            };
            if (props.inSheet) {
              return (
                <button
                  type="button"
                  {...tab}
                  aria-selected={active()}
                  tabIndex={rovingTabIndex(active())}
                  onClick={() => props.setTab(t.id)}
                  class={`flex h-12 min-w-16 flex-col items-center justify-center gap-1 rounded-xl px-2 text-xs ${
                    active() ? "bg-[var(--color-control-fill-hover)] text-fg-1" : "text-fg-2"
                  }`}
                >
                  <Dynamic component={t.icon} size={20} />
                  <span class="leading-none">{t.count ? `${t.label} ${t.count}` : t.label}</span>
                </button>
              );
            }
            return (
              <button
                type="button"
                role="tab"
                id={`sidebar-tab-${t.id}`}
                aria-selected={active()}
                aria-controls="sidebar-tabpanel"
                aria-label={t.label}
                tabIndex={rovingTabIndex(active())}
                title={compact() ? t.label : undefined}
                onClick={() => props.setTab(t.id)}
                class={`relative flex flex-shrink-0 items-center gap-1.5 px-2.5 text-base font-medium ${
                  active() ? "text-fg-1" : "text-fg-3 hover:text-fg-2"
                }`}
                // 44px tabs on coarse pointers. The hidden measurement clone
                // below must mirror this ternary so it measures the same size
                // variant the strip renders.
                style={{ height: touchAffordances() ? "44px" : "var(--ui-row)" }}
              >
                <Show when={compact() && t.id !== "files"} fallback={t.label}>
                  <Dynamic component={t.icon} size={14} />
                </Show>
                <Show when={t.count != null}>
                  <span
                    class="mono rounded-full px-1.5 py-0.5 text-xs"
                    style={{
                      background: active()
                        ? "color-mix(in srgb, var(--color-accent-1) 18%, transparent)"
                        : "var(--color-control-fill)",
                      color: active() ? "var(--color-fg-1)" : "var(--color-fg-3)",
                    }}
                  >
                    {t.count}
                  </span>
                </Show>
                <Show when={active()}>
                  <span
                    class="absolute bottom-0 left-2.5 right-2.5 h-[2px] rounded"
                    style={{
                      background:
                        "linear-gradient(90deg, var(--color-accent-1), var(--color-accent-2))",
                    }}
                  />
                </Show>
              </button>
            );
          }}
        </For>
      </div>
      {/* Hidden full-label clone: the sole width-measurement source, so the
          natural width stays known even while the visible strip renders icons. */}
      <div
        ref={measureStripRef}
        aria-hidden="true"
        class="pointer-events-none flex items-center gap-0 px-2"
        style={{
          position: "absolute",
          top: "0",
          left: "0",
          visibility: "hidden",
          "white-space": "nowrap",
        }}
      >
        <For each={tabDefs()}>
          {(t) => (
            <span
              class="flex flex-shrink-0 items-center gap-1.5 px-2.5 text-base font-medium"
              style={{ height: touchAffordances() ? "44px" : "var(--ui-row)" }}
            >
              {t.label}
              <Show when={t.count != null}>
                <span class="mono rounded-full px-1.5 py-0.5 text-xs">{t.count}</span>
              </Show>
            </span>
          )}
        </For>
      </div>

      {/* "Files" section header — uppercase label + new-file / new-folder actions. */}
      <Show when={props.tab === "files" && props.inSheet}>
        <div class="order-last flex flex-shrink-0 gap-2 border-t border-glass-stroke p-2">
          <SheetButton icon={FilePlus} label={t("New file")} onClick={() => openNewFilePrompt("")} />
          <SheetButton icon={FolderPlus} label={t("Folder")} onClick={() => openNewFolderPrompt("")} />
          <SheetButton icon={Import} label={t("Import")} onClick={() => inBackground(addFiles(""))} />
        </div>
      </Show>
      <Show when={props.tab === "files" && !props.inSheet}>
        <div
          class="label-xs flex flex-shrink-0 items-center justify-between px-3 text-fg-3"
          classList={{
            "h-11": touchAffordances(),
            "h-9": !touchAffordances(),
          }}
        >
          <span>{t("File tree")}</span>
          <div class="flex items-center gap-0.5">
            <button
              type="button"
              title={t("New folder")}
              aria-label={t("New folder")}
              onClick={() => openNewFolderPrompt("")}
              class="flex items-center justify-center rounded hover:bg-[var(--color-control-fill)]"
              classList={{
                "h-11 w-11": touchAffordances(),
                "h-6 w-6": !touchAffordances(),
              }}
            >
              <FolderPlus class="ui-icon-menu" style={{ opacity: 0.8 }} />
            </button>
            <button
              type="button"
              title={t("New file")}
              aria-label={t("New file")}
              onClick={() => openNewFilePrompt("")}
              class="flex items-center justify-center rounded hover:bg-[var(--color-control-fill)]"
              classList={{
                "h-11 w-11": touchAffordances(),
                "h-6 w-6": !touchAffordances(),
              }}
            >
              <FilePlus class="ui-icon-menu" style={{ opacity: 0.8 }} />
            </button>
          </div>
        </div>
      </Show>

      {/* One shared tabpanel whose content swaps with the selected tab. */}
      <div
        id="sidebar-tabpanel"
        role="tabpanel"
        aria-labelledby={`sidebar-tab-${props.tab}`}
        class="min-h-0 flex-1 overflow-auto scroll"
      >
        <Show when={props.tab === "files" && project()}>
          <FileTree
            rootPath={project()!.rootPath}
            activeRelPath={activeFile()?.relPath ?? null}
            onOpen={(relPath) => inBackground(props.onSelectFile(relPath))}
            onMenu={(nodes, e) => fileMenu.openAt(e, { nodes })}
            onEmptyMenu={(e) => fileMenu.openAt(e, "empty")}
            onRename={(node) => {
              if (!isProtectedPath(node.relPath)) openRenamePrompt(node);
            }}
            onDelete={(nodes) => inBackground(deletePaths(changeable(nodes)))}
            collapseGeneration={collapseGen()}
            focusNext={focusNext()}
          />
        </Show>
        <Show when={props.tab === "search"}>
          <SearchPanel onSelectFile={props.onSelectFile} />
        </Show>
        <Show when={props.tab === "references"}>
          <ReferencesPanel />
        </Show>
        <Show when={props.tab === "scm"}>
          <CommitPanel />
        </Show>
        <Show when={props.tab === "review"}>
          <ReviewPanel />
        </Show>
        <Show when={props.tab === "todo"}>
          <TodoPanel />
        </Show>
      </div>

      {/* On a small screen the two together would leave no line for a match. */}
      <Show when={props.tab !== "search"}>
        <OutlinePanel
          collapsed={props.outlineCollapsed}
          onToggle={() => props.setOutlineCollapsed((v) => !v)}
        />
      </Show>

      <Show when={!props.inSheet}>
      <div class="flex-shrink-0 space-y-2.5 border-t border-glass-stroke p-3">
        <div class="flex items-center justify-between">
          <span class="label-xs text-fg-3">{t("Project")}</span>
          <button
            type="button"
            title={t("Project settings")}
            aria-label={t("Project settings")}
            onClick={() => openProjectSettings()}
            class="flex items-center justify-center rounded hover:bg-[var(--color-control-fill)]"
            classList={{
              "h-11 w-11": touchAffordances(),
              "h-6 w-6": !touchAffordances(),
            }}
          >
            <Settings2 class="ui-icon-menu" style={{ opacity: 0.8 }} />
          </button>
        </div>
        <WordCounts />
      </div>
      </Show>

      <Show when={fileMenu.menu()}>
        {(m) => {
          const payload = m().payload;
          const act = (run: () => void) => () => {
            fileMenu.close();
            run();
          };
          return (
            <ContextMenu x={m().x} y={m().y} onClose={fileMenu.close}>
              {payload === "empty" ? (
                <EmptyTreeMenu act={act} />
              ) : payload.nodes.length === 1 ? (
                <NodeMenu node={payload.nodes[0]} act={act} />
              ) : (
                <SeveralNodesMenu nodes={changeable(payload.nodes)} act={act} />
              )}
            </ContextMenu>
          );
        }}
      </Show>

      <NamePromptDialog request={prompt()} onClose={() => setPrompt(null)} />

      {/* Move to… destination picker — the project root plus every directory
          visible in the tree, minus the source's parent and its own subtree. */}
      <Dialog
        open={moveNodes().length > 0}
        onOpenChange={(o) => {
          if (!o) setMoveNodes([]);
        }}
        title={
          moveNodes().length === 1
            ? t('Move "{name}" to…', { name: moveNodes()[0].name })
            : tn(moveNodes().length, "Move {n} item to…", "Move {n} items to…")
        }
        widthClass="w-[420px]"
      >
        <div class="flex max-h-72 flex-col gap-0.5 overflow-auto scroll">
          <For each={moveTargets()}>
            {(dest) => (
              <button
                type="button"
                onClick={() => inBackground(doMove(dest))}
                class="lift flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-fg-2 hover:bg-[var(--color-control-fill)] hover:text-fg-1"
              >
                <Folder class="ui-icon-menu flex-shrink-0 text-fg-3" />
                <span class="truncate">{dest === "" ? t("Project root") : dest}</span>
              </button>
            )}
          </For>
          <Show when={!moveDirs.loading && moveTargets().length === 0}>
            <div class="px-2 py-1.5 text-sm text-fg-3">
              {t("No other folders in this project.")}
            </div>
          </Show>
        </div>
      </Dialog>
    </div>
  );
};

const SheetButton: Component<{
  icon: Component<{ size?: number; class?: string }>;
  label: string;
  onClick: () => void;
}> = (props) => (
  <button
    type="button"
    onClick={() => props.onClick()}
    class="flex h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl bg-[var(--color-control-fill)] text-base text-fg-1 active:bg-[var(--color-control-fill-hover)]"
  >
    <Dynamic component={props.icon} size={18} class="flex-shrink-0" />
    <span class="truncate">{props.label}</span>
  </button>
);

/**
 * Small prefilled-input dialog shared by new-file / new-folder / rename. The
 * caller's `onConfirm` throws to surface an inline error (e.g. name collision)
 * and resolves to close.
 */
const NamePromptDialog: Component<{
  request: PromptRequest | null;
  onClose: () => void;
}> = (props) => {
  const [value, setValue] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  let justOpened = false;
  let continueInEditor = false;

  createEffect(() => {
    const req = props.request;
    if (!req) return;
    continueInEditor = false;
    setValue(req.initial);
    setError(null);
    justOpened = true;
  });

  const submit = async () => {
    const req = props.request;
    if (!req || busy()) return;
    setBusy(true);
    try {
      continueInEditor = (await req.onConfirm(value())) === true;
      props.onClose();
      // A drawer that closed for the new file took this dialog with it.
      if (continueInEditor) getActiveEditorView()?.focus();
    } catch (e) {
      setError(describeIpcError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={props.request !== null}
      onOpenChange={(o) => {
        if (!o) props.onClose();
      }}
      onCloseAutoFocus={(e) => {
        if (!continueInEditor) return;
        e.preventDefault();
        getActiveEditorView()?.focus();
      }}
      title={props.request?.title ?? ""}
      widthClass="w-[420px]"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={props.onClose}>
            {t("Cancel")}
          </Button>
          <Button variant="primary" size="sm" loading={busy()} onClick={() => inBackground(submit())}>
            {props.request?.confirmLabel ?? t("OK")}
          </Button>
        </>
      }
    >
      <input
        type="text"
        value={value()}
        onFocus={(e) => {
          if (!justOpened) return;
          justOpened = false;
          // Select the file stem so a rename edits the name, not the extension.
          const v = e.currentTarget.value;
          const dot = v.lastIndexOf(".");
          e.currentTarget.setSelectionRange(0, dot > 0 ? dot : v.length);
        }}
        onInput={(e) => setValue(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.isComposing) {
            e.preventDefault();
            inBackground(submit());
          }
        }}
        placeholder={props.request?.placeholder}
        aria-label={props.request?.title}
        aria-invalid={error() !== null}
        aria-describedby={error() ? "name-prompt-error" : undefined}
        class="glass-inset w-full rounded-md px-2.5 py-2 text-sm text-fg-1 placeholder:text-fg-2 focus:outline-none focus:ring-1 focus:ring-[var(--color-accent-1)]"
      />
      <Show when={error()}>
        <div
          id="name-prompt-error"
          role="alert"
          class="mt-2 text-xs"
          style={{ color: "var(--color-err)" }}
        >
          {error()}
        </div>
      </Show>
    </Dialog>
  );
};
