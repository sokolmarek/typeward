import { t } from "~/i18n";
import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { notifyError } from "~/lib/toast";
import { project } from "~/stores/editor-store";

export async function copyRelPath(relPath: string): Promise<void> {
  try {
    // The Tauri clipboard plugin, not navigator.clipboard: the latter needs a
    // secure context + user-gesture and is unreliable under WebKitGTK (Linux).
    const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
    await writeText(relPath);
  } catch (e) {
    notifyError(t("Couldn't copy path"), describeIpcError(e));
  }
}

export async function revealInFileManager(relPath: string): Promise<void> {
  const p = project();
  if (!p) return;
  try {
    await ipc.revealProjectPath(p.rootPath, relPath);
  } catch (e) {
    notifyError(t("Couldn't reveal file"), describeIpcError(e));
  }
}
