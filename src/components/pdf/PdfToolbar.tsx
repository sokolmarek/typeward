import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Ellipsis,
  ListTree,
  Loader2,
  Play,
  Search,
  Sparkles,
  Square,
  Terminal,
  Undo2,
  ZoomIn,
} from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { For, Show, createEffect, createSignal, onCleanup, onMount, untrack } from "solid-js";
import { COMPILE_COMMAND_IDS, shortcutOf } from "~/commands/registry";
import { ExportMenu } from "~/components/editor/ExportMenu";
import { Switch } from "~/components/forms/Switch";
import type { PdfViewerProps } from "~/components/pdf/PdfViewer";
import type { PtRect } from "~/components/pdf/annotation-rects";
import type { ZoomMode } from "~/components/pdf/zoom";
import { Button } from "~/components/primitives/Button";
import { IconButton } from "~/components/primitives/IconButton";
import { KbdHint } from "~/components/primitives/KbdHint";
import { aiAssistantEnabled } from "~/integrations/ai/actions";
import { installDismiss } from "~/lib/dismiss";
import { handleListboxKeydown, useListboxOpenFocus } from "~/lib/listbox-nav";
import { usePopoverFocus } from "~/lib/popover-focus";
import { chatStreaming } from "~/stores/ai-chat-store";
import { compileEngine, editorSettings, setEditorSettings } from "~/stores/settings-store";
import { consolePosition, previewMode, setPreviewMode } from "~/stores/ui-store";
import { isTabletViewport, touchAffordances } from "~/stores/viewport-store";

const ZOOM_PRESETS = [50, 75, 100, 125, 150, 200] as const;

// Mirrors the panel-local ENGINE_LABEL in SettingsScreen's EditorPanel.
const COMPILE_ENGINE_LABEL: Record<string, string> = {
  "system-tex": "System TeX",
  tectonic: "Tectonic",
  "texlive-wasm": "Built-in pdfLaTeX",
};

/**
 * What a pane too narrow for the whole toolbar gives up, one step at a time.
 * Everything hidden from step 2 on is in the More menu instead, except the
 * labels and numbers that their own controls repeat.
 */
const STEP = {
  hints: 1,
  options: 2,
  panes: 3,
  steppers: 4,
  labels: 5,
  // A saved split can leave the pane with less than its nominal minimum.
  tight: 6,
} as const;
const LAST_STEP = STEP.tight;

export interface PdfToolbarProps {
  host: PdfViewerProps;
  loading: boolean;
  totalPages: number;
  currentPage: number;
  onPage: (page: number) => void;
  /** Gives the pages the keyboard, after a page number was entered. */
  onFocusPages: () => void;
  scale: number;
  zoomMode: ZoomMode;
  onZoom: (mode: ZoomMode) => void;
  searchOpen: boolean;
  onToggleSearch: () => void;
  hasOutline: boolean;
  outlineOpen: boolean;
  onToggleOutline: () => void;
  canGoBack: boolean;
  onBack: () => void;
  highlightGeometry: (threadId: string) => { page: number; rects: PtRect[] } | null;
}

const setAutoCompile = (v: boolean) =>
  setEditorSettings({ ...editorSettings(), autoCompile: v });
const setStopOnFirstError = (v: boolean) =>
  setEditorSettings({ ...editorSettings(), stopOnFirstError: v });
const togglePane = (pane: "console" | "ai") =>
  setPreviewMode(previewMode() === pane ? "pdf" : pane);

