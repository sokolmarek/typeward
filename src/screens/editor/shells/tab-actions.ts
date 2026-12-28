import { createEffect } from "solid-js";
import { closeTabs } from "~/commands/actions";
import { t } from "~/i18n";
import { inBackground } from "~/lib/in-background";
import { activeIndex, closeFile, openFiles, setActiveIndex } from "~/stores/editor-store";
import { setTabActionIntent, tabActionIntent } from "~/stores/ui-store";

// Closing a dirty buffer silently discards it (the autosave snapshot only
// resurfaces on the next project open), so any close that drops unsaved work
// funnels through one confirm. Falls back to window.confirm when the Tauri
// dialog plugin isn't reachable (dev/webview edge cases).
const confirmDiscard = async (message: string): Promise<boolean> => {
  try {
    const { ask } = await import("@tauri-apps/plugin-dialog");
    return await ask(message, {
      title: t("Unsaved changes"),
      kind: "warning",
      okLabel: t("Discard changes"),
      cancelLabel: t("Keep open"),
    });
  } catch {
    return window.confirm(message);
  }
};

export const requestCloseFile = (index: number) => {
  const f = openFiles()[index];
  return closeTabs(
    f ? [f] : [],
    t('"{file}" has unsaved changes. Close it and discard them?', { file: f?.relPath ?? "" }),
    confirmDiscard,
  );
};

export const closeOtherTabs = (keepIndex: number) =>
  closeTabs(
    openFiles().filter((_, i) => i !== keepIndex),
    t("Some of the other tabs have unsaved changes. Close them and discard?"),
    confirmDiscard,
  );

// Walks from the highest index down so each closeFile() can't reindex a tab
// we're about to close.
export const closeSavedTabs = () => {
  const files = openFiles();
  for (let i = files.length - 1; i >= 0; i--) {
    if (!files[i].dirty) closeFile(i);
  }
};

/**
 * Answer the tab commands (palette, Mod+W, Ctrl+Tab, the File menu of macOS).
 * They arrive as one-shot intents so that a close goes through the same question
 * as the buttons. One raised while nothing was here to answer is dropped at
 * mount: honoring it minutes later would close a tab the user no longer means.
 */
export function answerTabCommands(): void {
  setTabActionIntent(null);
  createEffect(() => {
    const intent = tabActionIntent();
    if (!intent) return;
    setTabActionIntent(null);
    const count = openFiles().length;
    if (count === 0) return;
    if (intent.action === "close") {
      inBackground(requestCloseFile(activeIndex()));
    } else if (intent.action === "closeOthers") {
      inBackground(closeOtherTabs(activeIndex()));
    } else if (intent.action === "closeSaved") {
      closeSavedTabs();
    } else {
      const delta = intent.action === "next" ? 1 : -1;
      setActiveIndex((activeIndex() + delta + count) % count);
    }
  });
}
