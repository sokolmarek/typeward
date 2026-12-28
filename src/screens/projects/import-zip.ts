import type { Project } from "~/adapters/types";
import { t, tr } from "~/i18n";
import * as ipc from "~/ipc";
import { pickFiles } from "~/lib/pick-files";
import { SETTINGS_NOT_LOADED, projectsRoot } from "~/stores/settings-store";

/** Import the zip file the user picks; null when none was picked. */
export async function pickZipProject(
  title: string,
  onPicked?: () => void,
): Promise<Project | null> {
  const [picked] = await pickFiles("zip", {
    title,
    filters: [{ name: t("Zip"), extensions: ["zip"] }],
    multiple: false,
  });
  if (!picked) return null;
  const root = projectsRoot();
  if (!root) throw new Error(tr(SETTINGS_NOT_LOADED));
  onPicked?.();
  return ipc.overleafImportZip(picked, root, inferNameFromPath(picked));
}

function inferNameFromPath(absPath: string): string {
  const trimmed = absPath.replace(/[\\/]+$/, "");
  const lastSep = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const base = lastSep >= 0 ? trimmed.slice(lastSep + 1) : trimmed;
  return base.replace(/\.zip$/i, "");
}
