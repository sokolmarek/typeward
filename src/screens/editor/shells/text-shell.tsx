import type { Component } from "solid-js";
import { Match, Switch, createEffect, createMemo, createSignal, on, untrack } from "solid-js";
import { previewKindForFile } from "~/adapters/languages";
import type { CompileResult } from "~/adapters/types";
import { compileActiveProject } from "~/commands/actions";
import type { LeftTab } from "~/components/editor/EditorSidebar";
import { ProjectSettingsDialog } from "~/components/editor/ProjectSettingsDialog";
import { PreviewBridge } from "~/components/pdf/PreviewBridge";
import { inBackground } from "~/lib/in-background";
import { activeFile, compileState, lastResult, project } from "~/stores/editor-store";
import { showOpenFile } from "~/stores/editor-view-store";
import { clearGrammarReports } from "~/stores/grammar-store";
import {
  reviewPanelIntent,
  setFocusedThreadId,
  setReviewPanelIntent,
} from "~/stores/review-store";
import { searchPanelWanted, setSearchPanelWanted } from "~/stores/search-store";
import { isTabletLayout } from "~/stores/layout-mode";
import { integrationsSettings } from "~/stores/settings-store";
import {
  hideConsoleAfterErrors,
  outlineCollapsed,
  setFocusMode,
  setOutlineCollapsed,
  setSidebarIntent,
  showConsoleForErrors,
  sidebarIntent,
} from "~/stores/ui-store";
import {
  logsAreSheet,
  onePaneAtATime,
  paneTier,
  setActivePane,
  setFilesDrawerOpen,
  setLogsSheetOpen,
  sidebarIsDrawer,
} from "~/stores/viewport-store";
import { LIGHT_THEMES, theme } from "~/themes/theme-store";
import { TabletShell } from "../tablet/TabletShell";
import { DesktopLayout, TabletLayout, TwoPaneLayout } from "./layouts";

// The failed build the console was last opened for. Outlives the shell: coming
// back from Settings must not take the user off the PDF for a failure they have
// seen, but one that happened in the meantime still has to show.
let shownFailure: CompileResult | null = null;

