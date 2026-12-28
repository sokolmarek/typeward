import type { EditorCommand } from "~/adapters/types";
import { showRefs } from "~/integrations/references/availability";
import { aiAssistantEnabled } from "~/integrations/ai/actions";
import { gitAvailable, isDesktop } from "~/ipc";
import { copyLog, hasLog, saveLog } from "~/lib/build-log";
import { type ExportKind, exportProject, openThreads } from "~/lib/export-project";
import { isTauriAndroid, isTauriMobile } from "~/lib/platform";
import { detachPreview } from "~/lib/preview-window/bridge";
import { isProtectedPath } from "~/lib/project-paths";
import { activeFile, compileState, lastResult, openFiles, project } from "~/stores/editor-store";
import { isGitRepo } from "~/stores/git-store";
import {
  consolePosition,
  editorLayout,
  outlineCollapsed,
  previewDetached,
  previewMode,
  requestSidebar,
  requestTabAction,
  revealLogs,
  revealPreview,
  type SidebarAction,
  setConsolePosition,
  setOutlineCollapsed,
  setPreviewDetached,
  setShowHiddenFiles,
  showLayout,
} from "~/stores/ui-store";
import { paneTier } from "~/stores/viewport-store";
import { cancelActiveCompile, cleanAuxiliaryFiles } from "./actions";
import { copyRelPath, revealInFileManager } from "./file-actions";
import { canCyclePanes, cyclePaneFocus, focusPane } from "./pane-focus";

const fileOpen = (): boolean => activeFile() !== null;
/** The open file may be renamed, moved and deleted. */
const fileChangeable = (): boolean => {
  const file = activeFile();
  return file !== null && !isProtectedPath(file.relPath);
};

/** The strip with the tabs answers their commands, and goes with the source pane. */
const tabsShown = (): boolean => document.querySelector('[data-pane="editor"]') !== null;

/** The PDF to export. A build that failed may have left half a file in its place. */
const goodPdf = (): string | null =>
  compileState() === "error" ? null : (lastResult()?.outputPath ?? null);

/** What the tree in the sidebar does. It asks there for a name or a place. */
const treeCommand = (
  id: string,
  title: string,
  action: SidebarAction,
  more: Partial<EditorCommand> = {},
): EditorCommand => ({
  id: `files.${id}`,
  title,
  group: "File",
  run: () => requestSidebar("files", action),
  ...more,
});

const layoutCommand = (
  layout: "split" | "editor" | "preview",
  title: string,
  subtitle: string,
  aliases: string[],
): EditorCommand => ({
  id: `view.${layout}`,
  title,
  subtitle,
  aliases: ["layout", "panes", ...aliases],
  group: "View",
  // A narrower window has an arrangement of its own.
  when: () => paneTier() === "three" && (editorLayout() !== layout || previewDetached()),
  run: () => showLayout(layout),
});

/** Shows a panel of the sidebar and goes there. */
const panelCommand = (
  tab: "files" | "references" | "scm" | "todo",
  title: string,
  aliases: string[],
  when?: () => boolean,
): EditorCommand => ({
  id: `view.${tab}`,
  title,
  aliases: ["sidebar", ...aliases],
  group: "View",
  when,
  run: () => {
    requestSidebar(tab);
    focusPane("sidebar");
  },
});

const logCommand = (
  tab: string,
  title: string,
  aliases: string[],
  subtitle?: string,
): EditorCommand => ({
  id: `logs.${tab}`,
  title,
  subtitle,
  aliases: ["logs", "output", ...aliases],
  group: "Build",
  run: () => revealLogs(tab),
});

const exportCommand = (
  kind: ExportKind,
  title: string,
  aliases: string[],
  when: () => boolean = () => true,
): EditorCommand => ({
  id: `export.${kind}`,
  title,
  aliases: ["save as", "download", ...aliases],
  group: "Export",
  when,
  run: async () => {
    await exportProject(kind, goodPdf());
  },
});

/**
 * Commands on the parts of the editor screen, for everything there that is also
 * done with the mouse. They exist while that screen shows a project, so that
 * Mod+W cannot fire in the library or in the settings.
 */
