import type { EditorCommand } from "~/adapters/types";
import { type Msg, msg } from "~/i18n";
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
import { isTabletLayout } from "~/stores/layout-mode";
import { panesAreChosen } from "~/stores/viewport-store";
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
  title: Msg,
  action: SidebarAction,
  more: Partial<EditorCommand> = {},
): EditorCommand => ({
  id: `files.${id}`,
  title,
  group: msg("File"),
  run: () => requestSidebar("files", action),
  ...more,
});

const layoutCommand = (
  layout: "split" | "editor" | "preview",
  title: Msg,
  subtitle: Msg,
  aliases: string[],
): EditorCommand => ({
  id: `view.${layout}`,
  title,
  subtitle,
  aliases: ["layout", "panes", ...aliases],
  group: msg("View##a group of commands"),
  // A narrower window has an arrangement of its own.
  when: () => panesAreChosen() && (editorLayout() !== layout || previewDetached()),
  run: () => showLayout(layout),
});

/** Shows a panel of the sidebar and goes there. */
const panelCommand = (
  tab: "files" | "references" | "scm" | "todo",
  title: Msg,
  aliases: string[],
  when?: () => boolean,
): EditorCommand => ({
  id: `view.${tab}`,
  title,
  aliases: ["sidebar", ...aliases],
  group: msg("View##a group of commands"),
  when,
  run: () => {
    requestSidebar(tab);
    focusPane("sidebar");
  },
});

const logCommand = (
  tab: string,
  title: Msg,
  aliases: string[],
  subtitle?: Msg,
): EditorCommand => ({
  id: `logs.${tab}`,
  title,
  subtitle,
  aliases: ["logs", "output", ...aliases],
  group: msg("Build"),
  run: () => revealLogs(tab),
});

