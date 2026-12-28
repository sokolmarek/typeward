import { errorText, notifyError, notifySuccess } from "~/lib/toast";
import { lastResult, project } from "~/stores/editor-store";

const logText = (): string => lastResult()?.log ?? "";

/** Whether the last build left something to copy or to save. */
export const hasLog = (): boolean => logText().trim() !== "";

export async function copyLog(): Promise<void> {
  try {
    const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
    await writeText(logText());
    notifySuccess("Log copied");
  } catch (e) {
    notifyError("Couldn't copy the log", errorText(e));
  }
}

export async function saveLog(): Promise<void> {
  const text = logText();
  try {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const { writeFile } = await import("@tauri-apps/plugin-fs");
    const dest = await save({
      defaultPath: `${project()?.name ?? "project"}-build.log`,
      filters: [{ name: "Log file", extensions: ["log", "txt"] }],
    });
    if (dest) await writeFile(dest, new TextEncoder().encode(text));
  } catch (e) {
    notifyError("Couldn't save the log", errorText(e));
  }
}
