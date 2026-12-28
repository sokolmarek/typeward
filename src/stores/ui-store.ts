import { createEffect, createRoot, createSignal } from "solid-js";
import type { LeftTab } from "~/components/editor/EditorSidebar";
import { THEME_ROSTER, theme } from "~/themes/theme-store";
import { isTabletLayout } from "~/stores/layout-mode";
import {
  activePane,
  filesDrawerOpen,
  logsAreSheet,
  logsSheetOpen,
  onePaneAtATime,
  panesAreChosen,
  setActivePane,
  setFilesDrawerOpen,
  setLogsSheetOpen,
  sidebarIsDrawer,
} from "~/stores/viewport-store";

export type Density = "compact" | "cozy" | "comfortable";
export const DENSITIES: readonly Density[] = ["compact", "cozy", "comfortable"];

/** Editor pane layout. `split` = files+editor+preview, `editor` = preview hidden, `preview` = editor hidden. */
export type EditorLayout = "split" | "editor" | "preview";

/** Where the logs/issues drawer lives. `drawer` = bottom strip; `pdf-tab` = tab inside the preview panel. */
export type ConsolePosition = "drawer" | "pdf-tab";

/** What the preview panel currently shows. `pdf` = compiled output, `console` = logs/issues, `ai` = AI chat. */
export type PreviewMode = "pdf" | "console" | "ai";

const [density, setDensity] = createSignal<Density>("cozy");
const [animations, setAnimations] = createSignal<boolean>(true);
const [ambientLights, setAmbientLights] = createSignal<boolean>(true);
/** Blend both accent stops across gradient surfaces. Off = solid accent-1. */
const [accentGradient, setAccentGradient] = createSignal<boolean>(true);
/** Accent glow behind primary buttons and card hovers. Only lands on styled
 * themes — basic themes force it off regardless of the setting. */
const [glowEffects, setGlowEffects] = createSignal<boolean>(true);
const [customThemesEnabled, setCustomThemesEnabled] = createSignal<boolean>(false);
const [activeCustomTheme, setActiveCustomTheme] =
  createSignal<string | null>(null);

const [editorLayout, setEditorLayout] = createSignal<EditorLayout>("split");
const [consolePosition, setConsolePosition] =
  createSignal<ConsolePosition>("pdf-tab");
const [previewMode, setPreviewModeInternal] = createSignal<PreviewMode>("pdf");

/** Whether the console is a tab of the preview. The tablet layout has a sheet. */
const consoleInPreview = (): boolean => consolePosition() === "pdf-tab" && !isTabletLayout();

/** What the pane showed before errors took it over, while they still have it. */
let modeBeforeErrors: PreviewMode | null = null;

/** The user's own choice. A later build leaves it alone. */
const setPreviewMode = (mode: PreviewMode): void => {
  modeBeforeErrors = null;
  setPreviewModeInternal(mode);
};

/** Give the pane to the console because of errors, until a build succeeds. */
const showConsoleForErrors = (): void => {
  if (!consoleInPreview()) return;
  if (previewMode() !== "console") {
    modeBeforeErrors = previewMode();
    setPreviewModeInternal("console");
  }
  // The console mounts first, or nothing is there to take the request.
  queueMicrotask(() => requestLogsTab("errors"));
};

/** A build succeeded: put back what the errors replaced. */
const hideConsoleAfterErrors = (): void => {
  if (modeBeforeErrors) setPreviewMode(modeBeforeErrors);
};

/**
 * Persisted pane geometry (settings-store hydrates these on load and the
 * FieldSpecs write them back — see workspace.sidebarPx / workspace.centerSplit).
 * `sidebarPx` is null until the user drags the sidebar handle: while null the
 * sidebar keeps auto-fitting its tab strip (createSidebarResize's desiredPx),
 * and a persisted width would wrongly freeze that. `centerSplit` is the editor
 * panel's fraction of the editor/preview split — shared by the normal and
 * focus-mode layouts so a focus round-trip keeps the same split.
 */
const [sidebarPx, setSidebarPx] = createSignal<number | null>(null);
const DEFAULT_CENTER_SPLIT = 0.55;
const [centerSplit, setCenterSplit] = createSignal<number>(DEFAULT_CENTER_SPLIT);

