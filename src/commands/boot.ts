import type { EditorAdapter, EditorCommand } from "~/adapters/types";
import {
  closePalette,
  openNewProjectDialog,
  openSettings,
  saveAndCompileActiveProject,
  toggleCommandPalette,
} from "./actions";
import { EDITOR_COMMANDS } from "./editor-commands";
import {
  activeFormattingLanguage,
  applyFormat,
  supportsFormat,
  type FormatKind,
} from "./format-actions";
import { initializeRepository } from "./git-actions";
import { registerCommand, unregisterCommand } from "./registry";
import { type Msg, msg, t, tn } from "~/i18n";
import { gitAvailable } from "~/ipc";
import { editorOnScreen } from "~/lib/editor-screen";
import { APP_LINKS, openAppLink } from "~/lib/external-link";
import { inBackground } from "~/lib/in-background";
import { stepInterfaceSize } from "~/lib/interface-size";
import { hasProblems, stepToProblem } from "~/lib/problem-nav";
import { notifyError, notifySuccess } from "~/lib/toast";
import { syncProjectNow } from "~/integrations/cloud/commands";
import { allSyncStatuses, setSyncDialog } from "~/integrations/cloud/core";
import { runningEngine } from "~/integrations/cloud/init";
import { refreshLibraryBib, refreshProblem } from "~/integrations/references/aggregator";
import { activeFile, project } from "~/stores/editor-store";
import {
  navigateTo,
  paletteOpen_,
  setRequestDoiLookup,
  setRequestHistoryPanel,
  setRequestSaveTemplate,
} from "./palette-store";
import { getActiveEditorView } from "~/stores/editor-view-store";
import { openProjectSearch } from "~/stores/search-store";
import {
  requestReviewCompose,
  requestReviewPanelIntent,
} from "~/stores/review-store";
import {
  editorSettings,
  setEditorSettings,
  setUiScale,
  uiScale,
} from "~/stores/settings-store";
import { isTabletLayout, layoutIsOffered, setLayoutChoice } from "~/stores/layout-mode";
import { openNotifications } from "~/stores/notifications-store";
import { setFocusMode, toggleFocusMode } from "~/stores/ui-store";
import { isVisualEligibleFile } from "~/adapters/languages";

// Editor focus is already the `scope: "editor"` gate in the keyboard router;
// this adds the per-dialect capability check on top (markdown has no
// underline, and a .bib file takes no prose formatting at all).
const formatAvailable = (kind: FormatKind): boolean => {
  const lang = activeFormattingLanguage();
  return lang !== null && supportsFormat(lang, kind);
};

/**
 * Commands available regardless of which screen is mounted. The keyboard
 * router and the palette both read from the same registry — register once
 * at app boot.
 */
