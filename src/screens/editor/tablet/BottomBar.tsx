import { redo, undo } from "@codemirror/commands";
import {
  Braces,
  Ellipsis,
  FolderTree,
  KeyboardOff,
  Redo2,
  Search,
  Share2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-solid";
import type { Component } from "solid-js";
import { Match, Show, Switch, createEffect, createMemo, on, onCleanup } from "solid-js";
import { activeFormattingLanguage } from "~/commands/format-actions";
import { getCommand } from "~/commands/registry";
import { FormatTools } from "~/components/editor/FormatToolbar";
import { SymbolKeys } from "~/components/editor/KeyRow";
import { t } from "~/i18n";
import { inBackground } from "~/lib/in-background";
import { exportProject } from "~/lib/export-project";
import { isTauriAndroid } from "~/lib/platform";
import { activeFile, openFiles } from "~/stores/editor-store";
import { selectedRanges } from "~/stores/editor-view-store";
import { pdfControls } from "~/stores/pdf-controls-store";
import { editorLayout, previewMode } from "~/stores/ui-store";
import { softKeyboardOpen, viewportWidth } from "~/stores/viewport-store";
import { BarButton, BarDivider } from "./BarButton";
import { BarFrame } from "./BarFrame";
import { BuildButton, CompileButton, ViewSwitch } from "./EndButtons";
import { OpenFiles } from "./OpenFiles";
import { PageButton, PdfTools } from "./PdfTools";
import { SelectionTools } from "./SelectionTools";
import { FindTools } from "./FindTools";
import { barFace, isWriting } from "./bar-face";
import { LEAVE_OUT, createBarFit } from "./bar-fit";
import { buildState, goodPdf } from "./build-state";
import {
  canFind,
  canReplace,
  finding,
  firstScope,
  followFind,
  setFindIsNarrow,
  startFind,
  stopFind,
} from "./find-state";
import { edit, layerIsOpen, openPanel, setTools, showPanel, tools } from "./state";

const run = (id: string) => inBackground(getCommand(id)?.run());

/**
 * Everything one taps in the editor. The buttons on the left never move, Compile
 * is always the last one on the right, and while one writes, the button before
 * it closes what is open. Only the middle changes.
 */
export const BottomBar: Component<{ upright: boolean }> = (props) => {
  let bar!: HTMLDivElement;
  const { refit, leftOut } = createBarFit(() => bar);

  const face = createMemo(() =>
    barFace({
      view: editorLayout(),
      finding: finding() !== null,
      tools: tools(),
      selecting: selectedRanges().length > 0,
      keyboard: softKeyboardOpen(),
    }),
  );
  const writing = () => isWriting(face());
  const pdfAlone = () => editorLayout() === "preview";
  followFind();
  // A new selection has a bar of its own. The tools come back with a tap on Aa.
  createEffect(
    on(
      () => selectedRanges().length > 0,
      (selecting) => {
        // Symbols and formatting apply to it too, so only a new one closes them.
        if (selecting) setTools(null);
      },
      { defer: true },
    ),
  );

  // They work on the panes, which an open sheet covers.
  createEffect(
    on(
      () => [finding(), tools()],
      (used) => {
        if (used.some(Boolean)) showPanel(null);
      },
      { defer: true },
    ),
  );

  createEffect(() => {
    void [
      face(),
      softKeyboardOpen(),
      viewportWidth(),
      openFiles().map((f) => f.relPath + f.dirty).join(),
      activeFile()?.relPath,
      pdfControls()?.pages(),
      pdfControls()?.hasOutline(),
      pdfControls()?.canGoBack(),
      finding(),
      canReplace(),
      buildState().kind,
      previewMode(),
    ];
    refit();
  });

  createEffect(() => setFindIsNarrow(leftOut(LEAVE_OUT.findOptions)));

  const closeWriting = () => {
    if (face() === "find") stopFind();
    else if (face() === "tools") setTools(null);
    else if (face() === "selection") {
      edit((v) => v.dispatch({ selection: { anchor: v.state.selection.main.head } }));
    } else (document.activeElement as HTMLElement | null)?.blur();
  };

  // The back gesture of Android arrives as Escape. Sheets, menus and dialogs go
  // first, and some of them listen only after this.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || openPanel() || layerIsOpen()) return;
    if (!writing() || face() === "keys") return;
    e.preventDefault();
    closeWriting();
  };
  document.addEventListener("keydown", onKeyDown);
  onCleanup(() => document.removeEventListener("keydown", onKeyDown));

  return (
    <BarFrame ref={(el) => (bar = el)} label={t("Editor")}>
      <BarButton label={t("Files")} opens="files" data-files-toggle>
        <FolderTree size={22} />
      </BarButton>
      <Show when={!leftOut(LEAVE_OUT.undoAndFind)}>
        <BarButton
          label={t("Find")}
          on={finding() !== null}
          disabled={!canFind(firstScope())}
          onClick={() => (finding() ? stopFind() : startFind(firstScope()))}
        >
          <Search size={22} />
        </BarButton>
        <Show
          when={!pdfAlone()}
          fallback={
            <BarButton label={t("Zoom out")} onClick={() => run("pdf.zoomOut")}>
              <ZoomOut size={22} />
            </BarButton>
          }
        >
          <BarButton label={t("Undo")} disabled={!activeFile()} onClick={() => edit(undo)}>
            <Undo2 size={22} />
          </BarButton>
        </Show>
      </Show>
      <Show when={!leftOut(LEAVE_OUT.redo)}>
        <Show
          when={!pdfAlone()}
          fallback={
            <BarButton label={t("Zoom in")} onClick={() => run("pdf.zoomIn")}>
              <ZoomIn size={22} />
            </BarButton>
          }
        >
          <BarButton label={t("Redo")} disabled={!activeFile()} onClick={() => edit(redo)}>
            <Redo2 size={22} />
          </BarButton>
        </Show>
      </Show>
      <Show when={!pdfAlone() && face() !== "find" && (writing() || !leftOut(LEAVE_OUT.tools))}>
        <ToolsButton />
      </Show>
      <BarDivider />

      <div data-fit class="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
        <Switch>
          <Match when={face() === "find"}>
            <FindTools leftOut={leftOut} />
          </Match>
          <Match when={face() === "selection"}>
            <SelectionTools />
          </Match>
          <Match when={(face() === "tools" && tools() === "symbols") || face() === "keys"}>
            <div class="tablet-scroll flex min-w-24 flex-1 items-center gap-1 overflow-x-auto">
              <SymbolKeys />
            </div>
          </Match>
          <Match when={face() === "tools"}>
            <div class="tablet-scroll flex min-w-24 flex-1 items-center gap-0.5 overflow-x-auto">
              <Show
                when={activeFormattingLanguage()}
                fallback={
                  <span class="px-2 text-sm text-fg-3">{t("Nothing to format in this file")}</span>
                }
              >
                {(lang) => <FormatTools lang={lang()} />}
              </Show>
            </div>
          </Match>
          <Match when={face() === "pdf"}>
            <PdfTools leftOut={leftOut} />
          </Match>
          <Match when={face() === "rest"}>
            <OpenFiles alone={leftOut(LEAVE_OUT.tabs)} />
          </Match>
        </Switch>
      </div>

      <Show
        when={!writing()}
        fallback={
          <>
            {/* A build that fails while one writes still has to show. */}
            <Show when={buildState().kind === "failed"}>
              <BuildButton />
            </Show>
            <BarButton
              label={face() === "keys" ? t("Hide keyboard") : t("Close")}
              onClick={closeWriting}
            >
              <Show when={face() === "keys"} fallback={<X size={22} />}>
                <KeyboardOff size={22} />
              </Show>
            </BarButton>
          </>
        }
      >
        <Show when={face() === "rest" && !leftOut(LEAVE_OUT.page)}>
          <PageButton />
        </Show>
        <Show when={face() === "rest" && !leftOut(LEAVE_OUT.share)}>
          <BarButton
            label={isTauriAndroid() ? t("Share the PDF") : t("Export the PDF")}
            disabled={!goodPdf()}
            onClick={() =>
              inBackground(exportProject(isTauriAndroid() ? "share" : "pdf", goodPdf()))
            }
          >
            <Share2 size={22} />
          </BarButton>
        </Show>
        <Show when={!leftOut(LEAVE_OUT.result)}>
          <BuildButton />
        </Show>
        <BarButton label={t("More")} opens="more">
          <Ellipsis size={22} />
        </BarButton>
        <ViewSwitch
          words={!leftOut(LEAVE_OUT.viewWords)}
          both={!leftOut(LEAVE_OUT.bothPanes)}
          upright={props.upright}
        />
      </Show>
      <CompileButton
        word={!writing() && !leftOut(LEAVE_OUT.compileWord)}
        badge={!writing() && leftOut(LEAVE_OUT.result)}
      />
    </BarFrame>
  );
};

const ToolsButton: Component = () => {
  // Above a keyboard the symbols are there anyway, so the button is for the rest.
  const next = () =>
    tools() === "format" ? "symbols" : tools() === "symbols" || softKeyboardOpen() ? "format" : "symbols";
  return (
    <BarButton
      label={next() === "format" ? t("Formatting") : t("Symbols")}
      on={tools() !== null}
      onClick={() => setTools(next())}
    >
      <Show
        when={next() === "symbols" && tools() !== null}
        fallback={<span class="text-lg font-semibold">Aa</span>}
      >
        <Braces size={22} />
      </Show>
    </BarButton>
  );
};