export const PdfToolbar: Component<PdfToolbarProps> = (props) => {
  let bar: HTMLDivElement | undefined;
  let rightGroup: HTMLDivElement | undefined;

  // Elapsed m:ss while a compile runs. A 250ms cadence keeps the second flips
  // prompt without a per-frame timer; the interval dies with the effect rerun
  // (compile settles, so compileStartedAt goes null) or unmount.
  const [elapsed, setElapsed] = createSignal("");
  createEffect(() => {
    const started = props.host.compileStartedAt;
    if (started == null) return;
    const tick = () => {
      const secs = Math.max(0, Math.floor((Date.now() - started) / 1000));
      setElapsed(`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`);
    };
    tick();
    const id = window.setInterval(tick, 250);
    onCleanup(() => window.clearInterval(id));
  });

  const pdfMode = () => previewMode() === "pdf";
  const showLogs = () => consolePosition() === "pdf-tab" && !props.host.embedded;
  const showAi = () => aiAssistantEnabled() && !props.host.embedded;
  const showOutline = () => props.hasOutline && pdfMode();

  // One Button morphs between Compile/Recompile and Stop: a <Show> swap would
  // unmount the node the keyboard user just activated, dropping focus to
  // <body> on every compile start/settle.
  const stoppable = () => Boolean(props.host.compiling && props.host.onCancelCompile);
  const compileLabel = () =>
    stoppable()
      ? "Stop"
      : props.host.compiling
        ? "Compiling…"
        : props.totalPages > 0
          ? "Recompile"
          : "Compile";
  const fileName = () => props.host.path?.split(/[\\/]/).pop() ?? "";

  // Measured rather than keyed on a width: what fits also depends on the
  // density, the font, the label of the compile button and which toggles the
  // settings show.
  const [step, setStep] = createSignal(0);
  const hiddenFrom = (at: number): JSX.CSSProperties => ({
    display: step() >= at ? "none" : undefined,
  });
  const refit = () => {
    if (!bar || !rightGroup) return;
    for (let s = 0; s <= LAST_STEP; s++) {
      setStep(s);
      // Read at every step, because the last one also narrows the padding.
      const limit =
        bar.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(bar).paddingRight);
      if (rightGroup.getBoundingClientRect().right <= limit + 0.5) return;
    }
  };
  let queued = false;
  createEffect(() => {
    // Everything that changes how much room the controls want.
    void [
      compileLabel(),
      props.host.compileStartedAt == null,
      props.loading,
      fileName(),
      String(props.totalPages).length,
      showLogs(),
      showAi(),
      showOutline(),
      props.canGoBack,
      pdfMode(),
      touchAffordances(),
      isTabletViewport(),
    ];
    if (queued) return;
    queued = true;
    // Past this effect: a signal set inside one reaches the DOM only afterwards.
    queueMicrotask(() => {
      queued = false;
      refit();
    });
  });
  onMount(() => {
    const observer = new ResizeObserver(refit);
    observer.observe(bar!);
    onCleanup(() => observer.disconnect());
  });

  // Commit the page-nav input: a number goes through onPage (which clamps
  // and holds the scroll tracker); anything else reverts. The value is
  // re-stamped either way so a no-op or clamped commit still shows the
  // canonical page. Same-page commits do nothing: scrolling to the page top
  // would yank a mid-page reading position.
  const commitPageInput = (el: HTMLInputElement) => {
    const n = Number.parseInt(el.value.trim(), 10);
    if (Number.isFinite(n) && n !== untrack(() => props.currentPage)) props.onPage(n);
    el.value = String(untrack(() => props.currentPage));
  };
  const atFirstPage = () => props.totalPages === 0 || props.currentPage <= 1;
  const atLastPage = () => props.totalPages === 0 || props.currentPage >= props.totalPages;

  // Compile-options popover (caret next to the compile button): quick access
  // to the two compile-loop settings without a Settings round-trip.
  let compileMenuRef: HTMLDivElement | undefined;
  const [compileMenuOpen, setCompileMenuOpen] = createSignal(false);
  installDismiss(() => compileMenuRef, compileMenuOpen, () => setCompileMenuOpen(false));
  usePopoverFocus(compileMenuOpen, () => compileMenuRef, (menu) => menu.querySelector("input"));

  let zoomRef: HTMLDivElement | undefined;
  const [zoomOpen, setZoomOpen] = createSignal(false);
  installDismiss(() => zoomRef, zoomOpen, () => setZoomOpen(false));
  useListboxOpenFocus(zoomOpen, () => zoomRef);
  const selectZoom = (mode: ZoomMode) => {
    props.onZoom(mode);
    setZoomOpen(false);
  };

  let outlineChosen = false;
  const moreHasItems = () =>
    (step() >= STEP.options && (!props.host.embedded || showOutline())) ||
    (step() >= STEP.panes && (showLogs() || showAi())) ||
    (step() >= STEP.steppers && pdfMode());

  return (
    // @container keeps the controls from widening the pane, which refit()
    // would otherwise take for room. Its layout containment also makes the bar
    // one atom in the stacking order, so it needs z-10 to keep the dropdowns
    // inside it above the pages, which come later in the tree.
    <div
      ref={bar}
      role="toolbar"
      aria-label="PDF preview"
      class="@container relative z-10 flex flex-shrink-0 items-center border-b border-glass-stroke"
      classList={{
        "gap-1 px-2.5": step() < STEP.tight,
        "gap-0.5 px-1": step() >= STEP.tight,
        "h-14": touchAffordances(),
        "h-[44px]": !touchAffordances(),
      }}
    >
      <Button
        variant={stoppable() ? "danger" : "primary"}
        size="compact"
        onClick={() =>
          stoppable() ? props.host.onCancelCompile?.() : props.host.onCompile?.()
        }
        loading={props.host.compiling && !props.host.onCancelCompile}
        aria-label={compileLabel()}
        leadingIcon={
          stoppable() ? (
            <Square size={12} stroke-width={2.2} />
          ) : (
            <Play size={12} stroke-width={2.2} />
          )
        }
        class={`relative flex-shrink-0 gap-2 rounded-lg pl-3 pr-2.5 font-semibold ${
          stoppable() ? "" : "glow-accent disabled:opacity-60"
        }`}
      >
        <span style={hiddenFrom(STEP.labels)}>{compileLabel()}</span>
        {/* KbdHint hides itself on tablet; the Show keeps the empty ml-1
            wrapper from leaving phantom trailing space in the button. */}
        <Show when={!stoppable() && !isTabletViewport()}>
          <span class="ml-1 inline-flex" style={hiddenFrom(STEP.hints)}>
            <KbdHint
              shortcut={shortcutOf(...COMPILE_COMMAND_IDS)}
              size="md"
              tone="dark"
            />
          </span>
        </Show>
      </Button>
      <Show when={props.host.compileStartedAt != null}>
        {/* aria-hidden: the sr-only compile live region already announces
            state; a ticking clock would just be noise. */}
        <span
          aria-hidden="true"
          class="mono ml-1 flex-shrink-0 text-xs tabular-nums text-fg-3"
          style={hiddenFrom(STEP.labels)}
        >
          {elapsed()}
        </span>
      </Show>

      <Show when={!props.host.embedded}>
        <div class="relative flex-shrink-0" ref={compileMenuRef} style={hiddenFrom(STEP.options)}>
          <IconButton
            label="Compile options"
            size="md"
            touchTarget
            onClick={() => setCompileMenuOpen((v) => !v)}
            aria-expanded={compileMenuOpen()}
          >
            <ChevronDown size={12} class="opacity-70" />
          </IconButton>
          <Show when={compileMenuOpen()}>
            <div
              class="glass absolute left-0 z-40 mt-1 w-[248px] rounded-lg p-2.5"
              style={{ background: "var(--color-popover-bg)" }}
            >
              <div class="flex flex-col gap-2.5">
                <Switch
                  label="Compile after autosave"
                  checked={editorSettings().autoCompile}
                  onChange={setAutoCompile}
                />
                <Switch
                  label="Stop on first error"
                  checked={editorSettings().stopOnFirstError}
                  onChange={setStopOnFirstError}
                />
                <div class="border-t border-glass-stroke pt-2 text-xs text-fg-3">
                  Engine:{" "}
                  <span class="text-fg-2">
                    {COMPILE_ENGINE_LABEL[compileEngine()] ?? compileEngine()}
                  </span>
                </div>
              </div>
            </div>
          </Show>
        </div>
      </Show>

      <Show when={!props.host.embedded}>
        <div class="flex-shrink-0">
          {/* A failed build may have left half a PDF at the path of the good one
              that is still on screen. */}
          <ExportMenu
            pdfPath={props.host.stale ? null : props.host.path}
            highlightGeometry={props.highlightGeometry}
          />
        </div>
      </Show>

      <Show when={showLogs()}>
        <div class="flex-shrink-0" style={hiddenFrom(STEP.panes)}>
          <ToolbarIconToggle
            active={previewMode() === "console"}
            onClick={() => togglePane("console")}
            icon={<Terminal size={16} />}
            label="Logs"
          />
        </div>
      </Show>

      <Show when={showAi()}>
        <div class="flex-shrink-0" style={hiddenFrom(STEP.panes)}>
          <ToolbarIconToggle
            active={previewMode() === "ai"}
            onClick={() => togglePane("ai")}
            icon={<Sparkles size={16} />}
            label="AI"
            activityDot={chatStreaming()}
          />
        </div>
      </Show>

      <Show when={props.loading && pdfMode()}>
        <span class="ml-1 flex flex-shrink-0 text-fg-3" role="img" aria-label="Loading the PDF" title="Loading the PDF">
          <Loader2 size={12} class="animate-spin" />
        </span>
      </Show>
      <Show when={fileName() && pdfMode()}>
        <span
          class="mono ml-1 min-w-16 truncate text-xs text-fg-3"
          style={hiddenFrom(STEP.hints)}
        >
          {fileName()}
        </span>
      </Show>

      <div
        ref={rightGroup}
        class="ml-auto flex flex-shrink-0 items-center"
        classList={{ "gap-1": step() < STEP.tight, "gap-0.5": step() >= STEP.tight }}
      >
        <Show when={pdfMode()}>
          <Show when={props.canGoBack}>
            <div style={hiddenFrom(STEP.tight)}>
              <IconButton
                label="Back to where you were"
                shortcut={shortcutOf("pdf.back") ?? "Alt+ArrowLeft"}
                size="md"
                touchTarget
                onClick={props.onBack}
              >
                <Undo2 size={14} />
              </IconButton>
            </div>
          </Show>

          <Show when={showOutline()}>
            <div style={hiddenFrom(STEP.options)}>
              <IconButton
                label="PDF outline"
                size="md"
                touchTarget
                aria-pressed={props.outlineOpen}
                onClick={props.onToggleOutline}
                style={props.outlineOpen ? PRESSED : undefined}
              >
                <ListTree size={14} />
              </IconButton>
            </div>
          </Show>

          <IconButton
            label="Find in PDF"
            shortcut={shortcutOf("pdf.find") ?? "Mod+F"}
            size="md"
            touchTarget
            disabled={props.totalPages === 0}
            aria-pressed={props.searchOpen}
            onClick={props.onToggleSearch}
            style={props.searchOpen ? PRESSED : undefined}
          >
            <Search size={14} />
          </IconButton>

          {/* Page nav */}
          <div class="glass-inset flex items-center gap-1 rounded-md p-0.5">
            <IconButton
              label="Previous page"
              size="sm"
              touchTarget
              onClick={() => props.onPage(props.currentPage - 1)}
              disabled={atFirstPage()}
              style={{ ...hiddenFrom(STEP.steppers), color: "var(--color-fg-1)" }}
            >
              <ChevronUp size={12} class="opacity-70" />
            </IconButton>
            <div
              class="mono flex items-center gap-1 text-xs"
              classList={{
                "px-3": touchAffordances(),
                "px-2": !touchAffordances() && step() < STEP.tight,
                "px-1": !touchAffordances() && step() >= STEP.tight,
              }}
            >
              <Show
                when={props.totalPages > 0}
                fallback={<span class="font-medium text-fg-1">–</span>}
              >
                <input
                  type="text"
                  inputmode="numeric"
                  aria-label="Current page"
                  value={props.currentPage}
                  onFocus={(e) => e.currentTarget.select()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.currentTarget.blur(); // blur commits
                      props.onFocusPages();
                    } else if (e.key === "Escape") {
                      e.stopPropagation();
                      e.currentTarget.value = String(props.currentPage);
                      e.currentTarget.blur();
                    }
                  }}
                  onBlur={(e) => commitPageInput(e.currentTarget)}
                  class="mono bg-transparent text-center font-medium text-fg-1 outline-none"
                  classList={{ "py-2.5": touchAffordances() }}
                  style={{
                    width: `${Math.max(2, String(props.totalPages).length)}ch`,
                  }}
                />
              </Show>
              <span class="text-fg-2" style={hiddenFrom(STEP.tight)}>
                <span class="mr-1 text-fg-4">/</span>
                {props.totalPages === 0 ? "–" : props.totalPages}
              </span>
            </div>
            <IconButton
              label="Next page"
              size="sm"
              touchTarget
              onClick={() => props.onPage(props.currentPage + 1)}
              disabled={atLastPage()}
              style={{ ...hiddenFrom(STEP.steppers), color: "var(--color-fg-1)" }}
            >
              <ChevronDown size={12} class="opacity-70" />
            </IconButton>
          </div>

          {/* Zoom */}
          <div class="relative" ref={zoomRef}>
            <button
              type="button"
              onClick={() => setZoomOpen((v) => !v)}
              aria-haspopup="listbox"
              aria-expanded={zoomOpen()}
              aria-label={`Zoom, ${Math.round(props.scale * 100)}%`}
              class="lift glass-soft flex items-center gap-1.5 rounded-md text-sm"
              classList={{
                "px-2.5": step() < STEP.tight,
                "px-2": step() >= STEP.tight,
                "h-11": touchAffordances(),
                "h-8": !touchAffordances(),
              }}
            >
              <ZoomIn size={12} class="opacity-70" />
              <span
                class="mono min-w-[42px] text-left text-fg-1"
                style={hiddenFrom(STEP.steppers)}
              >
                {Math.round(props.scale * 100)}%
              </span>
              <ChevronDown size={10} class="opacity-50" style={hiddenFrom(STEP.tight)} />
            </button>
            <Show when={zoomOpen()}>
              <div
                role="listbox"
                tabindex={-1}
                onKeyDown={(e) => handleListboxKeydown(e, zoomRef, () => setZoomOpen(false))}
                class="glass absolute right-0 z-40 mt-1 w-[140px] overflow-hidden rounded-lg py-1"
                style={{ background: "var(--color-popover-bg)" }}
              >
                <For
                  each={
                    [
                      { mode: "fit-width" as ZoomMode, label: "Fit width" },
                      { mode: "fit-page" as ZoomMode, label: "Fit page" },
                    ]
                  }
                >
                  {(opt) => (
                    <button
                      type="button"
                      role="option"
                      aria-selected={props.zoomMode === opt.mode}
                      tabindex={-1}
                      onClick={() => selectZoom(opt.mode)}
                      class={`flex h-7 w-full items-center px-3 text-left text-sm hover:bg-[var(--color-control-fill)] ${
                        props.zoomMode === opt.mode ? "text-fg-1 font-medium" : "text-fg-2"
                      }`}
                    >
                      {opt.label}
                    </button>
                  )}
                </For>
                <div class="my-1 border-t border-glass-stroke" />
                <For each={ZOOM_PRESETS}>
                  {(z) => (
                    <button
                      type="button"
                      role="option"
                      aria-selected={props.zoomMode === z}
                      tabindex={-1}
                      onClick={() => selectZoom(z)}
                      class={`flex h-7 w-full items-center px-3 text-left text-sm hover:bg-[var(--color-control-fill)] ${
                        props.zoomMode === z ? "text-fg-1 font-medium" : "text-fg-2"
                      }`}
                    >
                      {z}%
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>

        <Show when={moreHasItems()}>
          <DropdownMenu placement="bottom-end" gutter={6}>
            <DropdownMenu.Trigger
              as={IconButton}
              label="More"
              size="md"
              touchTarget
            >
              <Ellipsis size={15} />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                class="glass z-50 flex w-[224px] flex-col rounded-lg p-[5px] outline-none"
                style={{ background: "var(--color-popover-bg)" }}
                onCloseAutoFocus={() => {
                  if (!outlineChosen) return;
                  outlineChosen = false;
                  // The outline takes the focus as it opens, so it waits until
                  // the menu has handed the focus back to its button.
                  queueMicrotask(props.onToggleOutline);
                }}
              >
                <Show when={step() >= STEP.steppers && pdfMode()}>
                  <Show when={step() >= STEP.tight && props.canGoBack}>
                    <MoreItem label="Back to where you were" onSelect={props.onBack} />
                  </Show>
                  <MoreItem
                    label="Previous page"
                    disabled={atFirstPage()}
                    onSelect={() => props.onPage(props.currentPage - 1)}
                  />
                  <MoreItem
                    label="Next page"
                    disabled={atLastPage()}
                    onSelect={() => props.onPage(props.currentPage + 1)}
                  />
                  <Show when={showOutline() || showLogs() || showAi() || !props.host.embedded}>
                    <DropdownMenu.Separator class="my-1 h-px border-0 bg-glass-stroke" />
                  </Show>
                </Show>
                <Show when={showOutline()}>
                  <MoreItem
                    label="PDF outline"
                    checked={props.outlineOpen}
                    onSelect={() => {
                      outlineChosen = true;
                    }}
                  />
                </Show>
                <Show when={step() >= STEP.panes}>
                  <Show when={showLogs()}>
                    <MoreItem
                      label="Logs"
                      checked={previewMode() === "console"}
                      onSelect={() => togglePane("console")}
                    />
                  </Show>
                  <Show when={showAi()}>
                    <MoreItem
                      label="AI"
                      checked={previewMode() === "ai"}
                      onSelect={() => togglePane("ai")}
                    />
                  </Show>
                </Show>
                <Show when={!props.host.embedded}>
                  <Show when={showOutline() || (step() >= STEP.panes && (showLogs() || showAi()))}>
                    <DropdownMenu.Separator class="my-1 h-px border-0 bg-glass-stroke" />
                  </Show>
                  <MoreItem
                    label="Compile after autosave"
                    checked={editorSettings().autoCompile}
                    onSelect={() => setAutoCompile(!editorSettings().autoCompile)}
                  />
                  <MoreItem
                    label="Stop on first error"
                    checked={editorSettings().stopOnFirstError}
                    onSelect={() => setStopOnFirstError(!editorSettings().stopOnFirstError)}
                  />
                </Show>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu>
        </Show>
      </div>
    </div>
  );
};

