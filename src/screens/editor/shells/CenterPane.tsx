import { closeHoverTooltips } from "@codemirror/view";
import type { Component, JSX } from "solid-js";
import { Show, Suspense, lazy } from "solid-js";
import { symbolsOpen } from "~/commands/palette-store";
import {
  buildEditorMenuContext,
  type EditorMenuContext,
} from "~/components/editor/context-menu/registry";
import { EditorContextMenu } from "~/components/editor/context-menu/EditorContextMenu";
import { selectForTouchMenu } from "~/components/editor/context-menu/touch-selection";
import { FormatToolbar } from "~/components/editor/FormatToolbar";
import { KeyRow } from "~/components/editor/KeyRow";
import { VisualPopover } from "~/components/editor/visual/VisualPopover";
import { createContextMenuState } from "~/components/primitives/ContextMenu";
import { ReviewComposePopover } from "~/components/reviews/ReviewComposePopover";
import { activeFile } from "~/stores/editor-store";
import { getActiveEditorView } from "~/stores/editor-view-store";
import { focusMode } from "~/stores/ui-store";
import { visualPopoverIntent } from "~/stores/visual-store";
import { softKeyboardOpen } from "~/stores/viewport-store";
import { EditorPool } from "./EditorPool";
import { StatusBar } from "./StatusBar";
import { TabStrip } from "./TabStrip";

const SymbolPalette = lazy(() =>
  import("~/components/editor/SymbolPalette").then((m) => ({ default: m.SymbolPalette })),
);

/** Center pane: file tabs, format toolbar, editor, status bar. */
export const CenterPane: Component<{
  /** Goes in front of the tabs. See TabStrip. */
  stripLeading?: JSX.Element;
  /** The text alone, for a layout that has its tabs and tools elsewhere. */
  bare?: boolean;
}> = (props) => {
  // Right-click menu over the editor surface. Only opens when the click landed
  // on CodeMirror's `.cm-content` (App.tsx no longer excludes it from native-
  // menu suppression, so a non-`.cm-content` target falls through to that
  // document-level suppressor rather than the browser menu). Items come from
  // the editor-menu action registry; the payload snapshots the editor context
  // at open time.
  const editorMenu = createContextMenuState<EditorMenuContext>();

  const onEditorContextMenu = (e: MouseEvent) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target?.closest(".cm-content")) return;
    const view = getActiveEditorView();
    const f = activeFile();
    if (!view || !f) return;
    if ((e as PointerEvent).pointerType === "touch") {
      selectForTouchMenu(view, view.posAtCoords({ x: e.clientX, y: e.clientY }));
      // There the bar has what one does with a selection.
      if (props.bare && !view.state.selection.main.empty) {
        e.preventDefault();
        return;
      }
    }
    // The menu has what the tooltip over a problem offers. Closing covers only the
    // open ones: one that is about to open stops when the pointer leaves.
    view.dispatch({ effects: closeHoverTooltips });
    view.dom.dispatchEvent(new MouseEvent("mouseleave"));
    // Keyboard-delivered contextmenu events carry no usable position — anchor
    // at the caret instead of the window corner (menu-position's element-rect
    // fallback would put it at the pane edge, far from the selection).
    const keyboardLike =
      (e.clientX === 0 && e.clientY === 0) || (e.detail === 0 && e.button !== 2);
    if (keyboardLike) {
      const caret = view.coordsAtPos(view.state.selection.main.head);
      if (caret) {
        e.preventDefault();
        editorMenu.openAt(
          new MouseEvent("contextmenu", { clientX: caret.left, clientY: caret.bottom }),
          buildEditorMenuContext(view, f.path, f.relPath),
        );
        return;
      }
    }
    const at = view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? undefined;
    editorMenu.openAt(e, buildEditorMenuContext(view, f.path, f.relPath, at));
  };

  return (
    <div
      data-pane="editor"
      class={`flex h-full flex-col overflow-hidden ${props.bare ? "" : "glass rounded-xl"}`}
    >
      <Show when={!props.bare}>
        <TabStrip leading={props.stripLeading} />

        <Show when={activeFile() && !focusMode()}>
          <FormatToolbar />
        </Show>
      </Show>

      <div
        class="min-h-0 flex-1 overflow-hidden"
        onContextMenu={onEditorContextMenu}
      >
        <EditorPool />
      </div>

      <Show when={!props.bare}>
        <Show
          when={softKeyboardOpen()}
          fallback={
            <Show when={!focusMode()}>
              <StatusBar />
            </Show>
          }
        >
          <KeyRow />
        </Show>
      </Show>

      {/* The visual-mode edit popover — the one surface where LaTeX source
          is meant to appear while visual editing. */}
      <Show when={visualPopoverIntent()}>
        <VisualPopover />
      </Show>

      {/* Compose popover for editor-anchored review comments/TODOs — gates
          itself on its own intent signal. */}
      <ReviewComposePopover />

      <Show when={symbolsOpen()}>
        <Suspense>
          <SymbolPalette />
        </Suspense>
      </Show>

      <Show when={editorMenu.menu()}>
        {(m) => (
          <EditorContextMenu
            x={m().x}
            y={m().y}
            ctx={m().payload}
            onClose={editorMenu.close}
          />
        )}
      </Show>
    </div>
  );
};
