import Resizable from "corvu/resizable";
import { Files } from "lucide-solid";
import type { Component } from "solid-js";
import { Match, Show, Switch, createSignal, onCleanup, onMount } from "solid-js";
import { withShortcut } from "~/commands/registry";
import { EditorSidebar, type LeftTab } from "~/components/editor/EditorSidebar";
import { LogsDrawer } from "~/components/editor/LogsDrawer";
import { PaneSwitcher } from "~/components/layout/PaneSwitcher";
import { IconButton } from "~/components/primitives/IconButton";
import { installSwipeListener } from "~/lib/gestures";
import { createSidebarResize } from "~/lib/sidebar-resize";
import { createUserResize } from "~/lib/user-resize";
import {
  centerSplit,
  consolePosition,
  editorLayout,
  focusMode,
  previewDetached,
  setCenterSplit,
  setSidebarPx,
  sidebarPx,
  toggleFocusMode,
} from "~/stores/ui-store";
import {
  activePane,
  cyclePane,
  logsSheetOpen,
  touchAffordances,
} from "~/stores/viewport-store";
import { CenterPane } from "./CenterPane";
import { FilesDrawer, LogsSheet } from "./overlays";
import { PreviewPane } from "./PreviewPane";

export interface ShellProps {
  leftTab: LeftTab;
  setLeftTab: (t: LeftTab) => void;
  outlineCollapsed: boolean;
  setOutlineCollapsed: (fn: (v: boolean) => boolean) => void;
  onSelectFile: (relPath: string) => Promise<boolean>;
  onCompile: () => void;
  pdfPath: string | null;
  previewKind: "markdown" | "pdf";
  mdBaseDir: string;
  mdTheme: "dark" | "light";
}

// =================================================================
// Desktop layout — three corvu Resizable panes (existing behavior)
// =================================================================

