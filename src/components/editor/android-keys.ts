import type { Extension } from "@codemirror/state";
import { ViewPlugin } from "@codemirror/view";
import { isTauriAndroid } from "~/lib/platform";

/**
 * On Android, CodeMirror holds Enter and Backspace back and then repeats them
 * without their modifiers, so Ctrl+Enter also typed a line break. It takes a
 * key it repeated itself (`synthetic`) as it is, so a key that comes with a
 * modifier is marked as one. The marking has to happen before CodeMirror's own
 * listener on the same element, hence the capture phase.
 */
export const androidModifierKeys: Extension = isTauriAndroid()
  ? ViewPlugin.define((view) => {
      const onKeyDown = (e: KeyboardEvent) => {
        // Not Shift: on-screen keyboards report it for automatic capitals.
        if (e.ctrlKey || e.altKey || e.metaKey) {
          (e as KeyboardEvent & { synthetic?: boolean }).synthetic = true;
        }
      };
      view.contentDOM.addEventListener("keydown", onKeyDown, true);
      return {
        destroy: () => view.contentDOM.removeEventListener("keydown", onKeyDown, true),
      };
    })
  : [];
