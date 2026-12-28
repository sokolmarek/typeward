import { redo, undo } from "@codemirror/commands";
import {
  Bell,
  Command,
  FileCog,
  History,
  LayoutTemplate,
  Redo2,
  ScrollText,
  Search,
  Settings,
  Share2,
  Sparkles,
  Undo2,
} from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show } from "solid-js";
import { effectiveBuild } from "~/adapters/latex/build-config";
import { openSettings } from "~/commands/actions";
import { togglePalette } from "~/commands/palette-store";
import { getCommand } from "~/commands/registry";
import { engineLabel } from "~/components/editor/BuildConfigMenu";
import { VisualModeToggle } from "~/components/editor/FormatToolbar";
import { openProjectSettings } from "~/components/editor/ProjectSettingsDialog";
import { SaveStateIndicator } from "~/components/editor/SaveStateIndicator";
import { SpellingItem } from "~/components/editor/SpellingItem";
import { WordCounts } from "~/components/editor/WordCounts";
import { SyncStatusBadge } from "~/components/sync/SyncStatusBadge";
import { type Msg, msg, t, tr } from "~/i18n";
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
import { editorLayout } from "~/stores/ui-store";
import { BarButton } from "./BarButton";
import { Sheet } from "./Sheet";
import { SheetRow } from "./SheetRow";
import { Stepper } from "./Stepper";
import { buildState, goodPdf } from "./build-state";
import { canFind, firstScope, startFind } from "./find-state";
import { edit, showPanel } from "./state";

const EXPORTS: { kind: ExportKind; label: Msg; when?: () => boolean }[] = [
  { kind: "share", label: msg("Share the PDF"), when: isTauriAndroid },
  { kind: "pdf", label: msg("Save the PDF") },
  {
    kind: "annotated",
    label: msg("Save the PDF with comments"),
    when: () => openThreads().length > 0,
  },
  { kind: "zip", label: msg("Save the project as zip") },
  { kind: "docx", label: msg("Export to Word"), when: () => !isTauriMobile() },
  { kind: "html", label: msg("Export to HTML"), when: () => !isTauriMobile() },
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
    <Sheet panel="more" label={t("More")} dim class="bottom-2 right-2 max-h-[calc(100%-16px)] w-[416px]">
      <div class="scroll min-h-0 flex-1 overflow-y-auto p-2">
        <div class="mono flex min-h-9 flex-wrap items-center gap-x-3 px-3 text-sm text-fg-2">
          <Show when={activeFile()}>
            {(file) => <span>{file().dirty ? t("Unsaved") : t("Saved")}</span>}
          </Show>
          <Show when={cursorLine()}>
            {(line) => (
              <span>{t("Ln {line}, Col {column}", { line: line(), column: cursorCol() ?? "–" })}</span>
            )}
          </Show>
          <SaveStateIndicator />
          <SyncStatusBadge />
          <SpellingItem />
        </div>
        <div class="px-3 py-1.5">
          <WordCounts />
        </div>
        {/* A narrow bar has no room for them. */}
        <div class="flex items-center gap-1 px-1">
          <Show when={editorLayout() !== "preview" && activeFile()}>
            <BarButton label={t("Undo")} onClick={() => edit(undo)}>
              <Undo2 size={22} />
            </BarButton>
            <BarButton label={t("Redo")} onClick={() => edit(redo)}>
              <Redo2 size={22} />
            </BarButton>
          </Show>
          <BarButton
            label={t("Find")}
            disabled={!canFind(firstScope())}
            onClick={leave(() => startFind(firstScope()))}
          >
            <Search size={22} />
          </BarButton>
        </div>
        <Show when={activeFile()?.relPath.endsWith(".tex")}>
          <SheetRow label={t("Edit as")} value={<VisualModeToggle />} />
        </Show>
        <Show when={scalesPage()}>
          <SheetRow
            label={t("Interface size")}
            value={
              <Stepper
                label={t("Interface size")}
                value={`${size()}\u00a0%`}
                atMin={size() === PAGE_SIZES[0]}
                atMax={size() === PAGE_SIZES.at(-1)}
                onStep={(d) => setUiScale(stepInterfaceSize(uiScale(), d))}
              />
            }
          />
        </Show>
        <SheetRow
          label={t("Text size")}
          value={
            <Stepper
              label={t("Text size")}
              value={`${editorSettings().fontSize}\u00a0px`}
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
              label={tr(e.label)}
              disabled={exporting() !== null || (needsPdf(e.kind) && !goodPdf())}
              onSelect={leave(() =>
                inBackground(
                  exportProject(e.kind, goodPdf(), pdfControls()?.highlightGeometry),
                  t("Couldn't export"),
                ),
              )}
            />
          )}
        </For>
        <Line />
        <SheetRow icon={History} label={t("Project history")} onSelect={() => showPanel("history")} />
        <SheetRow
          icon={ScrollText}
          label={t("Build log")}
          value={
            <Show when={buildState().errors > 0}>
              <span class="mono text-sm text-[var(--color-err)]">{buildState().errors}</span>
            </Show>
          }
          onSelect={() => showPanel("log")}
        />
        <SheetRow
          icon={FileCog}
          label={t("Project settings")}
          value={
            <Show when={project()?.format === "latex" && project()}>
              {(p) => <span class="text-sm text-fg-3">{engineLabel(effectiveBuild(p()).engine)}</span>}
            </Show>
          }
          onSelect={leave(openProjectSettings)}
        />
        <Show when={aiAssistantEnabled()}>
          <SheetRow icon={Sparkles} label={t("AI chat")} onSelect={leave(run("view.ai"))} />
        </Show>
        <SheetRow icon={Command} label={t("All commands")} onSelect={leave(togglePalette)} />
        <SheetRow
          icon={Bell}
          label={t("Notifications")}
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
            label={t("Use the desktop layout")}
            onSelect={chooseLayout("desktop")}
          />
        </Show>
        <SheetRow icon={Settings} label={t("Settings")} onSelect={leave(() => openSettings())} />
      </div>
    </Sheet>
  );
};