const exportCommand = (
  kind: ExportKind,
  title: Msg,
  aliases: string[],
  when: () => boolean = () => true,
): EditorCommand => ({
  id: `export.${kind}`,
  title,
  aliases: ["save as", "download", ...aliases],
  group: msg("Export##a group of commands"),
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
    title: msg("Close tab"),
    aliases: ["close file"],
    shortcut: "Mod+W",
    group: msg("File"),
    scope: "editor",
    when: () => fileOpen() && tabsShown(),
    // Closes the window, see closeTabOrWindow.
    elseMenuBar: true,
    run: () => requestTabAction("close"),
  },
  {
    id: "editor.closeOtherTabs",
    title: msg("Close other tabs"),
    group: msg("File"),
    when: () => openFiles().length > 1 && tabsShown(),
    run: () => requestTabAction("closeOthers"),
  },
  {
    id: "editor.closeSavedTabs",
    title: msg("Close saved tabs"),
    aliases: ["close all tabs"],
    group: msg("File"),
    when: () => openFiles().some((f) => !f.dirty) && tabsShown(),
    run: () => requestTabAction("closeSaved"),
  },
  {
    id: "editor.nextTab",
    title: msg("Next tab"),
    shortcut: "Ctrl+Tab",
    group: msg("File"),
    scope: "editor",
    when: () => openFiles().length > 1 && tabsShown(),
    run: () => requestTabAction("next"),
  },
  {
    id: "editor.prevTab",
    title: msg("Previous tab"),
    shortcut: "Ctrl+Shift+Tab",
    group: msg("File"),
    scope: "editor",
    when: () => openFiles().length > 1 && tabsShown(),
    run: () => requestTabAction("prev"),
  },

  treeCommand("new", msg("New file"), "newFile", { aliases: ["create file", "add new chapter"] }),
  treeCommand("newFolder", msg("New folder"), "newFolder", { aliases: ["create directory"] }),
  treeCommand("add", msg("Add files to project"), "addFiles", {
    subtitle: msg("Copy figures or other files into the project"),
    aliases: ["import", "upload", "insert image"],
  }),
  treeCommand("rename", msg("Rename file"), "renameFile", { when: fileChangeable }),
  treeCommand("duplicate", msg("Duplicate file"), "duplicateFile", {
    aliases: ["copy file"],
    when: fileChangeable,
  }),
  treeCommand("move", msg("Move file to folder"), "moveFile", { when: fileChangeable }),
  treeCommand("delete", msg("Delete file"), "deleteFile", {
    // A tablet has no trash.
    subtitle: isTauriMobile()
      ? msg("Delete the open file for good")
      : msg("Move the open file to the trash"),
    aliases: ["remove file", "trash"],
    when: fileChangeable,
  }),
  treeCommand("collapse", msg("Collapse all folders"), "collapseAll", { aliases: ["file tree"] }),
  {
    id: "files.toggleHidden",
    title: msg("Toggle hidden files"),
    subtitle: msg("Dot files and what LaTeX leaves behind, in the file tree"),
    aliases: ["show auxiliary files", "aux"],
    group: msg("File"),
    run: () => {
      setShowHiddenFiles((shown) => !shown);
      requestSidebar("files");
    },
  },
  {
    id: "files.copyPath",
    title: msg("Copy relative path"),
    subtitle: msg("Of the open file, as an \\input or an include wants it"),
    aliases: ["filename"],
    group: msg("File"),
    when: fileOpen,
    run: () => copyRelPath(activeFile()!.relPath),
  },
  {
    id: "files.reveal",
    title: msg("Reveal file in file manager"),
    aliases: ["show in Explorer", "show in Finder", "open containing folder"],
    group: msg("File"),
    when: () => isDesktop() && fileChangeable(),
    run: () => revealInFileManager(activeFile()!.relPath),
  },

  {
    id: "view.nextPane",
    title: msg("Go to next pane"),
    subtitle: msg("Move the keyboard focus on: files, source, preview, logs"),
    aliases: ["switch focus", "cycle panes"],
    shortcut: "F6",
    group: msg("Navigation"),
    when: canCyclePanes,
    run: () => cyclePaneFocus(1),
  },
  {
    id: "view.previousPane",
    title: msg("Go to previous pane"),
    aliases: ["switch focus", "cycle panes"],
    shortcut: "Shift+F6",
    group: msg("Navigation"),
    when: canCyclePanes,
    run: () => cyclePaneFocus(-1),
  },
  layoutCommand("split", msg("Split view"), msg("Files, editor and preview"), ["side by side"]),
  layoutCommand("editor", msg("Editor only"), msg("Hide the preview"), ["hide PDF", "full width"]),
  layoutCommand("preview", msg("PDF only"), msg("Hide the editor"), ["hide editor", "read"]),
  {
    id: "view.detach",
    title: msg("Detach preview"),
    subtitle: msg("Show the PDF in a window of its own"),
    aliases: ["detached preview", "second screen", "new window", "pop out", "layout"],
    group: msg("View##a group of commands"),
    when: () => isDesktop() && !previewDetached(),
    run: () => detachPreview(),
  },
  {
    id: "view.reattach",
    title: msg("Reattach preview"),
    subtitle: msg("Bring the PDF back into this window"),
    aliases: ["dock", "layout"],
    group: msg("View##a group of commands"),
    when: previewDetached,
    run: () => {
      setPreviewDetached(false);
    },
  },
  {
    id: "view.pdf",
    title: msg("Show PDF"),
    aliases: ["preview"],
    group: msg("View##a group of commands"),
    when: () =>
      !previewDetached() &&
      (previewMode() !== "pdf" || !panesAreChosen() || editorLayout() === "editor"),
    run: () => revealPreview("pdf"),
  },
  {
    id: "view.ai",
    title: msg("Open AI chat"),
    aliases: ["assistant"],
    group: msg("AI"),
    when: aiAssistantEnabled,
    run: () => {
      revealPreview("ai");
      focusPane("preview");
    },
  },
  panelCommand("files", msg("Show files"), ["file tree", "explorer"]),
  panelCommand("references", msg("Show references"), ["citations", "bibliography", "Zotero"], showRefs),
  panelCommand(
    "scm",
    msg("Show source control"),
    ["git", "commit", "changes"],
    () => gitAvailable() && isGitRepo(),
  ),
  panelCommand("todo", msg("Show TODO list"), ["tasks"]),
  {
    id: "view.outline",
    title: msg("Toggle outline"),
    subtitle: msg("The headings of the document, below the files"),
    aliases: ["structure", "table of contents", "sections"],
    group: msg("View##a group of commands"),
    run: () => {
      // The search panel has none below it.
      const onScreen = document.querySelector("[data-outline]") !== null;
      setOutlineCollapsed(onScreen && !outlineCollapsed());
      if (!onScreen) requestSidebar("files");
    },
  },

  {
    id: "build.stop",
    title: msg("Stop compiling"),
    aliases: ["cancel build", "abort"],
    group: msg("Build"),
    when: () => compileState() === "compiling",
    run: () => cancelActiveCompile(),
  },
  {
    id: "build.clean",
    title: msg("Clean auxiliary files"),
    subtitle: msg("Delete what the next build makes again, except the PDF"),
    aliases: ["aux", "clear cache", "rebuild"],
    group: msg("Build"),
    when: () => project()?.format === "latex",
    run: () => cleanAuxiliaryFiles(),
  },
  logCommand("all", msg("Show build log"), ["console", "terminal"]),
  logCommand("errors", msg("Show errors"), ["problems", "compile errors"]),
  logCommand("warnings", msg("Show warnings"), ["problems", "undefined references"]),
  logCommand("grammar", msg("Show spelling problems"), ["grammar", "typos", "proofreading"]),
  {
    id: "logs.copy",
    title: msg("Copy build log"),
    aliases: ["output"],
    group: msg("Build"),
    when: hasLog,
    run: () => copyLog(),
  },
  {
    id: "logs.save",
    title: msg("Save build log"),
    aliases: ["output"],
    group: msg("Build"),
    when: hasLog,
    run: () => saveLog(),
  },
  {
    id: "logs.inPreview",
    title: msg("Show logs in the preview panel"),
    aliases: ["layout", "console position"],
    group: msg("View##a group of commands"),
    when: () => !isTabletLayout() && consolePosition() !== "pdf-tab",
    run: () => {
      setConsolePosition("pdf-tab");
    },
  },
  {
    id: "logs.inDrawer",
    title: msg("Show logs below the editor"),
    aliases: ["layout", "bottom drawer", "console position"],
    group: msg("View##a group of commands"),
    when: () => !isTabletLayout() && consolePosition() !== "drawer",
    run: () => {
      setConsolePosition("drawer");
    },
  },

  {
    id: "project.settings",
    title: msg("Project settings"),
    subtitle: msg("Main file, engine, recipe, languages and compile options"),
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
    group: msg("Project"),
    // The keyboard settings list these commands, and have no use for the dialog.
    run: async () => {
      (await import("~/components/editor/ProjectSettingsDialog")).openProjectSettings();
    },
  },
  exportCommand("pdf", msg("Export PDF"), ["print"], () => goodPdf() !== null),
  exportCommand(
    "share",
    msg("Share PDF"),
    ["send", "mail", "another app"],
    () => isTauriAndroid() && goodPdf() !== null,
  ),
  exportCommand("zip", msg("Export source bundle (.zip)"), ["archive", "arXiv", "journal submission"]),
  exportCommand(
    "annotated",
    msg("Export PDF + annotations"),
    ["comments", "review"],
    () => !isTauriMobile() && goodPdf() !== null && openThreads().length > 0,
  ),
  exportCommand("docx", msg("Export to Word (.docx)"), ["pandoc", "Office"], () => !isTauriMobile()),
  exportCommand("html", msg("Export to HTML"), ["pandoc", "web page"], () => !isTauriMobile()),
];