const PRESSED: JSX.CSSProperties = {
  color: "var(--color-fg-1)",
  background: "color-mix(in srgb, var(--color-accent-1) 18%, transparent)",
};

/** A row of the More menu; with `checked` it is a toggle. */
const MoreItem: Component<{
  label: string;
  checked?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}> = (props) => {
  const row =
    "flex w-full cursor-default items-center gap-2.5 rounded-md px-2 text-left text-sm text-fg-2 outline-none data-[highlighted]:bg-[var(--color-control-fill)] data-[highlighted]:text-fg-1 data-[disabled]:opacity-50";
  const size = () => ({
    height: touchAffordances() ? "44px" : "var(--ui-row-sm)",
  });
  return (
    <Show
      when={props.checked !== undefined}
      fallback={
        <DropdownMenu.Item
          class={row}
          style={size()}
          disabled={props.disabled}
          onSelect={props.onSelect}
        >
          <span class="flex-1 pl-[23px]">{props.label}</span>
        </DropdownMenu.Item>
      }
    >
      <DropdownMenu.CheckboxItem
        class={row}
        style={size()}
        checked={props.checked}
        disabled={props.disabled}
        onChange={() => props.onSelect()}
        closeOnSelect
      >
        <span class="flex w-[13px] flex-shrink-0 justify-center">
          <DropdownMenu.ItemIndicator>
            <Check size={13} />
          </DropdownMenu.ItemIndicator>
        </span>
        <span class="flex-1">{props.label}</span>
      </DropdownMenu.CheckboxItem>
    </Show>
  );
};