/** Show dot files and LaTeX auxiliary files in the file tree. Persisted. */
const [showHiddenFiles, setShowHiddenFiles] = createSignal(false);

/**
 * Whether the PDF preview is showing in a separate OS window (E11). Session-
 * scoped: a restart brings the preview back into the split rather than
 * reopening a detached window. When true, the in-pane preview collapses and the
 * main window mirrors its state to the detached window over the event bridge.
 */
const [previewDetached, setPreviewDetached] = createSignal(false);

/**
 * Focus mode — hides editor chrome (top bar, sidebar, tab strip, toolbars)
 * leaving just source + page. Session-scoped on purpose: reopening the app
 * into hidden chrome would read as "the UI is broken".
 */
const [focusMode, setFocusMode] = createSignal(false);
const toggleFocusMode = (): void => {
  setFocusMode((v) => !v);
};

/**
 * One-shot intent to surface a specific Logs tab (e.g. the status-bar "N
 * problems" indicator raising the Grammar tab). The `generation` counter lets
 * consumers react to repeat requests for the same tab. Consumed by the
 * bottom LogsDrawer (select tab + un-minimize) and the in-preview LogsView
 * (switch the preview into console mode + select the tab).
 */
export interface LogsTabIntent {
  tab: string;
  generation: number;
}
const [logsTabIntent, setLogsTabIntentInternal] =
  createSignal<LogsTabIntent | null>(null);
let _logsTabGen = 0;
const requestLogsTab = (tab: string): void => {
  _logsTabGen++;
  setLogsTabIntentInternal({ tab, generation: _logsTabGen });
};

/**
 * Show a tab of the logs from anywhere, whatever is on screen right now. Lives
 * here because the way there depends on where the console is docked and on
 * whether that place is visible.
 */
const revealLogs = (tab: string): void => {
  setFocusMode(false);
  const inPreview = consoleInPreview();
  if (inPreview) showPreviewPane();
  else if (logsAreSheet()) setLogsSheetOpen(true);
  if (inPreview && tab === "errors") {
    // Gives the pane back after the next good build, and asks for the tab.
    showConsoleForErrors();
    return;
  }
  if (inPreview) setPreviewMode("console");
  // Whatever just got mounted has to be there to hear it.
  queueMicrotask(() => requestLogsTab(tab));
};

const revealCompileErrors = (): void => revealLogs("errors");

/** Bring the pane of the preview on screen, back from a window of its own. */
function showPreviewPane(): void {
  setPreviewDetached(false);
  if (logsAreSheet()) setLogsSheetOpen(false);
  if (sidebarIsDrawer()) setFilesDrawerOpen(false);
  if (onePaneAtATime()) setActivePane("preview");
  if (panesAreChosen() && editorLayout() === "editor") setEditorLayout("split");
}

/** Show the PDF or the AI chat, whatever is on screen right now. */
const revealPreview = (mode: Exclude<PreviewMode, "console">): void => {
  setPreviewMode(mode);
  // A preview window shows the PDF, and nothing else.
  if (mode !== "pdf" || !previewDetached()) showPreviewPane();
};

/** Whether the source editor is on screen with nothing over it. */
const editorShown = (): boolean => {
  if (logsAreSheet() && logsSheetOpen()) return false;
  if (sidebarIsDrawer() && filesDrawerOpen()) return false;
  if (onePaneAtATime()) return activePane() === "editor";
  return !panesAreChosen() || editorLayout() !== "preview" || previewDetached();
};

/** Choose the panes of the main window. A preview in its own window comes back. */
const showLayout = (layout: EditorLayout): void => {
  setPreviewDetached(false);
  setEditorLayout(layout);
};

/** Bring the source editor on screen, from behind another pane, a drawer or a sheet. */
const revealEditor = (): void => {
  if (editorShown()) return;
  setLogsSheetOpen(false);
  setFilesDrawerOpen(false);
  setActivePane("editor");
  if (panesAreChosen() && editorLayout() === "preview") setEditorLayout("split");
};

/** Whether the outline below the sidebar is folded to its title. */
const [outlineCollapsed, setOutlineCollapsed] = createSignal(false);

