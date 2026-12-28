import { cancelActiveCompile } from "~/commands/actions";
import { inBackground } from "~/lib/in-background";
import { flushSavedTabs, settleBeforeWindowCloses } from "~/lib/open-project";
import { recordError } from "~/lib/telemetry";
import { abortActiveAiStream, flushPendingAiChatSaves } from "~/stores/ai-chat-store";
import { flushPendingReviewSave } from "~/stores/review-store";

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
 * Closing the window treats unsaved text the way opening another project does:
 * save it, or ask. Installed once for the whole app: the open project stays loaded on
 * Settings and in the library, and so does its unsaved text. Returns the cleanup.
 */
export function installWindowCloseGuard(): () => void {
  let unlisten: (() => void) | undefined;
  let disposed = false;
  inBackground(async () => {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      unlisten = await win.onCloseRequested(async (event) => {
        event.preventDefault();
        if (!(await settleBeforeWindowCloses())) return;
        await finishPendingWork();
        // destroy(), not close(): close() would come straight back here.
        inBackground(win.destroy());
      });
      // The cleanup can win the race against the listen() roundtrip.
      if (disposed) unlisten();
    } catch {
      /* non-Tauri context: no window close to guard */
    }
  });
  return () => {
    disposed = true;
    unlisten?.();
  };
}