const CORE_COMMANDS: EditorCommand[] = [
  {
    id: "core.togglePalette",
    title: msg("Toggle command palette"),
    shortcut: "Mod+K",
    group: msg("Navigation"),
    scope: "global",
    run: () => {
      toggleCommandPalette();
    },
  },
  {
    id: "core.closePalette",
    title: msg("Close command palette"),
    shortcut: "Escape",
    group: msg("Navigation"),
    scope: "global",
    // Only consume Escape when the palette is open; otherwise let the key
    // pass through so it can dismiss menus / clear selection / etc.
    when: () => paletteOpen_(),
    run: () => {
      closePalette();
    },
  },
  {
    id: "core.newProject",
    title: msg("New project"),
    subtitle: msg("Start from a template or an empty document"),
    aliases: ["create", "template", "import"],
    shortcut: "Mod+N",
    group: msg("Project"),
    scope: "global",
    run: () => {
      openNewProjectDialog();
    },
  },
  {
    id: "core.openLibrary",
    title: msg("Go to projects library"),
    subtitle: msg("All of your projects"),
    aliases: ["home", "close project", "open project", "switch project"],
    group: msg("Navigation"),
    scope: "global",
    // It is also what the app starts on, at the root.
    when: () => !["/", "/projects"].includes(window.location.pathname),
    run: () => navigateTo("/projects"),
  },
  {
    id: "core.showNotifications",
    title: msg("Show notifications"),
    aliases: ["messages", "bell"],
    group: msg("Navigation"),
    scope: "global",
    run: () => openNotifications(),
  },
  {
    id: "core.saveTemplate",
    title: msg("Save project as template"),
    subtitle: msg("Start other projects from a copy of this one"),
    group: msg("Project"),
    scope: "global",
    when: () => project() !== null,
    run: () => {
      setRequestSaveTemplate(true);
    },
  },
  {
    id: "core.openSettings",
    title: msg("Open settings"),
    aliases: ["preferences", "options", "theme", "font size"],
    shortcut: "Mod+,",
    group: msg("Navigation"),
    scope: "global",
    run: () => {
      openSettings();
    },
  },
  {
    id: "core.openDocumentation",
    title: msg("Open documentation"),
    subtitle: msg("Help and guides on typeward.com, in the browser"),
    aliases: ["help", "manual", "docs", "tutorial"],
    group: msg("Navigation"),
    scope: "global",
    run: () => openAppLink(APP_LINKS.documentation),
  },
  {
    id: "core.save",
    title: msg("Save and compile"),
    subtitle: msg("Write all changed files to disk, then typeset the project"),
    aliases: ["save", "write", "build"],
    shortcut: "Mod+S",
    group: msg("File"),
    scope: "editor",
    when: () => activeFile() !== null,
    run: async () => {
      await saveAndCompileActiveProject();
    },
  },
  {
    id: "core.nextProblem",
    title: msg("Go to next problem"),
    subtitle: msg("Step through the errors of the last build, or its warnings"),
    aliases: ["error", "warning"],
    shortcut: "F8",
    group: msg("Navigation"),
    scope: "editor",
    when: hasProblems,
    run: () => {
      stepToProblem(1);
    },
  },
  {
    id: "core.previousProblem",
    title: msg("Go to previous problem"),
    aliases: ["error", "warning"],
    shortcut: "Shift+F8",
    group: msg("Navigation"),
    scope: "editor",
    when: hasProblems,
    run: () => {
      stepToProblem(-1);
    },
  },
  {
    id: "core.searchProject",
    title: msg("Search in project"),
    subtitle: msg("Find and replace text in all files"),
    aliases: ["grep", "find in files"],
    shortcut: "Mod+Shift+F",
    group: msg("Navigation"),
    scope: "global",
    // The project stays open behind Settings and the library, where there is
    // no sidebar to show the search in.
    when: () =>
      project() !== null && editorOnScreen(),
    run: () => {
      const { state } = getActiveEditorView() ?? {};
      const picked = state?.sliceDoc(state.selection.main.from, state.selection.main.to) ?? "";
      openProjectSearch(picked.length <= 200 && !picked.includes("\n") ? picked : undefined);
    },
  },
  {
    id: "core.fileHistory",
    title: msg("Project history"),
    subtitle: msg("Browse and restore earlier versions across the project"),
    aliases: ["versions", "restore", "undo changes", "backup"],
    group: msg("File"),
    scope: "global",
    when: () => activeFile() !== null && editorOnScreen(),
    run: () => {
      // The list hangs from the top bar.
      setFocusMode(false);
      setRequestHistoryPanel(true);
    },
  },
  {
    id: "git.initialize",
    title: msg("Initialize repository"),
    subtitle: msg("Put this project under git"),
    aliases: ["version control", "source control"],
    group: msg("Project"),
    scope: "global",
    when: () => gitAvailable() && project() !== null,
    run: () => {
      inBackground(initializeRepository());
    },
  },
  {
    id: "cloud.syncNow",
    title: msg("Sync now"),
    subtitle: msg("Get changes from the cloud server and send yours"),
    aliases: ["WebDAV", "Nextcloud", "upload"],
    group: msg("Project"),
    scope: "global",
    when: () => runningEngine() !== null,
    run: async () => {
      await syncProjectNow();
      const status = [...allSyncStatuses().values()][0];
      if (!status) return;
      if (status.conflicts.length > 0) setSyncDialog("conflicts");
      else if (status.heldDeletions.length > 0) setSyncDialog("missing-files");
      else if (status.phase === "idle") notifySuccess(t("Synced"), t("This project is up to date."));
      else notifyError(t("Couldn't sync everything"), status.message);
    },
  },
  {
    id: "references.addFromDoi",
    title: msg("Add citation from DOI or arXiv"),
    subtitle: msg("Look up a paper and add it to the bibliography of this project"),
    aliases: ["reference", "BibTeX", "paper"],
    group: msg("References"),
    scope: "global",
    when: () => project() !== null,
    run: () => setRequestDoiLookup(true),
  },
  {
    id: "references.refreshLibrary",
    title: msg("Refresh reference library"),
    subtitle: msg("Read the reference managers again, for what you added there"),
    aliases: ["Zotero", "bibliography", "citations"],
    group: msg("References"),
    scope: "global",
    when: () => project() !== null,
    run: async () => {
      const proj = project();
      if (!proj) return;
      const result = await refreshLibraryBib(proj);
      const problem = refreshProblem(result);
      if (problem) {
        notifyError(problem.title, problem.detail);
      } else {
        notifySuccess(
          t("Reference library refreshed"),
          tn(result.totalKeys, "{n} citation", "{n} citations"),
        );
      }
    },
  },
  {
    id: "review.addComment",
    title: msg("Add review comment"),
    subtitle: msg("Start a review thread on the current selection"),
    aliases: ["note", "annotate"],
    shortcut: "Mod+Shift+M",
    group: msg("Review"),
    scope: "editor",
    when: () => {
      const view = getActiveEditorView();
      if (!view) return false;
      const sel = view.state.selection.main;
      return sel.from !== sel.to && activeFile() !== null;
    },
    run: () => {
      const view = getActiveEditorView();
      const f = activeFile();
      if (!view || !f) return;
      const sel = view.state.selection.main;
      if (sel.from === sel.to) return;
      // Raise a compose intent instead of creating the thread outright: the
      // popover collects the note first (matching the PDF selection flow),
      // and only its submit adds the thread to the store.
      requestReviewCompose({
        kind: "comment",
        from: sel.from,
        to: sel.to,
        anchorText: view.state.doc.sliceString(sel.from, sel.to),
      });
    },
  },
  {
    id: "review.addTodo",
    title: msg("Add TODO"),
    subtitle: msg("Flag the current selection as a TODO"),
    shortcut: "Mod+Shift+T",
    group: msg("Review"),
    scope: "editor",
    when: () => {
      const view = getActiveEditorView();
      if (!view) return false;
      const sel = view.state.selection.main;
      return sel.from !== sel.to && activeFile() !== null;
    },
    run: () => {
      const view = getActiveEditorView();
      const f = activeFile();
      if (!view || !f) return;
      const sel = view.state.selection.main;
      if (sel.from === sel.to) return;
      requestReviewCompose({
        kind: "todo",
        from: sel.from,
        to: sel.to,
        anchorText: view.state.doc.sliceString(sel.from, sel.to),
      });
    },
  },
  {
    id: "review.togglePanel",
    title: msg("Open review panel"),
    subtitle: msg("Show the comments on this project"),
    aliases: ["sidebar", "comments", "threads"],
    group: msg("Review"),
    scope: "global",
    when: () => project() !== null && editorOnScreen(),
    run: () => {
      requestReviewPanelIntent();
    },
  },
  {
    id: "core.toggleFocusMode",
    title: msg("Toggle focus mode"),
    subtitle: msg("Only the source and the page"),
    aliases: ["distraction free", "zen mode", "full screen", "hide sidebar", "hide toolbar"],
    shortcut: "Mod+Shift+D",
    group: msg("View##a group of commands"),
    scope: "global",
    // The tablet layout has only its one bar, which is needed.
    when: () => project() !== null && editorOnScreen() && !isTabletLayout(),
    run: () => {
      toggleFocusMode();
    },
  },
  {
    id: "core.tabletLayout",
    title: msg("Use the tablet layout"),
    subtitle: msg("One bar at the bottom"),
    aliases: ["touch", "interface", "mode"],
    group: msg("View##a group of commands"),
    scope: "global",
    when: () => layoutIsOffered() && !isTabletLayout(),
    run: () => setLayoutChoice("tablet"),
  },
  {
    id: "core.desktopLayout",
    title: msg("Use the desktop layout"),
    subtitle: msg("Sidebar, tabs and bars at the top"),
    aliases: ["computer", "interface", "mode"],
    group: msg("View##a group of commands"),
    scope: "global",
    when: () => layoutIsOffered() && isTabletLayout(),
    run: () => setLayoutChoice("desktop"),
  },
  {
    id: "core.toggleVisualMode",
    title: msg("Toggle visual editing"),
    subtitle: msg("Edit LaTeX as a formatted document"),
    aliases: ["WYSIWYG", "rich text", "source mode"],
    shortcut: "Mod+Shift+V",
    group: msg("View##a group of commands"),
    scope: "global",
    // Visual mode is LaTeX-only (.tex); the toggle writes the persisted
    // editor.visualModeLatex setting — the FormatToolbar control is the
    // same setting, so focus mode hiding the toolbar doesn't strand it.
    when: () => {
      const f = activeFile();
      return f !== null && isVisualEligibleFile(f.relPath) && editorOnScreen();
    },
    run: () => {
      setEditorSettings({
        ...editorSettings(),
        visualModeLatex: !editorSettings().visualModeLatex,
      });
    },
  },
  // Whole-window zoom, in-app: wry's zoomHotkeysEnabled is WebView2-only
  // (wkwebview/WebKitGTK never read it), so Mod+=/Mod+- were dead outside
  // Windows. Stepping the persisted interface scale gives every platform the
  // same behavior — and one that survives restart. Bounds mirror the
  // Settings → Appearance slider.
  {
    id: "core.zoomIn",
    title: msg("Zoom in"),
    subtitle: msg("Make the text and buttons of the app larger"),
    aliases: ["bigger", "interface scale"],
    shortcut: "Mod+=",
    group: msg("View##a group of commands"),
    scope: "global",
    run: () => {
      setUiScale(stepInterfaceSize(uiScale(), 1));
    },
  },
  {
    id: "core.zoomOut",
    title: msg("Zoom out"),
    subtitle: msg("Make the text and buttons of the app smaller"),
    aliases: ["interface scale"],
    shortcut: "Mod+-",
    group: msg("View##a group of commands"),
    scope: "global",
    run: () => {
      setUiScale(stepInterfaceSize(uiScale(), -1));
    },
  },
  {
    id: "core.zoomReset",
    title: msg("Reset zoom"),
    subtitle: msg("Show the app at its normal size again"),
    aliases: ["interface scale", "100%"],
    shortcut: "Mod+0",
    group: msg("View##a group of commands"),
    scope: "global",
    run: () => {
      setUiScale(100);
    },
  },
  {
    id: "format.bold",
    title: msg("Bold"),
    subtitle: msg("Make the selection bold, or what you type next"),
    shortcut: "Mod+B",
    group: msg("Format##a group of commands"),
    scope: "editor",
    when: () => formatAvailable("bold"),
    run: () => {
      applyFormat("bold");
    },
  },
  {
    id: "format.italic",
    title: msg("Italic"),
    subtitle: msg("Make the selection italic, or what you type next"),
    aliases: ["emphasis", "cursive"],
    shortcut: "Mod+I",
    group: msg("Format##a group of commands"),
    scope: "editor",
    when: () => formatAvailable("italic"),
    run: () => {
      applyFormat("italic");
    },
  },
  {
    id: "format.underline",
    title: msg("Underline"),
    subtitle: msg("Underline the selection, or what you type next"),
    shortcut: "Mod+U",
    group: msg("Format##a group of commands"),
    scope: "editor",
    when: () => formatAvailable("underline"),
    run: () => {
      applyFormat("underline");
    },
  },
];