export const DesktopLayout: Component<ShellProps> = (props) => {
  // When the preview is detached into its own window, the in-pane preview
  // collapses and the editor takes the full width (forced visible even in the
  // preview-only layout so the pane is never left blank).
  const showEditor = () => editorLayout() !== "preview" || previewDetached();
  const showPreview = () => editorLayout() !== "editor" && !previewDetached();
  const showDrawer = () => consolePosition() === "drawer";

  // The sidebar's initial width fits the full tab strip (measured by
  // EditorSidebar) so Files / Refs / SCM / Review·n / TODO·n all show without
  // clipping; the user can still drag from there. Once the user HAS dragged,
  // the persisted width (workspace.sidebarPx) wins over the content fit —
  // reactive through desiredPx, so the async settings hydrate still applies.
  const [tabsWidth, setTabsWidth] = createSignal<number | undefined>();
  // Default/floor width of the left sidebar until the user drags the handle.
  const SIDEBAR_DEFAULT_PX = 340;
  const clampSidebar = (px: number) => Math.min(440, Math.max(200, px));
  const fittedWidth = () => {
    const w = tabsWidth();
    return w ? Math.max(w + 4, SIDEBAR_DEFAULT_PX) : undefined;
  };
  const sidebarResize = createUserResize();
  const sidebar = createSidebarResize({
    minPx: 200,
    maxPx: 440,
    defaultPx: sidebarPx() ?? SIDEBAR_DEFAULT_PX,
    desiredPx: () => sidebarPx() ?? fittedWidth(),
    isDragging: sidebarResize.active,
  });
  // Mirror genuine drags into the persisted signal; anything reported while
  // the handle is not held down is an echo and must not touch settings.
  let resizableEl: HTMLDivElement | undefined;
  const onSidebarSizesChange = (next: number[]) => {
    sidebar.onSizesChange(next);
    if (!sidebarResize.active()) return;
    const w = resizableEl?.getBoundingClientRect().width ?? 0;
    if (w <= 0 || next[0] === undefined) return;
    setSidebarPx(Math.round(clampSidebar(next[0] * w)));
  };

  // Editor/preview split — one persisted fraction (workspace.centerSplit)
  // shared by the normal and focus-mode layouts, so entering/leaving focus
  // (or relaunching) no longer resets the split.
  const splitSizes = () => [centerSplit(), 1 - centerSplit()];
  const splitResize = createUserResize();
  const onSplitSizesChange = (next: number[]) => {
    if (!splitResize.active() || next[0] === undefined || next[0] <= 0) return;
    // Round so drag micro-jitter doesn't churn the debounced settings save.
    setCenterSplit(Math.round(next[0] * 1000) / 1000);
  };

  const editorPane = () => (
    <CenterPane />
  );
  const previewPane = () => (
    <PreviewPane
      previewKind={props.previewKind}
      pdfPath={props.pdfPath}
      mdBaseDir={props.mdBaseDir}
      mdTheme={props.mdTheme}
      onCompile={props.onCompile}
    />
  );

  // Focus mode strips the chrome down to source + page. A separate branch
  // (rather than conditional Resizable panels) keeps the sidebar-resize
  // size bookkeeping out of the picture entirely.
  const focusLayout = () => (
    <div class="relative flex h-full w-full overflow-hidden" data-editor-shell>
      <Switch>
        <Match when={showEditor() && showPreview()}>
          <Resizable
            orientation="horizontal"
            class="flex min-h-0 flex-1 overflow-hidden"
            sizes={splitSizes()}
            onSizesChange={onSplitSizesChange}
          >
            <Resizable.Panel minSize={0.3} class="min-w-0">
              {editorPane()}
            </Resizable.Panel>
            <Resizable.Handle
              {...splitResize.handle}
              aria-label="Resize preview"
              class="group relative w-[6px] shrink-0"
            >
              <div class="absolute inset-y-2 left-1 right-1 rounded-sm transition group-hover:bg-[linear-gradient(180deg,var(--color-accent-1),var(--color-accent-2))] group-hover:opacity-70" />
            </Resizable.Handle>
            <Resizable.Panel minSize="320px" class="min-w-0">
              {previewPane()}
            </Resizable.Panel>
          </Resizable>
        </Match>
        <Match when={showEditor()}>
          <div class="min-h-0 flex-1">{editorPane()}</div>
        </Match>
        <Match when={showPreview()}>
          <div class="min-h-0 flex-1">{previewPane()}</div>
        </Match>
      </Switch>
      <button
        type="button"
        onClick={() => toggleFocusMode()}
        title={withShortcut("Exit focus mode", "core.toggleFocusMode")}
        class="lift absolute bottom-3 right-4 z-20 flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs text-fg-3 opacity-50 hover:opacity-100"
        style={{
          background: "var(--color-popover-bg)",
          border: "1px solid var(--color-glass-stroke)",
        }}
      >
        Exit focus
      </button>
    </div>
  );

  return (
    <Show when={!focusMode()} fallback={focusLayout()}>
    <Resizable
      ref={(el: HTMLDivElement) => {
        resizableEl = el;
        sidebar.setRef(el);
      }}
      orientation="horizontal"
      class="flex h-full w-full overflow-hidden"
      data-editor-shell
      sizes={sidebar.sizes()}
      onSizesChange={onSidebarSizesChange}
    >
      {/* min-w-0 zeroes the panel's flex auto-minimum so wide tab content
          (long reference titles, search results) can't grow the pane past its
          corvu-controlled size; overflow-hidden clips the rest. */}
      <Resizable.Panel minSize="200px" maxSize="400px" class="min-w-0 overflow-hidden">
        <EditorSidebar
          tab={props.leftTab}
          setTab={props.setLeftTab}
          outlineCollapsed={props.outlineCollapsed}
          setOutlineCollapsed={props.setOutlineCollapsed}
          onSelectFile={props.onSelectFile}
          onTabsMeasured={setTabsWidth}
        />
      </Resizable.Panel>

      <Resizable.Handle
        aria-label="Resize sidebar"
        class="group relative w-[6px] shrink-0"
        {...sidebarResize.handle}
      >
        <div class="absolute inset-y-2 left-1 right-1 rounded-sm transition group-hover:bg-[linear-gradient(180deg,var(--color-accent-1),var(--color-accent-2))] group-hover:opacity-70" />
      </Resizable.Handle>

      <Resizable.Panel minSize={0.4} class="min-w-0">
        <div class="flex h-full flex-col gap-2">
          <Switch>
            <Match when={showEditor() && showPreview()}>
              <Resizable
                orientation="horizontal"
                class="flex min-h-0 flex-1 overflow-hidden"
                sizes={splitSizes()}
                onSizesChange={onSplitSizesChange}
              >
                <Resizable.Panel minSize={0.3} class="min-w-0">
                  {editorPane()}
                </Resizable.Panel>
                <Resizable.Handle
                  {...splitResize.handle}
                  aria-label="Resize preview"
                  class="group relative w-[6px] shrink-0"
                >
                  <div class="absolute inset-y-2 left-1 right-1 rounded-sm transition group-hover:bg-[linear-gradient(180deg,var(--color-accent-1),var(--color-accent-2))] group-hover:opacity-70" />
                </Resizable.Handle>
                <Resizable.Panel minSize="320px" class="min-w-0">
                  {previewPane()}
                </Resizable.Panel>
              </Resizable>
            </Match>
            <Match when={showEditor()}>
              <div class="min-h-0 flex-1">{editorPane()}</div>
            </Match>
            <Match when={showPreview()}>
              <div class="min-h-0 flex-1">{previewPane()}</div>
            </Match>
          </Switch>

          <Show when={showDrawer()}>
            <LogsDrawer />
          </Show>
        </div>
      </Resizable.Panel>
    </Resizable>
    </Show>
  );
};

