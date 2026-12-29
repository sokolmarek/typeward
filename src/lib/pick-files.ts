import type { OpenDialogOptions } from "@tauri-apps/plugin-dialog";
import * as ipc from "~/ipc";
import { isTauriAndroid } from "~/lib/platform";

/**
 * Let the user pick files and return paths that the import commands accept; an
 * empty list means nothing was picked. Android's picker answers with addresses
 * inside other apps instead of paths, so there the backend opens the picker and
 * hands out the paths of its own copies. `kind` stands in for the filters, which
 * Android cannot apply by extension.
 */
export async function pickFiles(
  kind: ipc.PickKind,
  options: OpenDialogOptions,
): Promise<string[]> {
  if (isTauriAndroid()) return ipc.pickFiles(kind, options.multiple ?? false);
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open(options);
  if (!picked) return [];
  return Array.isArray(picked) ? picked : [picked];
}
