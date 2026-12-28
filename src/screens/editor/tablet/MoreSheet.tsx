import {
  Bell,
  Command,
  FileCog,
  History,
  LayoutTemplate,
  Settings,
  Share2,
  Sparkles,
} from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show } from "solid-js";
import { openSettings } from "~/commands/actions";
import { togglePalette } from "~/commands/palette-store";
import { getCommand } from "~/commands/registry";
import { BuildMenu } from "~/components/editor/BuildMenu";
import { VisualModeToggle } from "~/components/editor/FormatToolbar";
import { openProjectSettings } from "~/components/editor/ProjectSettingsDialog";
import { SaveStateIndicator } from "~/components/editor/SaveStateIndicator";
import { SpellingItem } from "~/components/editor/SpellingItem";
import { WordCounts } from "~/components/editor/WordCounts";
import { SyncStatusBadge } from "~/components/sync/SyncStatusBadge";
import { aiAssistantEnabled } from "~/integrations/ai/actions";
import { type ExportKind, exportProject, exporting, openThreads } from "~/lib/export-project";
import { inBackground } from "~/lib/in-background";
import { PAGE_SIZES, nearestPageSize, scalesPage, stepInterfaceSize } from "~/lib/interface-size";
import { isTauriAndroid, isTauriMobile } from "~/lib/platform";
import { activeFile, project } from "~/stores/editor-store";
import { cursorCol, cursorLine } from "~/stores/editor-view-store";
import { type Layout, layoutIsOffered, setLayoutChoice } from "~/stores/layout-mode";
import { openNotifications, unreadCount } from "~/stores/notifications-store";
import { pdfControls } from "~/stores/pdf-controls-store";
import {
  editorSettings,
  EDITOR_FONT_SIZES,
  setEditorSettings,
  setUiScale,
  uiScale,
} from "~/stores/settings-store";
import { Sheet } from "./Sheet";
import { SheetRow } from "./SheetRow";
import { Stepper } from "./Stepper";
import { goodPdf } from "./build-state";
import { showPanel } from "./state";

const EXPORTS: { kind: ExportKind; label: string; when?: () => boolean }[] = [
  { kind: "share", label: "Share the PDF", when: isTauriAndroid },
  { kind: "pdf", label: "Save the PDF" },
  { kind: "annotated", label: "Save the PDF with comments", when: () => openThreads().length > 0 },
  { kind: "zip", label: "Save the project as zip" },
  { kind: "docx", label: "Export to Word", when: () => !isTauriMobile() },
  { kind: "html", label: "Export to HTML", when: () => !isTauriMobile() },
];
const needsPdf = (kind: ExportKind) => kind === "share" || kind === "pdf" || kind === "annotated";

const Line: Component = () => <div class="mx-3 my-1.5 h-px bg-[var(--color-glass-stroke)]" />;

/** What one needs now and then, with the state of the file at the top. */
export const MoreSheet: Component = () => {
  const leave = (what: () => void) => () => {
    showPanel(null);
    what();
  };
  const run = (id: string) => () => inBackground(getCommand(id)?.run());
  const nextText = (direction: 1 | -1): number => {
    const now = editorSettings().fontSize;
    const larger = EDITOR_FONT_SIZES.filter((s) => (direction > 0 ? s > now : s < now));
    return (direction > 0 ? larger[0] : larger.at(-1)) ?? now;
  };
  const size = () => nearestPageSize(uiScale());
  const chooseLayout = (layout: Layout) => () => {
    showPanel(null);
    setLayoutChoice(layout);
  };
  return (
    <Sheet panel="more" label="More" dim class="bottom-2 right-2 max-h-[calc(100%-16px)] w-[416px]">
      <div class="scroll min-h-0 flex-1 overflow-y-auto p-2">
        <div class="mono flex min-h-9 flex-wrap items-center gap-x-3 px-3 text-sm text-fg-2">
          <Show when={activeFile()}>
            {(file) => <span>{file().dirty ? "Unsaved" : "Saved"}</span>}
          </Show>
          <Show when={cursorLine() !== null}>
            <span>{`Ln ${cursorLine()}, Col ${cursorCol()}`}</span>
          </Show>
          <SaveStateIndicator />
          <Show when={project()?.format === "latex"}>
            <BuildMenu />
          </Show>
          <SyncStatusBadge />
          <SpellingItem />
        </div>
        <div class="px-3 py-1.5">
          <WordCounts />
        </div>
        <Show when={activeFile()?.relPath.endsWith(".tex")}>
          <SheetRow label="Edit as" value={<VisualModeToggle />} />
        </Show>
        <Show when={scalesPage()}>
          <SheetRow
            label="Interface size"
            value={
              <Stepper
                label="Interface size"
                value={`${size()} %`}
                atMin={size() === PAGE_SIZES[0]}
                atMax={size() === PAGE_SIZES.at(-1)}
                onStep={(d) => setUiScale(stepInterfaceSize(uiScale(), d))}
              />
            }
          />
        </Show>
        <SheetRow
          label="Text size"
          value={
            <Stepper
              label="Text size"
              value={`${editorSettings().fontSize} px`}
              atMin={nextText(-1) === editorSettings().fontSize}
              atMax={nextText(1) === editorSettings().fontSize}
              onStep={(d) => setEditorSettings({ ...editorSettings(), fontSize: nextText(d) })}
            />
          }
        />
        <Line />
        <For each={EXPORTS.filter((e) => e.when?.() ?? true)}>
          {(e) => (
            <SheetRow
              icon={Share2}
              label={e.label}
              disabled={exporting() !== null || (needsPdf(e.kind) && !goodPdf())}
              onSelect={leave(() =>
                inBackground(
                  exportProject(e.kind, goodPdf(), pdfControls()?.highlightGeometry),
                  "Couldn't export",
                ),
              )}
            />
          )}
        </For>
        <Line />
        <SheetRow icon={History} label="Project history" onSelect={() => showPanel("history")} />
        <SheetRow icon={FileCog} label="Project settings" onSelect={leave(openProjectSettings)} />
        <Show when={aiAssistantEnabled()}>
          <SheetRow icon={Sparkles} label="AI chat" onSelect={leave(run("view.ai"))} />
        </Show>
        <SheetRow icon={Command} label="All commands" onSelect={leave(togglePalette)} />
        <SheetRow
          icon={Bell}
          label="Notifications"
          value={
            <Show when={unreadCount() > 0}>
              <span class="mono text-sm text-[var(--color-err)]">{unreadCount()}</span>
            </Show>
          }
          onSelect={leave(openNotifications)}
        />
        <Show when={layoutIsOffered()}>
          <SheetRow
            icon={LayoutTemplate}
            label="Use the desktop layout"
            onSelect={chooseLayout("desktop")}
          />
        </Show>
        <SheetRow icon={Settings} label="Settings" onSelect={leave(() => openSettings())} />
      </div>
    </Sheet>
  );
};
