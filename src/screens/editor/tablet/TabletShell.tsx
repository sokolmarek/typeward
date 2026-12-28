import type { Component } from "solid-js";
import { Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { requestHistoryPanel_, setRequestHistoryPanel } from "~/commands/palette-store";
import { HistoryPanel } from "~/components/editor/HistoryPanel";
import { LogsDrawer } from "~/components/editor/LogsDrawer";
import { t } from "~/i18n";
import { previewMode, setFocusMode, setPreviewMode } from "~/stores/ui-store";
import { CenterPane } from "../shells/CenterPane";
import { PreviewPane } from "../shells/PreviewPane";
import type { ShellProps } from "../shells/layouts";
import { answerTabCommands } from "../shells/tab-actions";
import { BottomBar } from "./BottomBar";
import { FilesSheet } from "./FilesSheet";
import { ReplaceRow } from "./FindTools";
import { MoreSheet } from "./MoreSheet";
import { OpenFilesSheet } from "./OpenFiles";
import { PageSheet } from "./PdfTools";
import { Sheet } from "./Sheet";
import { Split } from "./Split";
import { secondRow } from "./find-state";
import { openPanel, setTools, showPanel } from "./state";

/** Sheets with something of their own to do. The panes behind them are dimmed. */
const DIMMING = ["files", "log", "more", "history"];

/**
 * The layout for tablets: text and PDF fill the screen, and everything one taps
 * is in one bar at the bottom edge, or right above the keyboard. What does not
 * fit there opens as a sheet over the panes.
 */
export const TabletShell: Component<ShellProps> = (props) => {
  answerTabCommands();
  const [upright, setUpright] = createSignal(window.innerWidth <= window.innerHeight);
  onMount(() => {
    const turned = window.matchMedia?.("(orientation: portrait)");
    const read = () => setUpright(turned?.matches ?? false);
    turned?.addEventListener?.("change", read);
    onCleanup(() => turned?.removeEventListener?.("change", read));
  });

  // The log has a sheet here. The desktop layout may have left it in the pane.
  createEffect(() => {
    if (previewMode() === "console") setPreviewMode("pdf");
  });
  // Nothing here shows that it is on, or ends it.
  onMount(() => setFocusMode(false));
  // A command can open the files or the log over another sheet, which would come
  // back when they close.
  createEffect(() => {
    const panel = openPanel();
    if (panel === "files" || panel === "log") showPanel(panel);
  });
  createEffect(() => {
    if (!requestHistoryPanel_()) return;
    setRequestHistoryPanel(false);
    showPanel("history");
  });
  onCleanup(() => {
    showPanel(null);
    setTools(null);
  });

  const covered = () => DIMMING.includes(openPanel() ?? "");
  const [comparing, setComparing] = createSignal(false);

  return (
    <div class="flex h-full w-full flex-col overflow-hidden" data-editor-shell="tablet">
      <div class="relative min-h-0 flex-1" style={{ "padding-top": "var(--safe-top)" }}>
        <div class="h-full" inert={covered()} aria-hidden={covered()}>
          <Split
            text={<CenterPane bare />}
            pdf={
              <PreviewPane
                bare
                previewKind={props.previewKind}
                pdfPath={props.pdfPath}
                mdBaseDir={props.mdBaseDir}
                mdTheme={props.mdTheme}
                onCompile={props.onCompile}
              />
            }
          />
        </div>
        <div class="pointer-events-none absolute inset-0 top-[var(--safe-top)] *:pointer-events-auto">
          <FilesSheet shell={props} />
          <OpenFilesSheet />
          <PageSheet />
          <MoreSheet />
          <Sheet
            panel="log"
            label={t("Logs")}
            dim
            class="bottom-2 left-1/2 h-[360px] max-h-[55%] w-[720px] -translate-x-1/2"
          >
            <LogsDrawer onClose={() => showPanel(null)} />
          </Sheet>
          <Sheet
            panel="history"
            label={t("Project history")}
            dim
            class={`bottom-2 right-2 max-h-[calc(100%-16px)] w-[480px] ${comparing() ? "invisible" : ""}`}
          >
            <div class="scroll min-h-0 flex-1 overflow-y-auto">
              <HistoryPanel onComparing={setComparing} onRestored={() => showPanel(null)} />
            </div>
          </Sheet>
        </div>
      </div>
      <Show when={secondRow()}>
        <ReplaceRow />
      </Show>
      <BottomBar upright={upright()} />
    </div>
  );
};