// Palette-only parity with the rest of the FormatToolbar. Deliberately no
// shortcuts: Mod+M (inline math) collides with macOS window-minimize, and
// none of the others has an established binding worth spending a chord on.
const PALETTE_FORMAT_COMMANDS: ReadonlyArray<{
  kind: FormatKind;
  title: Msg;
  subtitle: Msg;
  aliases: string[];
}> = [
  {
    kind: "code",
    title: msg("Inline code"),
    subtitle: msg("Wrap the selection in inline code"),
    aliases: ["monospace", "typewriter", "verbatim"],
  },
  {
    kind: "heading",
    title: msg("Heading"),
    subtitle: msg("Turn the selection into a heading"),
    aliases: ["section", "chapter", "title"],
  },
  {
    kind: "list",
    title: msg("Bulleted list"),
    subtitle: msg("Convert selected lines to a bulleted list"),
    aliases: ["itemize", "bullets"],
  },
  {
    kind: "orderedList",
    title: msg("Numbered list"),
    subtitle: msg("Convert selected lines to a numbered list"),
    aliases: ["enumerate"],
  },
  {
    kind: "quote",
    title: msg("Block quote"),
    subtitle: msg("Wrap the selection in a block quote"),
    aliases: ["quotation"],
  },
  {
    kind: "inlineMath",
    title: msg("Insert inline math"),
    subtitle: msg("Insert inline math at the cursor"),
    aliases: ["formula"],
  },
  {
    kind: "equation",
    title: msg("Insert equation"),
    subtitle: msg("Insert a display equation"),
    aliases: ["formula", "display math"],
  },
  {
    kind: "figure",
    title: msg("Insert figure"),
    subtitle: msg("Insert a figure block"),
    aliases: ["image", "picture", "includegraphics"],
  },
  {
    kind: "table",
    title: msg("Insert table"),
    subtitle: msg("Insert a table skeleton"),
    aliases: ["tabular", "grid"],
  },
  { kind: "link", title: msg("Insert link"), subtitle: msg("Insert a link"), aliases: ["URL", "href"] },
  {
    kind: "citation",
    title: msg("Insert citation"),
    subtitle: msg("Insert a citation at the cursor"),
    aliases: ["reference", "cite"],
  },
];

for (const f of PALETTE_FORMAT_COMMANDS) {
  CORE_COMMANDS.push({
    id: `format.${f.kind}`,
    title: f.title,
    subtitle: f.subtitle,
    aliases: f.aliases,
    group: msg("Format##a group of commands"),
    scope: "editor",
    when: () => formatAvailable(f.kind),
    run: () => {
      applyFormat(f.kind);
    },
  });
}

CORE_COMMANDS.push(...EDITOR_COMMANDS);

/**
 * Idempotent by id — registerCommand replaces, so calling this more than
 * once is safe and re-syncs the registry to the canonical core set.
 */
export const bootCoreCommands = (): void => {
  for (const cmd of CORE_COMMANDS) {
    registerCommand(cmd);
  }
};

/**
 * Adapter commands are scoped to the lifetime of an open project. The
 * editor screen calls register on project load and unregister on cleanup.
 */
export const registerAdapterCommands = (adapter: EditorAdapter): void => {
  for (const cmd of adapter.commands) {
    registerCommand(cmd);
  }
};

export const unregisterAdapterCommands = (adapter: EditorAdapter): void => {
  for (const cmd of adapter.commands) {
    unregisterCommand(cmd.id);
  }
};
