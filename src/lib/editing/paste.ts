import type { Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { formattingLanguageForPath } from "~/commands/format-actions";
import { t } from "~/i18n";
import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { toLF } from "~/lib/reviews/lines";
import { notifyError, notifyInfo } from "~/lib/toast";
import { activeFile, project } from "~/stores/editor-store";
import { getActiveEditorView } from "~/stores/editor-view-store";
import { cellsIn, tableMarkup } from "./cells";
import {
  canPlace,
  figuresMarkup,
  insertBlock,
  pictureName,
  reportFigures,
  savePicture,
} from "./figures";
import { projectUses } from "./project-macros";

const languageHere = () => {
  const file = activeFile();
  return file && formattingLanguageForPath(file.relPath);
};

interface Place {
  from: number;
  to: number;
}

async function insertTable(view: EditorView, rows: string[][], place: () => Place) {
  const lang = languageHere();
  if (!lang) return;
  const booktabs = lang === "latex" && (await projectUses("booktabs"));
  if (getActiveEditorView() !== view) return;
  // Only now, since the text can change while the project is read.
  const { from, to } = place();
  insertBlock(view, tableMarkup(lang, rows, { booktabs }), from, to);
}

/** Paste the cells on the clipboard as a table, for the menu and the palette. */
export async function pasteAsTable(view: EditorView): Promise<void> {
  let text: string;
  try {
    const { readText } = await import("@tauri-apps/plugin-clipboard-manager");
    text = await readText();
  } catch {
    text = "";
  }
  // Asked for by name, so a single row is enough.
  const rows = cellsIn(text, "<table>");
  if (!rows) {
    notifyInfo(t("No table cells to paste"), t("Copy some cells from a spreadsheet first."));
    return;
  }
  await insertTable(view, rows, () => view.state.selection.main);
}

async function pastePictures(view: EditorView, files: File[]): Promise<void> {
  const current = project();
  const file = activeFile();
  const lang = languageHere();
  if (!current || !file || !lang) return;
  const saved: string[] = [];
  for (const picture of files) {
    const name = pictureName(picture);
    if (!canPlace(lang, name)) {
      const kind = name.slice(name.lastIndexOf("."));
      notifyError(
        t("The picture was not added"),
        t("This file cannot show {kind} pictures. Save it as PNG first.", { kind }),
      );
      continue;
    }
    try {
      saved.push(await savePicture(current, picture));
    } catch (e) {
      notifyError(t("The picture was not added"), describeIpcError(e));
    }
  }
  if (saved.length === 0) return;
  // The text of another file may be on screen by now.
  if (getActiveEditorView() === view && activeFile()?.path === file.path) {
    const { from, to } = view.state.selection.main;
    insertBlock(view, figuresMarkup(lang, current, file.relPath, saved), from, to);
  }
  await reportFigures(t("Saved {name}", { name: saved.join(", ") }), lang);
}

/** Remembers where cells went in as plain text, to put a table there instead. */
const pastedCells = ViewPlugin.fromClass(
  class {
    place: Place | null = null;

    update(update: ViewUpdate): void {
      if (!this.place || !update.docChanged) return;
      const from = update.changes.mapPos(this.place.from, 1);
      const to = update.changes.mapPos(this.place.to, -1);
      this.place = from < to ? { from, to } : null;
    }
  },
);

function offerTable(view: EditorView, rows: string[][], text: string, from: number): void {
  const to = from + text.length;
  // Something else than the text went in, or it went to several places.
  if (view.state.sliceDoc(from, to) !== text || view.state.selection.ranges.length > 1) return;
  const plugin = view.plugin(pastedCells);
  if (!plugin) return;
  plugin.place = { from, to };
  notifyInfo(t("Pasted as plain text"), t("The clipboard holds cells of a table."), {
    label: t("Paste as table"),
    run: () => {
      if (getActiveEditorView() !== view) return;
      inBackground(insertTable(view, rows, () => {
        const { place } = plugin;
        // Replace the plain cells only while they are what was pasted.
        if (place && view.state.sliceDoc(place.from, place.to) === text) return place;
        const { head } = view.state.selection.main;
        return { from: head, to: head };
      }));
    },
  });
}

/**
 * Pictures on the clipboard become files of the project with a figure around
 * them. Cells from a spreadsheet go in as text, with the offer of a table.
 */
export function richPaste(): Extension {
  return [
    pastedCells,
    EditorView.domEventHandlers({
      paste(event, view) {
        const data = event.clipboardData;
        if (!data || !languageHere() || view.state.readOnly) return false;
        const text = toLF(data.getData("text/plain"));
        const pictures = Array.from(data.files).filter((f) => f.type.startsWith("image/"));
        // Spreadsheets and word processors add a picture of what is also text.
        if (pictures.length > 0 && !text.trim()) {
          event.preventDefault();
          inBackground(pastePictures(view, pictures));
          return true;
        }
        const rows = cellsIn(text, data.getData("text/html"));
        if (rows) {
          const { from } = view.state.selection.main;
          // Once the editor itself has put the text in.
          queueMicrotask(() => offerTable(view, rows, text, from));
        }
        return false;
      },
    }),
  ];
}
