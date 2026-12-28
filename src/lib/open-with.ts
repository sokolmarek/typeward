import { navigateTo } from "~/commands/palette-store";
import { takePendingOpen } from "~/ipc";
import { inBackground } from "~/lib/in-background";
import { relPathWithin } from "~/lib/project-paths";
import { requestOpenFile } from "~/stores/editor-store";
import { projects, refresh as refreshProjects } from "~/stores/projects-store";
import { notifyInfo } from "~/lib/toast";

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
 */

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
  notifyInfo("Open its folder as a project first", path);
};

/**
 * Listen for OS file-open requests. Mounted once from AppShell; returns the
 * cleanup. Same deferred-import shape as the menu:close-tab listener so a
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