// =================================================================
// Two-pane layout — 800-1023px keeps editor + preview side by side (the
// compile-check loop needs both); the sidebar becomes an overlay drawer
// =================================================================

export const TwoPaneLayout: Component<
  ShellProps & {
    filesDrawerOpen: boolean;
    setFilesDrawerOpen: (v: boolean) => void;
  }
> = (props) => {
  const showDrawer = () => consolePosition() === "drawer";

  // Same persisted fraction as DesktopLayout (workspace.centerSplit), so
  // resizing across the 1024px boundary keeps the editor/preview ratio.
  const splitSizes = () => [centerSplit(), 1 - centerSplit()];
  const splitResize = createUserResize();
  const onSplitSizesChange = (next: number[]) => {
    if (!splitResize.active() || next[0] === undefined || next[0] <= 0) return;
    setCenterSplit(Math.round(next[0] * 1000) / 1000);
  };

  const editorPane = () => (
    <CenterPane
      // In the strip row, not a floating overlay — an absolute toggle sat on
      // top of the first file tab and blocked its clicks.
      stripLeading={
        <IconButton
          label="Project files"
          touchTarget
          data-files-toggle
          onClick={() => props.setFilesDrawerOpen(true)}
        >
          <Files size={touchAffordances() ? 16 : 13} />
        </IconButton>
      }
    />
  );

  return (
    <div
      class="relative flex h-full w-full flex-col overflow-hidden"
      data-editor-shell
    >
      {/* Same modal contract as the tablet LogsSheet: while the files drawer
          is up, everything behind the scrim leaves the tab order. The strip
          toggle lives inside this wrapper so it goes inert too — it is the
          drawer's focus-restore target once inert lifts on close. */}
      <div
        class="flex min-h-0 flex-1 flex-col gap-2"
        aria-hidden={props.filesDrawerOpen}
        inert={props.filesDrawerOpen}
      >
        {/* This tier exists so editor + preview stay visible together — the
            desktop editorLayout preference deliberately doesn't collapse
            panes here. A detached preview window still collapses the in-pane
            copy (it is showing elsewhere). */}
        <Switch>
          <Match when={!previewDetached()}>
            <Resizable
              orientation="horizontal"
              class="flex min-h-0 flex-1 overflow-hidden"
              sizes={splitSizes()}
              onSizesChange={onSplitSizesChange}
            >
              <Resizable.Panel minSize={0.3} class="min-w-0">
                {editorPane()}
              </Resizable.Panel>
              <Resizable.Handle
                {...splitResize.handle}
                aria-label="Resize preview"
                class="group relative w-[6px] shrink-0"
              >
                <div class="absolute inset-y-2 left-1 right-1 rounded-sm transition group-hover:bg-[linear-gradient(180deg,var(--color-accent-1),var(--color-accent-2))] group-hover:opacity-70" />
              </Resizable.Handle>
              <Resizable.Panel minSize="320px" class="min-w-0">
                <PreviewPane
                  previewKind={props.previewKind}
                  pdfPath={props.pdfPath}
                  mdBaseDir={props.mdBaseDir}
                  mdTheme={props.mdTheme}
                  onCompile={props.onCompile}
                />
              </Resizable.Panel>
            </Resizable>
          </Match>
          <Match when={previewDetached()}>
            <div class="min-h-0 flex-1">{editorPane()}</div>
          </Match>
        </Switch>

        <Show when={showDrawer() && !focusMode()}>
          <LogsDrawer />
        </Show>

      </div>

      <FilesDrawer
        open={props.filesDrawerOpen}
        onClose={() => props.setFilesDrawerOpen(false)}
        leftTab={props.leftTab}
        setLeftTab={props.setLeftTab}
        outlineCollapsed={props.outlineCollapsed}
        setOutlineCollapsed={props.setOutlineCollapsed}
        onSelectFile={props.onSelectFile}
      />
    </div>
  );
};

