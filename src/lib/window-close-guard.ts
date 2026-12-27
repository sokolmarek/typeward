import { cancelActiveCompile } from "~/commands/actions";
import { flushSavedTabs } from "~/lib/open-project";
import { recordError } from "~/lib/telemetry";
import { abortActiveAiStream, flushPendingAiChatSaves } from "~/stores/ai-chat-store";
import { openFiles } from "~/stores/editor-store";
import { flushPendingReviewSave } from "~/stores/review-store";

/** Ask before closing over unsaved text. */
async function confirmClose(dirty: number): Promise<boolean> {
  const message = `Close without saving? ${dirty} ${
    dirty === 1 ? "file has" : "files have"
  } unsaved changes.`;
  try {
    const { ask } = await import("@tauri-apps/plugin-dialog");
    return await ask(message, {
      title: "Unsaved changes",
      kind: "warning",
      okLabel: "Close anyway",
      cancelLabel: "Keep editing",
    });
  } catch {
    return window.confirm(message);
  }
}

/** Write what is still waiting on a timer, and stop what would outlive the window. */
async function finishPendingWork(): Promise<void> {
  flushSavedTabs();
  abortActiveAiStream();
  try {
    await Promise.all([
      cancelActiveCompile(),
      flushPendingReviewSave(),
      flushPendingAiChatSaves(),
    ]);
  } catch (e) {
    recordError("window-close", "finishing pending work failed", e);
  }
}

/**
 * Closing a tab asks before dropping unsaved text, so closing the window has to
 * as well. Installed once for the whole app: the open project stays loaded on
 * Settings and in the library, and so does its unsaved text. Returns the cleanup.
 */
export function installWindowCloseGuard(): () => void {
  let unlisten: (() => void) | undefined;
  let disposed = false;
  void (async () => {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      unlisten = await win.onCloseRequested(async (event) => {
        event.preventDefault();
        const dirty = openFiles().filter((f) => f.dirty).length;
        if (dirty > 0 && !(await confirmClose(dirty))) return;
        await finishPendingWork();
        // destroy(), not close(): close() would come straight back here.
        void win.destroy();
      });
      // The cleanup can win the race against the listen() roundtrip.
      if (disposed) unlisten();
    } catch {
      /* non-Tauri context: no window close to guard */
    }
  })();
  return () => {
    disposed = true;
    unlisten?.();
  };
}
