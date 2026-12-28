import type { Component } from "solid-js";
import { Match, Switch, createEffect, createMemo, createSignal, on } from "solid-js";
import { previewKindForFile } from "~/adapters/languages";
import type { CompileResult } from "~/adapters/types";
import { compileActiveProject } from "~/commands/actions";
import type { LeftTab } from "~/components/editor/EditorSidebar";
import { ProjectSettingsDialog } from "~/components/editor/ProjectSettingsDialog";
import { PreviewBridge } from "~/components/pdf/PreviewBridge";
import { activeFile, compileState, lastResult, project } from "~/stores/editor-store";
import { clearGrammarReports } from "~/stores/grammar-store";
import {
  reviewPanelIntent,
  setFocusedThreadId,
  setReviewPanelIntent,
} from "~/stores/review-store";
import { searchPanelWanted, setSearchPanelWanted } from "~/stores/search-store";
import { integrationsSettings } from "~/stores/settings-store";
import {
  hideConsoleAfterErrors,
  setFocusMode,
  showConsoleForErrors,
} from "~/stores/ui-store";
import { paneTier, setActivePane } from "~/stores/viewport-store";
import { LIGHT_THEMES, theme } from "~/themes/theme-store";
import { DesktopLayout, TabletLayout, TwoPaneLayout } from "./layouts";

// The failed build the console was last opened for. Outlives the shell: coming
// back from Settings must not take the user off the PDF for a failure they have
// seen, but one that happened in the meantime still has to show.
let shownFailure: CompileResult | null = null;

export const TextShell: Component<{
  onSelectFile: (relPath: string) => Promise<boolean>;
}> = (props) => {
  const [leftTab, setLeftTab] = createSignal<LeftTab>("files");
  const [outlineCollapsed, setOutlineCollapsed] = createSignal(false);
  // Two-pane tier only: the sidebar lives in an overlay drawer. Owned here
  // (not in TwoPaneLayout) so the sidebar-targeting intents below can raise it.
  const [filesDrawerOpen, setFilesDrawerOpen] = createSignal(false);

  // Leaving the two-pane tier drops the drawer overlay so a later resize back
  // into it doesn't reopen a stale drawer (mirrors the logs-sheet reset in
  // viewport-store).
  createEffect(() => {
    if (paneTier() !== "two") setFilesDrawerOpen(false);
  });

  const compile = () => void compileActiveProject();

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

  // `review.togglePanel` (command palette) and the editor's review-gutter
  // click both raise the review-panel intent; the sidebar tab state lives here.
  // A threadId on the intent is handed to `focusedThreadId` so the panel can
  // scroll to + expand it. Mirrors the requestNewProject pattern.
  createEffect(() => {
    const intent = reviewPanelIntent();
    if (!intent) return;
    setLeftTab(intent.panel);
    // The sidebar is docked on three panes, an overlay drawer on two, and a
    // swappable pane on one — the intent must surface it on all three.
    if (paneTier() === "one") setActivePane("sidebar");
    else if (paneTier() === "two") setFilesDrawerOpen(true);
    setFocusedThreadId(intent.threadId ?? null);
    setReviewPanelIntent(null);
  });

  createEffect(() => {
    if (!searchPanelWanted()) return;
    setSearchPanelWanted(false);
    setFocusMode(false);
    setLeftTab("search");
    if (paneTier() === "one") setActivePane("sidebar");
    else if (paneTier() === "two") setFilesDrawerOpen(true);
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

  const handleSelectFile = (rel: string): Promise<boolean> => {
    const opened = props.onSelectFile(rel);
    // On the single-pane tier, picking a file should swap to the editor pane —
    // keeping the sidebar mounted would just hide the file the user just
    // opened. The two-pane files drawer closes for the same reason.
    if (paneTier() === "one") setActivePane("editor");
    setFilesDrawerOpen(false);
    return opened;
  };

  return (
    <>
      {/* Non-visual: mirrors PDF state to the detached preview window (E11).
          Mounted here so it survives attach/detach and layout switches. */}
      <PreviewBridge />
      {/* Single per-project settings dialog, raised by the sidebar gear, the
          engine pill's menu, and the status-bar build menu. */}
      <ProjectSettingsDialog />
      <Switch>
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
            filesDrawerOpen={filesDrawerOpen()}
            setFilesDrawerOpen={setFilesDrawerOpen}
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