/** What the sidebar does with the files, for the commands that ask for it. */
export type SidebarAction =
  | "newFile"
  | "newFolder"
  | "addFiles"
  | "collapseAll"
  | "renameFile"
  | "duplicateFile"
  | "moveFile"
  | "deleteFile";

/**
 * One-shot intent to show a panel of the sidebar. The editor shell brings it on
 * screen and clears this; an action stays for the sidebar, which may have to
 * mount first.
 */
const [sidebarIntent, setSidebarIntent] = createSignal<LeftTab | null>(null);
const [sidebarAction, setSidebarAction] = createSignal<SidebarAction | null>(null);
const requestSidebar = (tab: LeftTab, action: SidebarAction | null = null): void => {
  setSidebarAction(action);
  setSidebarIntent(tab);
};

/**
 * One-shot intent from the tab-management commands (editor.closeTab /
 * nextTab / prevTab) and the macOS "Close Tab" menu item. The TabStrip of the
 * center pane consumes it so close funnels through the same dirty-confirm as
 * the tab strip's own close buttons. Mirrors the reviewPanelIntent pattern
 * (consumer clears); `generation` disambiguates repeat requests.
 */
export interface TabActionIntent {
  action: "close" | "next" | "prev" | "closeOthers" | "closeSaved";
  generation: number;
}
const [tabActionIntent, setTabActionIntent] =
  createSignal<TabActionIntent | null>(null);
let _tabActionGen = 0;
const requestTabAction = (action: TabActionIntent["action"]): void => {
  _tabActionGen++;
  setTabActionIntent({ action, generation: _tabActionGen });
};

/** Folders open in the file tree, by full path, which another tab of the
 *  sidebar or the Settings screen would otherwise close. */
const openFolders = new Set<string>();

/**
 * Forget what the panes were showing of the project being left. Without this a
 * project opened after a failed build elsewhere starts on an empty console.
 * Layout choices stay: they belong to the user, not to a project.
 */
const resetProjectUi = (): void => {
  setPreviewMode("pdf");
  setLogsTabIntentInternal(null);
  setTabActionIntent(null);
  setSidebarIntent(null);
  setSidebarAction(null);
  setLogsSheetOpen(false);
  setFilesDrawerOpen(false);
  openFolders.clear();
};

if (typeof document !== "undefined") {
  createRoot(() => {
    createEffect(() => {
      document.documentElement.dataset.density = density();
    });
    createEffect(() => {
      document.documentElement.dataset.motion = animations()
        ? "full"
        : "reduced";
    });
    createEffect(() => {
      document.documentElement.dataset.ambient = ambientLights() ? "on" : "off";
    });
    createEffect(() => {
      document.documentElement.dataset.accentGradient = accentGradient()
        ? "on"
        : "off";
    });
    createEffect(() => {
      const styled = THEME_ROSTER[theme()].category === "styled";
      document.documentElement.dataset.glow =
        styled && glowEffects() ? "on" : "off";
    });
  });
}

export {
  DEFAULT_CENTER_SPLIT,
  accentGradient,
  activeCustomTheme,
  ambientLights,
  animations,
  centerSplit,
  consolePosition,
  customThemesEnabled,
  density,
  editorLayout,
  editorShown,
  focusMode,
  glowEffects,
  hideConsoleAfterErrors,
  logsTabIntent,
  openFolders,
  outlineCollapsed,
  previewDetached,
  previewMode,
  requestLogsTab,
  requestSidebar,
  requestTabAction,
  resetProjectUi,
  revealCompileErrors,
  revealLogs,
  revealEditor,
  revealPreview,
  setAccentGradient,
  setActiveCustomTheme,
  setAmbientLights,
  setAnimations,
  setCenterSplit,
  setConsolePosition,
  setCustomThemesEnabled,
  setDensity,
  setEditorLayout,
  setFocusMode,
  setGlowEffects,
  setOutlineCollapsed,
  setPreviewDetached,
  setPreviewMode,
  setShowHiddenFiles,
  setSidebarAction,
  setSidebarIntent,
  setSidebarPx,
  setTabActionIntent,
  showConsoleForErrors,
  showHiddenFiles,
  showLayout,
  sidebarAction,
  sidebarIntent,
  sidebarPx,
  tabActionIntent,
  toggleFocusMode,
};
