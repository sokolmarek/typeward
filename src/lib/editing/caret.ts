import type { Extension } from "@codemirror/state";
import { EditorView, drawSelection } from "@codemirror/view";

const HIDDEN_HALF = { "50%": { visibility: "hidden" } };

/**
 * CodeMirror blinks by making the layer of the carets transparent. That costs
 * WebKitGTK more than hiding the layer, in a large window twice as much.
 * Chromium is the other way round: it makes a layer transparent without the
 * page, but to hide one it computes styles for every frame. So this is for
 * Linux only.
 *
 * CodeMirror starts the blinking again by switching between its two animations
 * by name, and so do the Vim and Emacs bindings. Hence the same names here.
 */
const hidesWhileOff = EditorView.baseTheme({
  "@keyframes cm-blink": HIDDEN_HALF,
  "@keyframes cm-blink2": HIDDEN_HALF,
});

/** The selection and the carets of an editor. */
export const carets = (): Extension => [
  drawSelection(),
  document.documentElement.dataset.platform === "linux" ? hidesWhileOff : [],
];
