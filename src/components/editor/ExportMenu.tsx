import { t, tn } from "~/i18n";
import { describeIpcError } from "~/lib/errors";
import {
  FileCode,
  FileDown,
  FileType2,
  Loader2,
  MessageSquare,
  Package,
  Share2,
} from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { Show, createSignal } from "solid-js";
import { IconButton } from "~/components/primitives/IconButton";
import { installDismiss } from "~/lib/dismiss";
import {
  type ExportKind,
  type HighlightGeometry,
  exportProject,
  exporting,
  openThreads,
} from "~/lib/export-project";
import { inBackground } from "~/lib/in-background";
import { handleMenuKeydown, useMenuOpenFocus } from "~/lib/menu-nav";
import { isTauriAndroid, isTauriMobile } from "~/lib/platform";
import { project } from "~/stores/editor-store";

/**
 * Export dropdown — replaces the old Download icon. All five options are real:
 * the compiled PDF and source zip copy existing artifacts; Word/HTML shell out
 * to pandoc; "PDF + annotations" flattens open review comments into highlights
 * over the text they anchor to, carrying the comment as the note body.
 */

const MENU_WIDTH = 260;
const MENU_GAP = 8;

export const ExportMenu: Component<{
  pdfPath: string | null;
  /** The viewer's resolved highlight geometry for a thread, top-origin pt.
   *  Absent (or null per thread) leaves the lookup to Rust. */
  highlightGeometry?: HighlightGeometry;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  // One export runs at a time. Only its row shows the spinner.
  const busy = () => exporting() !== null;
  const [error, setError] = createSignal<string | null>(null);
  let rootRef: HTMLDivElement | undefined;
  installDismiss(() => rootRef, open, () => setOpen(false));
  useMenuOpenFocus(open, () => rootRef);
  const [place, setPlace] = createSignal({ left: 0, width: MENU_WIDTH });
  const onTrigger = () => {
    setError(null);
    // The preview pane cuts off what sticks out of it, and a narrow pane has no
    // room for the whole menu to the right of its button. The toolbar is as wide
    // as the pane.
    const button = rootRef?.getBoundingClientRect().left ?? 0;
    const pane = rootRef?.closest("[role=toolbar]")?.getBoundingClientRect();
    const start = (pane?.left ?? 0) + MENU_GAP;
    const end = (pane?.right ?? window.innerWidth) - MENU_GAP;
    const width = Math.min(MENU_WIDTH, end - start);
    setPlace({ left: Math.min(0, end - button - width), width });
    setOpen((v) => !v);
  };

  const run = async (kind: ExportKind) => {
    setError(null);
    try {
      if (await exportProject(kind, props.pdfPath, props.highlightGeometry)) setOpen(false);
    } catch (e) {
      setError(describeIpcError(e));
    }
  };

  const annHint = (): string => {
    if (!props.pdfPath) return t("Compile first");
    const n = openThreads().length;
    if (n === 0) return t("No open comments to place");
    return tn(
      n,
      "Highlight {n} open comment in the PDF",
      "Highlight {n} open comments in the PDF",
    );
  };

  const OptionRow: Component<{
    label: string;
    hint: string;
    icon: JSX.Element;
    disabled: boolean;
    spinning: boolean;
    onSelect: () => void;
  }> = (o) => (
    <button
      type="button"
      role="menuitem"
      tabindex={-1}
      // The row that runs keeps the focus. Pressing it again does nothing.
      disabled={o.disabled && !o.spinning}
      aria-busy={o.spinning || undefined}
      onClick={o.onSelect}
      class="flex w-full items-center gap-2.5 rounded-md p-2 text-left enabled:hover:bg-[var(--color-control-fill)] disabled:cursor-not-allowed disabled:opacity-[var(--ui-disabled-opacity)]"
    >
      <span
        class="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-fg-2"
        style={{ background: "var(--color-control-fill)" }}
      >
        <Show when={o.spinning} fallback={o.icon}>
          <Loader2 size={13} class="animate-spin" />
        </Show>
      </span>
      <div class="min-w-0 flex-1">
        <div class="text-sm font-medium text-fg-1">{o.label}</div>
        <div class="mono mt-0.5 text-[10px] text-fg-3">{o.spinning ? t("Exporting…") : o.hint}</div>
      </div>
    </button>
  );

  return (
    <div ref={rootRef} class="relative">
      {/* Inline fg-2 keeps the toolbar tint the ghost variant's text
          utilities would otherwise override. */}
      <IconButton
        label={t("Export")}
        size="lg"
        touchTarget
        onClick={onTrigger}
        aria-haspopup="menu"
        aria-expanded={open()}
        class="glass-soft enabled:hover:bg-[var(--color-control-fill-hover)]"
        style={{ color: "var(--color-fg-2)" }}
      >
        <FileDown size={16} class="opacity-80" />
      </IconButton>
      <Show when={open()}>
        <div
          role="menu"
          aria-label={t("Export as")}
          tabindex={-1}
          onKeyDown={(e) => handleMenuKeydown(e, rootRef, () => setOpen(false))}
          class="glass absolute top-full z-50 mt-1 rounded-xl"
          style={{
            width: `${place().width}px`,
            left: `${place().left}px`,
            padding: "var(--ui-pad-section)",
            background: "var(--color-popover-bg)",
          }}
        >
          <span class="label-xs mb-1 block px-1 text-fg-3">{t("Export as")}</span>
          <OptionRow
            label={t("Export PDF")}
            hint={props.pdfPath ? t("Save the compiled PDF as…") : t("Compile first")}
            icon={<FileDown size={13} />}
            disabled={!props.pdfPath || busy()}
            spinning={exporting() === "pdf"}
            onSelect={() => inBackground(run("pdf"))}
          />
          <Show when={isTauriAndroid()}>
            <OptionRow
              label={t("Share PDF")}
              hint={props.pdfPath ? t("Send a copy to another app") : t("Compile first")}
              icon={<Share2 size={13} />}
              disabled={!props.pdfPath || busy()}
              spinning={exporting() === "share"}
              onSelect={() => inBackground(run("share"))}
            />
          </Show>
          <OptionRow
            label={t("Source bundle (.zip)")}
            hint={t("Sources only; excludes build junk, .git and .typeward")}
            icon={<Package size={13} />}
            disabled={!project() || busy()}
            spinning={exporting() === "zip"}
            onSelect={() => inBackground(run("zip"))}
          />
          {/* Pandoc and annotated-PDF exports are desktop-only Rust commands
              (#[cfg(desktop)]); on mobile they don't exist, so hide the rows
              rather than surface calls that always error. */}
          <Show when={!isTauriMobile()}>
            <OptionRow
              label={t("PDF + annotations")}
              hint={annHint()}
              icon={<MessageSquare size={13} />}
              disabled={!props.pdfPath || busy() || openThreads().length === 0}
              spinning={exporting() === "annotated"}
              onSelect={() => inBackground(run("annotated"))}
            />
            <OptionRow
              label={t("Word (.docx)")}
              hint={t("Pandoc → Word; complex macros may not convert")}
              icon={<FileType2 size={13} />}
              disabled={!project() || busy()}
              spinning={exporting() === "docx"}
              onSelect={() => inBackground(run("docx"))}
            />
            <OptionRow
              label="HTML"
              hint={t("Pandoc → standalone HTML; complex macros may not convert")}
              icon={<FileCode size={13} />}
              disabled={!project() || busy()}
              spinning={exporting() === "html"}
              onSelect={() => inBackground(run("html"))}
            />
          </Show>
          <Show when={error()}>
            <div class="select-text px-2 pt-1 text-xs" style={{ color: "var(--color-err)" }}>
              {error()}
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
};
