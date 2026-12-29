import { t } from "~/i18n";
import { exportText } from "~/ipc";
import { isTauriAndroid } from "~/lib/platform";
import { errorText, notifyError, notifySuccess } from "~/lib/toast";
import { lastResult, project } from "~/stores/editor-store";

const logText = (): string => lastResult()?.log ?? "";

/** Whether the last build left something to copy or to save. */
export const hasLog = (): boolean => logText().trim() !== "";

export async function copyLog(): Promise<void> {
  try {
    const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
    await writeText(logText());
    notifySuccess(t("Log copied"));
  } catch (e) {
    notifyError(t("Couldn't copy the log"), errorText(e));
  }
}

export async function saveLog(): Promise<void> {
  const text = logText();
  const name = `${project()?.name ?? "project"}-build.log`;
  try {
    if (isTauriAndroid()) {
      if (await exportText(text, name)) notifySuccess(t("Saved {name}", { name }));
      return;
    }
    const { save } = await import("@tauri-apps/plugin-dialog");
    const { writeFile } = await import("@tauri-apps/plugin-fs");
    const dest = await save({
      defaultPath: name,
      filters: [{ name: t("Log file"), extensions: ["log", "txt"] }],
    });
    if (dest) await writeFile(dest, new TextEncoder().encode(text));
  } catch (e) {
    notifyError(t("Couldn't save the log"), errorText(e));
  }
}