export const WORKSPACE_COMMANDS: EditorCommand[] = [
  // The runs raise one-shot intents consumed by the shell's tab strip, which
  // owns the dirty-close confirm and the tab order. Ctrl is literal on purpose
  // (tab cycling is Ctrl+Tab on macOS too, never ⌘Tab, the OS app switcher).
  {
    id: "editor.closeTab",
    title: "Close tab",
    aliases: ["close file"],
    shortcut: "Mod+W",
    group: "File",
    scope: "editor",
    when: () => fileOpen() && tabsShown(),
    run: () => requestTabAction("close"),
  },
  {
    id: "editor.closeOtherTabs",
    title: "Close other tabs",
    group: "File",
    when: () => openFiles().length > 1 && tabsShown(),
    run: () => requestTabAction("closeOthers"),
  },
  {
    id: "editor.closeSavedTabs",
    title: "Close saved tabs",
    aliases: ["close all tabs"],
    group: "File",
    when: () => openFiles().some((f) => !f.dirty) && tabsShown(),
    run: () => requestTabAction("closeSaved"),
  },
  {
    id: "editor.nextTab",
    title: "Next tab",
    shortcut: "Ctrl+Tab",
    group: "File",
    scope: "editor",
    when: () => openFiles().length > 1 && tabsShown(),
    run: () => requestTabAction("next"),
  },
  {
    id: "editor.prevTab",
    title: "Previous tab",
    shortcut: "Ctrl+Shift+Tab",
    group: "File",
    scope: "editor",
    when: () => openFiles().length > 1 && tabsShown(),
    run: () => requestTabAction("prev"),
  },

  treeCommand("new", "New file", "newFile", { aliases: ["create file", "add new chapter"] }),
  treeCommand("newFolder", "New folder", "newFolder", { aliases: ["create directory"] }),
  treeCommand("add", "Add files to project", "addFiles", {
    subtitle: "Copy figures or other files into the project",
    aliases: ["import", "upload", "insert image"],
  }),
  treeCommand("rename", "Rename file", "renameFile", { when: fileChangeable }),
  treeCommand("duplicate", "Duplicate file", "duplicateFile", {
    aliases: ["copy file"],
    when: fileChangeable,
  }),
  treeCommand("move", "Move file to folder", "moveFile", { when: fileChangeable }),
  treeCommand("delete", "Delete file", "deleteFile", {
    // A tablet has no trash.
    subtitle: isTauriMobile() ? "Delete the open file for good" : "Move the open file to the trash",
    aliases: ["remove file", "trash"],
    when: fileChangeable,
  }),
  treeCommand("collapse", "Collapse all folders", "collapseAll", { aliases: ["file tree"] }),
  {
    id: "files.toggleHidden",
    title: "Toggle hidden files",
    subtitle: "Dot files and what LaTeX leaves behind, in the file tree",
    aliases: ["show auxiliary files", "aux"],
    group: "File",
    run: () => {
      setShowHiddenFiles((shown) => !shown);
      requestSidebar("files");
    },
  },
  {
    id: "files.copyPath",
    title: "Copy relative path",
    subtitle: "Of the open file, as an \\input or an include wants it",
    aliases: ["filename"],
    group: "File",
    when: fileOpen,
    run: () => copyRelPath(activeFile()!.relPath),
  },
  {
    id: "files.reveal",
    title: "Reveal file in file manager",
    aliases: ["show in Explorer", "show in Finder", "open containing folder"],
    group: "File",
    when: () => isDesktop() && fileChangeable(),
    run: () => revealInFileManager(activeFile()!.relPath),
  },

  {
    id: "view.nextPane",
    title: "Go to next pane",
    subtitle: "Move the keyboard focus on: files, source, preview, logs",
    aliases: ["switch focus", "cycle panes"],
    shortcut: "F6",
    group: "Navigation",
    when: canCyclePanes,
    run: () => cyclePaneFocus(1),
  },
  {
    id: "view.previousPane",
    title: "Go to previous pane",
    aliases: ["switch focus", "cycle panes"],
    shortcut: "Shift+F6",
    group: "Navigation",
    when: canCyclePanes,
    run: () => cyclePaneFocus(-1),
  },
  layoutCommand("split", "Split view", "Files, editor and preview", ["side by side"]),
  layoutCommand("editor", "Editor only", "Hide the preview", ["hide PDF", "full width"]),
  layoutCommand("preview", "PDF only", "Hide the editor", ["hide editor", "read"]),
  {
    id: "view.detach",
    title: "Detach preview",
    subtitle: "Show the PDF in a window of its own",
    aliases: ["detached preview", "second screen", "new window", "pop out", "layout"],
    group: "View",
    when: () => isDesktop() && !previewDetached(),
    run: () => detachPreview(),
  },
  {
    id: "view.reattach",
    title: "Reattach preview",
    subtitle: "Bring the PDF back into this window",
    aliases: ["dock", "layout"],
    group: "View",
    when: previewDetached,
    run: () => {
      setPreviewDetached(false);
    },
  },
  {
    id: "view.pdf",
    title: "Show PDF",
    aliases: ["preview"],
    group: "View",
    when: () =>
      !previewDetached() &&
      (previewMode() !== "pdf" || paneTier() !== "three" || editorLayout() === "editor"),
    run: () => revealPreview("pdf"),
  },
  {
    id: "view.ai",
    title: "Open AI chat",
    aliases: ["assistant"],
    group: "AI",
    when: aiAssistantEnabled,
    run: () => {
      revealPreview("ai");
      focusPane("preview");
    },
  },
  panelCommand("files", "Show files", ["file tree", "explorer"]),
  panelCommand("references", "Show references", ["citations", "bibliography", "Zotero"], showRefs),
  panelCommand(
    "scm",
    "Show source control",
    ["git", "commit", "changes"],
    () => gitAvailable() && isGitRepo(),
  ),
  panelCommand("todo", "Show TODO list", ["tasks"]),
  {
    id: "view.outline",
    title: "Toggle outline",
    subtitle: "The headings of the document, below the files",
    aliases: ["structure", "table of contents", "sections"],
    group: "View",
    run: () => {
      // The search panel has none below it.
      const onScreen = document.querySelector("[data-outline]") !== null;
      setOutlineCollapsed(onScreen && !outlineCollapsed());
      if (!onScreen) requestSidebar("files");
    },
  },

  {
    id: "build.stop",
    title: "Stop compiling",
    aliases: ["cancel build", "abort"],
    group: "Build",
    when: () => compileState() === "compiling",
    run: () => cancelActiveCompile(),
  },
  {
    id: "build.clean",
    title: "Clean auxiliary files",
    subtitle: "Delete what the next build makes again, except the PDF",
    aliases: ["aux", "clear cache", "rebuild"],
    group: "Build",
    when: () => project()?.format === "latex",
    run: () => cleanAuxiliaryFiles(),
  },
  logCommand("all", "Show build log", ["console", "terminal"]),
  logCommand("errors", "Show errors", ["problems", "compile errors"]),
  logCommand("warnings", "Show warnings", ["problems", "undefined references"]),
  logCommand("grammar", "Show spelling problems", ["grammar", "typos", "proofreading"]),
  {
    id: "logs.copy",
    title: "Copy build log",
    aliases: ["output"],
    group: "Build",
    when: hasLog,
    run: () => copyLog(),
  },
  {
    id: "logs.save",
    title: "Save build log",
    aliases: ["output"],
    group: "Build",
    when: hasLog,
    run: () => saveLog(),
  },
  {
    id: "logs.inPreview",
    title: "Show logs in the preview panel",
    aliases: ["layout", "console position"],
    group: "View",
    when: () => consolePosition() !== "pdf-tab",
    run: () => {
      setConsolePosition("pdf-tab");
    },
  },
  {
    id: "logs.inDrawer",
    title: "Show logs below the editor",
    aliases: ["layout", "bottom drawer", "console position"],
    group: "View",
    when: () => consolePosition() !== "drawer",
    run: () => {
      setConsolePosition("drawer");
    },
  },

  {
    id: "project.settings",
    title: "Project settings",
    subtitle: "Main file, engine, recipe, languages and compile options",
    aliases: [
      "pdfLaTeX",
      "XeLaTeX",
      "LuaLaTeX",
      "Tectonic",
      "BibTeX",
      "Biber",
      "shell-escape",
      "SyncTeX",
      "auto-compile on save",
      "stop on first error",
      "root file",
      "spell check language",
    ],
    group: "Project",
    // The keyboard settings list these commands, and have no use for the dialog.
    run: async () => {
      (await import("~/components/editor/ProjectSettingsDialog")).openProjectSettings();
    },
  },
  exportCommand("pdf", "Export PDF", ["print"], () => goodPdf() !== null),
  exportCommand(
    "share",
    "Share PDF",
    ["send", "mail", "another app"],
    () => isTauriAndroid() && goodPdf() !== null,
  ),
  exportCommand("zip", "Export source bundle (.zip)", ["archive", "arXiv", "journal submission"]),
  exportCommand(
    "annotated",
    "Export PDF + annotations",
    ["comments", "review"],
    () => !isTauriMobile() && goodPdf() !== null && openThreads().length > 0,
  ),
  exportCommand("docx", "Export to Word (.docx)", ["pandoc", "Office"], () => !isTauriMobile()),
  exportCommand("html", "Export to HTML", ["pandoc", "web page"], () => !isTauriMobile()),
];