export const TextShell: Component<{
  onSelectFile: (relPath: string) => Promise<boolean>;
}> = (props) => {
  const [leftTab, setLeftTab] = createSignal<LeftTab>("files");

  const compile = () => inBackground(compileActiveProject());

  // Surface diagnostics on compile failure. When the console lives in the
  // PDF pane, the stale PDF would otherwise keep showing with no hint that
  // anything went wrong (the LogsDrawer handles its own expand).
  createEffect(
    on(compileState, (state) => {
      if (state === "ok") hideConsoleAfterErrors();
      const result = lastResult();
      if (state !== "error" || result === shownFailure) return;
      shownFailure = result;
      showConsoleForErrors();
    }),
  );

  // The sidebar is docked, an overlay drawer, or one pane of several that take
  // turns. Focus mode has none.
  const showSidebar = (tab: LeftTab) => {
    setFocusMode(false);
    setLeftTab(tab);
    if (logsAreSheet()) setLogsSheetOpen(false);
    if (onePaneAtATime()) setActivePane("sidebar");
    else if (sidebarIsDrawer()) setFilesDrawerOpen(true);
  };

  // `review.togglePanel` (command palette) and the editor's review-gutter
  // click both raise the review-panel intent; the sidebar tab state lives here.
  // A threadId on the intent is handed to `focusedThreadId` so the panel can
  // scroll to + expand it. Mirrors the requestNewProject pattern.
  createEffect(() => {
    const intent = reviewPanelIntent();
    if (!intent) return;
    untrack(() => showSidebar(intent.panel));
    setFocusedThreadId(intent.threadId ?? null);
    setReviewPanelIntent(null);
  });

  createEffect(() => {
    if (!searchPanelWanted()) return;
    setSearchPanelWanted(false);
    untrack(() => showSidebar("search"));
  });

  createEffect(() => {
    const tab = sidebarIntent();
    if (!tab) return;
    setSidebarIntent(null);
    untrack(() => showSidebar(tab));
  });

  // `core.fileHistory` now opens the top-bar HistoryMenu popover — the
  // intent is consumed there (components/editor/HistoryMenu.tsx).

  // The grammar linter mirrors its results into a cross-file store (read by
  // the Logs panel and the status bar). Drop them when grammar is switched off or the
  // project changes, so stale entries from another project/session never show.
  let lastGrammarRoot: string | undefined;
  createEffect(() => {
    const root = project()?.rootPath;
    const grammarOn = integrationsSettings().grammar.enabled;
    if (!grammarOn || root !== lastGrammarRoot) clearGrammarReports();
    lastGrammarRoot = root;
  });

  const pdfPath = createMemo(() => lastResult()?.outputPath ?? null);

  const previewKind = createMemo<"markdown" | "pdf">(() => {
    const f = activeFile();
    return f ? previewKindForFile(f.relPath) : "pdf";
  });

  const mdBaseDir = createMemo<string>(() => {
    const f = activeFile();
    const p = project();
    if (!f || !p) return p?.rootPath ?? "";
    const segs = f.relPath.replace(/\\/g, "/").split("/");
    segs.pop();
    return [p.rootPath.replace(/\\/g, "/"), ...segs].filter(Boolean).join("/");
  });

  const mdTheme = createMemo<"dark" | "light">(() =>
    (LIGHT_THEMES as readonly string[]).includes(theme()) ? "light" : "dark"
  );

  // Not before the file is there: when it cannot be opened, the user is still
  // in the list to pick another.
  const handleSelectFile = async (rel: string): Promise<boolean> => {
    const opened = await props.onSelectFile(rel);
    if (opened) showOpenFile();
    return opened;
  };

  return (
    <>
      {/* Non-visual: mirrors PDF state to the detached preview window (E11).
          Mounted here so it survives attach/detach and layout switches. */}
      <PreviewBridge />
      {/* Single per-project settings dialog, raised by the sidebar gear, the
          build menu and a command. */}
      <ProjectSettingsDialog />
      <Switch>
        <Match when={isTabletLayout()}>
          <TabletShell
            leftTab={leftTab()}
            setLeftTab={setLeftTab}
            outlineCollapsed={outlineCollapsed()}
            setOutlineCollapsed={setOutlineCollapsed}
            onSelectFile={handleSelectFile}
            onCompile={compile}
            pdfPath={pdfPath()}
            previewKind={previewKind()}
            mdBaseDir={mdBaseDir()}
            mdTheme={mdTheme()}
          />
        </Match>
        <Match when={paneTier() === "three"}>
          <DesktopLayout
            leftTab={leftTab()}
            setLeftTab={setLeftTab}
            outlineCollapsed={outlineCollapsed()}
            setOutlineCollapsed={setOutlineCollapsed}
            onSelectFile={handleSelectFile}
            onCompile={compile}
            pdfPath={pdfPath()}
            previewKind={previewKind()}
            mdBaseDir={mdBaseDir()}
            mdTheme={mdTheme()}
          />
        </Match>
        <Match when={paneTier() === "two"}>
          <TwoPaneLayout
            leftTab={leftTab()}
            setLeftTab={setLeftTab}
            outlineCollapsed={outlineCollapsed()}
            setOutlineCollapsed={setOutlineCollapsed}
            onSelectFile={handleSelectFile}
            onCompile={compile}
            pdfPath={pdfPath()}
            previewKind={previewKind()}
            mdBaseDir={mdBaseDir()}
            mdTheme={mdTheme()}
          />
        </Match>
        <Match when={paneTier() === "one"}>
          <TabletLayout
            leftTab={leftTab()}
            setLeftTab={setLeftTab}
            outlineCollapsed={outlineCollapsed()}
            setOutlineCollapsed={setOutlineCollapsed}
            onSelectFile={handleSelectFile}
            onCompile={compile}
            pdfPath={pdfPath()}
            previewKind={previewKind()}
            mdBaseDir={mdBaseDir()}
            mdTheme={mdTheme()}
          />
        </Match>
      </Switch>
    </>
  );
};