// =================================================================
// Tablet layout — single pane + bottom switcher + swipe gestures
// =================================================================

export const TabletLayout: Component<ShellProps> = (props) => {
  let rootRef: HTMLDivElement | undefined;

  onMount(() => {
    if (!rootRef) return;
    const teardown = installSwipeListener(rootRef, (direction) => {
      cyclePane(direction);
    });
    onCleanup(teardown);
  });

  return (
    <div
      ref={rootRef}
      class="relative flex h-full w-full flex-col gap-2 overflow-hidden"
      data-editor-shell
    >
      <div
        class="min-h-0 flex-1 px-2"
        aria-hidden={logsSheetOpen()}
        // The LogsSheet scrim only dims this pane visually; without inert its
        // editor and buttons would stay in the tab order behind the modal
        // overlay (aria-hidden + focusable is a WCAG failure).
        inert={logsSheetOpen()}
      >
        <Switch>
          <Match when={activePane() === "sidebar"}>
            <EditorSidebar
              tab={props.leftTab}
              setTab={props.setLeftTab}
              outlineCollapsed={props.outlineCollapsed}
              setOutlineCollapsed={props.setOutlineCollapsed}
              onSelectFile={props.onSelectFile}
            />
          </Match>
          <Match when={activePane() === "editor"}>
            <CenterPane />
          </Match>
          <Match when={activePane() === "preview"}>
            <PreviewPane
              previewKind={props.previewKind}
              pdfPath={props.pdfPath}
              mdBaseDir={props.mdBaseDir}
              mdTheme={props.mdTheme}
              onCompile={props.onCompile}
            />
          </Match>
        </Switch>
      </div>

      {/* The sheet is aria-modal, so the switcher must leave the tab order
          with the pane — the focus-restore target (the logs toggle) regains
          focusability before the restore effect runs (inert lifts on close). */}
      <div inert={logsSheetOpen()} aria-hidden={logsSheetOpen()}>
        <PaneSwitcher />
      </div>
      <LogsSheet />
    </div>
  );
};