/**
 * Square icon-only toggle for the PDF toolbar (Logs/Console, AI). 36px
 * hit target (44px on coarse pointers via touchTarget); the icon scales with
 * `--ui-icon-chrome` density (20px Cozy).
 * The IconButton tooltip carries the label. Colors ride inline style: the
 * active/inactive fg must beat the ghost variant's text utilities, and the
 * active accent wash must beat glass-soft.
 */
const ToolbarIconToggle: Component<{
  active: boolean;
  onClick: () => void;
  icon: JSX.Element;
  label: string;
  /** Subtle corner dot — e.g. an AI stream running behind another pane. */
  activityDot?: boolean;
}> = (props) => (
  <IconButton
    label={props.label}
    size="lg"
    touchTarget
    onClick={props.onClick}
    aria-pressed={props.active}
    class={`relative ${
      props.active ? "" : "glass-soft enabled:hover:bg-[var(--color-control-fill-hover)]"
    }`}
    style={
      props.active
        ? {
            color: "var(--color-fg-1)",
            background: "color-mix(in srgb, var(--color-accent-1) 18%, transparent)",
            border: "1px solid color-mix(in srgb, var(--color-accent-1) 45%, transparent)",
          }
        : { color: "var(--color-fg-2)" }
    }
  >
    {props.icon}
    <Show when={props.activityDot}>
      <span
        class="absolute right-1 top-1 h-1.5 w-1.5 animate-pulse rounded-full"
        style={{ background: "var(--color-accent-1)" }}
      />
    </Show>
  </IconButton>
);

