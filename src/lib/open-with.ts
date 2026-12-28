import { navigateTo } from "~/commands/palette-store";
import { t } from "~/i18n";
import { importFileAsProject, importFilesIntoProject, takePendingOpen } from "~/ipc";
import { notifyLocalPathsChanged } from "~/integrations/cloud/init";
import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { isTauriAndroid } from "~/lib/platform";
import { relPathWithin } from "~/lib/project-paths";
import { project, requestOpenFile } from "~/stores/editor-store";
import { projects, refresh as refreshProjects } from "~/stores/projects-store";
import { notifyError, notifyInfo } from "~/lib/toast";

/**
 * OS "Open with Typeward" bridge, with two delivery routes (see the `open_with`
 * module in lib.rs). A cold launch — always the case for a Finder/Explorer
 * double-click, and on macOS the *only* route, since Finder opens arrive as
 * Apple Events rather than argv — hands Rust the path before this listener
 * exists, so Rust parks it and we drain it here at mount. Once drained, Rust
 * knows a listener is live and emits "open-with:path" directly (the
 * single-instance case, where the app was already running).
 *
 * Resolution is deliberately read-only: the file opens only when a library
 * project already contains it. Auto-importing the parent folder would turn
 * a double-click into a silent library mutation — scope decision.
 *
 * Android is different: the file is a copy of one in another app, so there is no
 * folder that the user could open as a project instead. There the user is asked
 * whether to import it, which also keeps another app from filling the library.
 */

const importHandedOverFile = async (path: string): Promise<void> => {
  const name = path.split("/").pop() ?? path;
  const { ask } = await import("@tauri-apps/plugin-dialog");
  const confirm = (question: string) =>
    ask(question, {
      title: t("Open with Typeward"),
      okLabel: t("Import"),
      cancelLabel: t("Cancel"),
    });
  try {
    if (/\.bib$/i.test(name)) {
      const target = project();
      if (!target) {
        notifyInfo(t("Open the project it belongs to first"), t("Then open {name} again.", { name }));
        return;
      }
      const add = t('Add a copy of {name} to the project "{project}"?', {
        name,
        project: target.name,
      });
      if (!(await confirm(add))) return;
      const [rel] = await importFilesIntoProject(target.rootPath, "", [path]);
      notifyLocalPathsChanged(target.rootPath, { changed: [rel] });
      requestOpenFile(target.rootPath, rel);
      navigateTo(`/editor?path=${encodeURIComponent(target.rootPath)}`);
      return;
    }
    const question = t(
      "Import {name} as a new project? Typeward works on its own copy, so the original file stays as it is.",
      { name },
    );
    if (!(await confirm(question))) return;
    const created = await importFileAsProject(path);
    await refreshProjects();
    navigateTo(`/editor?path=${encodeURIComponent(created.rootPath)}`);
  } catch (e) {
    notifyError(t("Couldn't import {name}", { name }), describeIpcError(e));
  }
};

const handleOpenPath = async (rawPath: string): Promise<void> => {
  const path = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!path) return;
  // The library list may not have loaded yet (first-launch emit arrives
  // right behind boot) — populate it before deciding "not a project file".
  if (projects().length === 0) {
    try {
      await refreshProjects();
    } catch {
      /* falls through to the not-found notice */
    }
  }
  for (const p of projects()) {
    const relPath = relPathWithin(p.rootPath, path);
    if (relPath === null) continue;
    // Requested first: the file then waits for the project, however long that
    // takes to open.
    requestOpenFile(p.rootPath, relPath);
    navigateTo(`/editor?path=${encodeURIComponent(p.rootPath)}`);
    return;
  }
  if (isTauriAndroid()) {
    await importHandedOverFile(path);
    return;
  }
  notifyInfo(t("Open its folder as a project first"), path);
};

/**
 * Listen for OS file-open requests. Mounted once from AppShell; returns the
 * cleanup. Same deferred-import shape as the menu bridge so a
 * non-Tauri context (tests, plain browser dev) stays a silent no-op.
 */
export function installOpenWith(): () => void {
  let unlisten: (() => void) | undefined;
  let disposed = false;
  inBackground(async () => {
    try {
      const { listen } = await import("@tauri-apps/api/event");
      unlisten = await listen<string>("open-with:path", (event) => {
        inBackground(handleOpenPath(event.payload));
      });
      if (disposed) {
        unlisten();
        unlisten = undefined;
        return;
      }
      // Listener first, then drain: taking the pending path is what tells Rust
      // a listener exists, so doing it in this order cannot drop an open that
      // arrives in between.
      const pending = await takePendingOpen();
      if (pending && !disposed) inBackground(handleOpenPath(pending));
    } catch {
      /* non-Tauri context */
    }
  });
  return () => {
    disposed = true;
    unlisten?.();
  };
}
