import type { UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { FolderInput } from "lucide-solid";
import type { Component } from "solid-js";
import { Show, createSignal, onCleanup, onMount } from "solid-js";
import { t, tn } from "~/i18n";
import * as ipc from "~/ipc";
import { notifyLocalPathsChanged } from "~/integrations/cloud/init";
import { describeIpcError } from "~/lib/errors";
import { recordError } from "~/lib/telemetry";
import { notifyError, notifySuccess } from "~/lib/toast";
import { activeFormattingLanguage } from "~/commands/format-actions";
import {
  canPlace,
  figuresMarkup,
  importPictures,
  insertBlock,
  reportFigures,
} from "~/lib/editing/figures";
import { inBackground } from "~/lib/in-background";
import { activeFile, project } from "~/stores/editor-store";
import { getActiveEditorView } from "~/stores/editor-view-store";

/**
 * OS drag-drop → project import. Subscribes to the webview's native drag-drop
 * events (DOM drop events never carry OS paths in Tauri), shows a full-pane
 * overlay while files hover, and copies dropped files into the active
 * project's root via the Rust `import_files_into_project` IPC — dropped paths
 * are absolute and outside the fs plugin's runtime scope, so the copy can only
 * happen there. Pictures dropped on the text go to the project's picture folder
 * and get a figure in the text. Mounted once inside EditorScreen; inert when no project is
 * open and on mobile (no OS drag-drop surface there).
 */
export const DropImport: Component = () => {
  const [hovering, setHovering] = createSignal<"files" | "figure" | null>(null);

  /** The editor under the pointer, when all of `paths` can be figures in it. */
  const editorFor = (paths: string[], at: { x: number; y: number }) => {
    const view = getActiveEditorView();
    const lang = activeFormattingLanguage();
    if (!view || !lang || paths.length === 0 || !paths.every((p) => canPlace(lang, p))) return null;
    // The position comes in pixels of the screen, not of the page.
    const [x, y] = [at.x / devicePixelRatio, at.y / devicePixelRatio];
    if (!view.scrollDOM.contains(document.elementFromPoint(x, y))) return null;
    return { view, lang, x, y };
  };

  const insertDropped = async (
    paths: string[],
    { view, lang, x, y }: NonNullable<ReturnType<typeof editorFor>>,
  ) => {
    const p = project();
    const file = activeFile();
    if (!p || !file) return;
    const created = await importPictures(p, paths);
    if (getActiveEditorView() === view && activeFile()?.path === file.path) {
      // Below the line it was dropped on, rather than in the middle of it.
      const at = view.state.doc.lineAt(view.posAtCoords({ x, y }, false)).to;
      insertBlock(view, figuresMarkup(lang, p, file.relPath, created), at, at);
    }
    await reportFigures(
      created.length === 1
        ? t("Saved {name}", { name: created[0] })
        : tn(created.length, "Saved {n} picture", "Saved {n} pictures"),
      lang,
    );
  };

  const importDropped = async (paths: string[], position: { x: number; y: number }) => {
    const p = project();
    if (!p || paths.length === 0) return;
    try {
      const editor = editorFor(paths, position);
      if (editor) {
        await insertDropped(paths, editor);
        return;
      }
      const created = await ipc.importFilesIntoProject(p.rootPath, "", paths);
      if (created.length === 0) return;
      notifyLocalPathsChanged(p.rootPath, { changed: created });
      notifySuccess(
        created.length === 1
          ? t("Added {name}", { name: created[0].split("/").pop()! })
          : tn(created.length, "Added {n} file", "Added {n} files"),
      );
    } catch (e) {
      notifyError(t("Couldn't add dropped files"), describeIpcError(e));
      recordError("drop-import", "importing dropped files failed", e);
    }
  };

  onMount(() => {
    if (!ipc.isDesktop()) return;
    // Non-Tauri contexts (tests) have no webview bridge to subscribe to.
    if (!("__TAURI_INTERNALS__" in globalThis)) return;
    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    let dragged: string[] = [];
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          if (payload.type === "enter") dragged = payload.paths;
          const figure = editorFor(dragged, payload.position) !== null;
          setHovering(project() ? (figure ? "figure" : "files") : null);
        } else if (payload.type === "leave") {
          setHovering(null);
        } else if (payload.type === "drop") {
          setHovering(null);
          inBackground(importDropped(payload.paths, payload.position));
        }
      })
      .then((fn) => {
        // The subscription resolves async — if the component already
        // unmounted, release it immediately instead of leaking the listener.
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((e) => {
        recordError("drop-import", "subscribing to drag-drop events failed", e);
      });
    onCleanup(() => {
      disposed = true;
      unlisten?.();
    });
  });

  return (
    <Show when={hovering()}>
      <div
        class="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-[var(--color-overlay-scrim)]"
        aria-hidden="true"
      >
        <div
          class="glass flex items-center gap-3 rounded-xl px-6 py-4"
          style={{ background: "var(--color-popover-bg)" }}
        >
          <FolderInput size={18} style={{ color: "var(--color-accent-1)" }} />
          <span class="text-base font-medium text-fg-1">
            {hovering() === "figure"
              ? t("Drop to insert as a figure")
              : t("Drop to add to {project}", { project: project()?.name ?? "" })}
          </span>
        </div>
      </div>
    </Show>
  );
};
