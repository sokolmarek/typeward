import { Facet, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { t } from "~/i18n";
import { inBackground } from "~/lib/in-background";
import { isMac } from "~/lib/shortcuts";
import { notifyInfo } from "~/lib/toast";

/**
 * Goes to where the thing at a position is defined, and says whether it knew.
 * The project index answers at once, a language server later.
 */
export type DefinitionSource = (view: EditorView, pos: number) => boolean | Promise<boolean>;

/** Asked in order of precedence until one knows. */
export const definitionSource = Facet.define<DefinitionSource>();

export async function goToDefinition(view: EditorView): Promise<void> {
  const pos = view.state.selection.main.head;
  for (const source of view.state.facet(definitionSource)) {
    if (await source(view, pos)) return;
  }
  notifyInfo(
    t("No definition found"),
    t("Nothing at the cursor has one that Typeward knows."),
  );
}

/**
 * Ctrl with a click does the same for what is under the pointer. On a Mac it is
 * Cmd, because Ctrl with a click opens the context menu there.
 */
export const definitionOnClick: Extension = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0 || !(isMac ? event.metaKey : event.ctrlKey)) return false;
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (pos === null) return false;
    const sources = view.state.facet(definitionSource);
    const ask = (i: number): boolean => {
      for (; i < sources.length; i++) {
        const known = sources[i](view, pos);
        if (known === true) return true;
        if (known !== false) {
          inBackground(known.then((late) => late || ask(i + 1)));
          return false;
        }
      }
      return false;
    };
    // Until something is known to be there, the click only moves the cursor.
    if (!ask(0)) return false;
    event.preventDefault();
    return true;
  },
});
