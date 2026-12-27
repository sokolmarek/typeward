import { flushAutosave } from "~/lib/autosave";
import { flushSavedTabs } from "~/lib/open-project";
import { recordError } from "~/lib/telemetry";
import { flushPendingAiChatSaves } from "~/stores/ai-chat-store";
import { flushPendingReviewSave } from "~/stores/review-store";
import { flushSettings } from "~/stores/settings-store";

/**
 * Write everything that waits on a timer when the app leaves the screen. A
 * tablet ends apps in the background without telling them, so there is no later
 * moment to do it, unlike the close guard of a desktop window.
 */
export function installBackgroundSave(): () => void {
  const onChange = () => {
    if (document.visibilityState !== "hidden") return;
    flushSavedTabs();
    void Promise.all([
      flushAutosave(),
      flushPendingReviewSave(),
      flushPendingAiChatSaves(),
      flushSettings(),
    ]).catch((e) => recordError("background-save", "saving in the background failed", e));
  };
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}
