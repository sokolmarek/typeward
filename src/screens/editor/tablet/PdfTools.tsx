import {
  ChevronLeft,
  ChevronRight,
  ListTree,
  ScanSearch,
  TextCursorInput,
  Undo2,
} from "lucide-solid";
import type { Component } from "solid-js";
import { Show } from "solid-js";
import { syncForwardFromCursor, syncInverseFromPdfClick } from "~/commands/actions";
import { getCommand } from "~/commands/registry";
import { stepZoom } from "~/components/pdf/zoom";
import { t } from "~/i18n";
import { inBackground } from "~/lib/in-background";
import { pdfViewportTop } from "~/stores/editor-store";
import { pdfControls } from "~/stores/pdf-controls-store";
import { previewMode, setPreviewMode } from "~/stores/ui-store";
import { BarButton } from "./BarButton";
import { Sheet } from "./Sheet";
import { SheetRow } from "./SheetRow";
import { Stepper } from "./Stepper";
import { LEAVE_OUT } from "./bar-fit";
import { openPanel, showPanel, togglePanel } from "./state";

const run = (id: string) => inBackground(getCommand(id)?.run());
const hasPages = () => (pdfControls()?.pages() ?? 0) > 0;

/** An inch from the left, where the text of a page begins, and a line below the
 *  top edge, so that a line cut in half does not count. */
const IN_TEXT = { x: 72, below: 24 };
/** Go to the source of what is at the top of the PDF. */
const showPlaceInText = () => {
  const top = pdfViewportTop();
  if (top) inBackground(syncInverseFromPdfClick(top.page, IN_TEXT.x, top.y + IN_TEXT.below));
};

/** "7 / 42". Behind it is everything about the page. */
export const PageButton: Component = () => (
  <Show
    when={previewMode() !== "ai"}
    fallback={
      <BarButton label={t("Back to the PDF")} wide onClick={() => setPreviewMode("pdf")}>
        <span class="px-1 text-base font-medium">PDF</span>
      </BarButton>
    }
  >
    <Show when={hasPages()}>
      <button
        type="button"
        data-opens="page"
        aria-haspopup="dialog"
        aria-expanded={openPanel() === "page"}
        aria-label={t("Page {page} of {pages}. Page and zoom", {
          page: pdfControls()!.page(),
          pages: pdfControls()!.pages(),
        })}
        onClick={() => togglePanel("page")}
        class="mono flex h-12 flex-shrink-0 items-center whitespace-nowrap rounded-xl px-3 text-base text-fg-1 active:bg-[var(--color-control-fill-hover)]"
      >
        {pdfControls()!.page()}
        <span class="whitespace-pre text-fg-3">{` / ${pdfControls()!.pages()}`}</span>
      </button>
    </Show>
  </Show>
);

/** The middle of the bar while the PDF has the screen to itself. */
export const PdfTools: Component<{ leftOut: (step: number) => boolean }> = (props) => (
  <div data-fit class="flex min-w-0 flex-1 items-center justify-center gap-1 overflow-hidden">
    <Show when={!props.leftOut(LEAVE_OUT.pageSteps)}>
      <BarButton
        label={t("Previous page")}
        disabled={!hasPages()}
        onClick={() => run("pdf.previousPage")}
      >
        <ChevronLeft size={22} />
      </BarButton>
    </Show>
    <PageButton />
    <Show when={!props.leftOut(LEAVE_OUT.pageSteps)}>
      <BarButton label={t("Next page")} disabled={!hasPages()} onClick={() => run("pdf.nextPage")}>
        <ChevronRight size={22} />
      </BarButton>
    </Show>
    <Show when={pdfControls()?.canGoBack()}>
      <BarButton
        label={t("Back to where you were")}
        word={t("Back##to the place before a jump")}
        onClick={() => run("pdf.back")}
      >
        <Undo2 size={20} />
      </BarButton>
    </Show>
    <Show when={!props.leftOut(LEAVE_OUT.tools)}>
      <Show when={pdfControls()?.hasOutline()}>
        <BarButton
          label={t("Contents##table of contents")}
          word={t("Contents##table of contents")}
          on={pdfControls()?.outlineOpen()}
          onClick={() => run("pdf.outline")}
        >
          <ListTree size={20} />
        </BarButton>
      </Show>
      <BarButton
        label={t("Show this place in the text")}
        word={t("In text##show it there")}
        disabled={!hasPages()}
        onClick={showPlaceInText}
      >
        <TextCursorInput size={20} />
      </BarButton>
    </Show>
  </div>
);

/** Page, zoom, contents, and the way between text and PDF. Nothing is dimmed:
 *  one watches the page while changing it. */
export const PageSheet: Component = () => (
  <Sheet panel="page" label={t("Page")} class="bottom-2 right-2 w-[372px] p-2">
    <Show when={pdfControls()}>
      {(pdf) => {
        const percent = () => Math.round(pdf().scale() * 100);
        const leave = (what: () => void) => () => {
          showPanel(null);
          what();
        };
        const fit = (mode: "fit-width" | "fit-page", label: string) => (
          <button
            type="button"
            aria-pressed={pdf().zoomMode() === mode}
            onClick={() => pdf().setZoom(mode)}
            class="h-11 flex-1 rounded-[10px] text-base text-fg-1"
            classList={{ "bg-[var(--color-control-fill-hover)]": pdf().zoomMode() === mode }}
          >
            {label}
          </button>
        );
        return (
          <>
            <SheetRow
              label={t("Page")}
              value={
                <Stepper
                  label={t("Page")}
                  names={[t("Previous page"), t("Next page")]}
                  value={`${pdf().page()} / ${pdf().pages()}`}
                  atMin={pdf().page() <= 1}
                  atMax={pdf().page() >= pdf().pages()}
                  onStep={(d) => pdf().setPage(pdf().page() + d)}
                />
              }
            />
            <SheetRow
              label={t("Zoom")}
              value={
                <Stepper
                  label={t("Zoom")}
                  value={`${percent()}\u00a0%`}
                  onStep={(d) => pdf().setZoom(stepZoom(percent(), d))}
                />
              }
            />
            <div
              role="group"
              aria-label={t("Fit the page")}
              class="mx-3 my-1 flex rounded-xl bg-[var(--color-control-fill)] p-0.5"
            >
              {fit("fit-width", t("Width##fit the page to it"))}
              {fit("fit-page", t("Whole page"))}
            </div>
            <SheetRow
              icon={ScanSearch}
              label={t("Show the cursor in the PDF")}
              onSelect={leave(() => inBackground(syncForwardFromCursor()))}
            />
            <SheetRow
              icon={TextCursorInput}
              label={t("Show this place in the text")}
              onSelect={leave(showPlaceInText)}
            />
            <Show when={pdf().hasOutline()}>
              <SheetRow
                icon={ListTree}
                label={t("Contents##table of contents")}
                onSelect={leave(() => run("pdf.outline"))}
              />
            </Show>
          </>
        );
      }}
    </Show>
  </Sheet>
);
