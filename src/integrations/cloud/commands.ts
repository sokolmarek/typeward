/**
 * What the user asks of sync. Apart from `init.ts` because these save open tabs
 * through the editor actions, which import that one.
 */

import {
  askAboutDiskConflict,
  discardOpenFile,
  saveAllDirtyFiles,
  saveOpenFile,
} from "~/commands/actions";
import { t } from "~/i18n";
import * as ipc from "~/ipc";
import type { SyncConflict } from "~/integrations/types";
import { holdAutosave, queueOnFile } from "~/lib/autosave/save-queue";
import { describeIpcError, isNotFoundError } from "~/lib/errors";
import { sha256Hex } from "~/lib/hash";
import { inBackground } from "~/lib/in-background";
import { toLF } from "~/lib/reviews/lines";
import { notifyError } from "~/lib/toast";
import {
  adoptDiskContent,
  markFileSaved,
  openFiles,
  project,
  type OpenFile,
} from "~/stores/editor-store";

import { keepsUnsavedText } from "./core";
import { runningEngine } from "./init";

/**
 * Save the open files, then fetch and send everything of the open project.
 * Resolves once all of it was tried. The sync status says how it went.
 */
export async function syncProjectNow(): Promise<void> {
  const engine = runningEngine();
  if (!engine) return;
  try {
    await saveAllDirtyFiles({ undecided: "skip" });
  } catch (e) {
    // The files that are saved can still be synced.
    notifyError(t("Some files are not saved, so they are not synced"), describeIpcError(e));
  }
  await engine.syncNow();
}

/**
 * Get the missing files back from the server, or delete them there too.
 * Resolves once the answer is taken: many files take minutes, and the sync
 * status shows how that goes.
 */
export async function answerMissingFiles(answer: "delete" | "restore"): Promise<void> {
  const engine = runningEngine();
  await engine?.answerHeldDeletions(answer);
  inBackground(engine?.syncNow());
}

/** What the user saw when choosing. Anything else needs a new choice. */
export interface ShownConflict {
  /** SHA-256 of the file at `conflict.relPath`; null when there was none. */
  hash: string | null;
  /** They were told that the tab has text found in neither version. */
  unsavedText: boolean;
}

const tabOf = (relPath: string): OpenFile | undefined =>
  openFiles().find((f) => f.relPath === relPath);

/** Whether an open tab holds text that none of `versions` has. */
export function hasUnsavedText(
  relPath: string,
  versions: (string | null | undefined)[],
): boolean {
  const tab = tabOf(relPath);
  return !!tab?.dirty && !versions.some((v) => v != null && toLF(v) === toLF(tab.content));
}

/**
 * Keep the file as it is, or replace it with the conflict copy. Afterwards the
 * tab, the disk and the server hold the same text: a tab left behind would bring
 * the discarded version back with its next save.
 */
export async function resolveCloudConflict(
  conflict: SyncConflict,
  keep: "original" | "copy",
  shown: ShownConflict,
): Promise<void> {
  const engine = runningEngine();
  const p = project();
  if (!engine || !p) throw new Error(t("Sync is not running for this project."));
  const { relPath, sidecarRelPath } = conflict;
  const release = holdAutosave();
  try {
    if (tabOf(sidecarRelPath)?.dirty) {
      throw new Error(
        t('"{file}" has unsaved changes. Save or close it, then try again.', { file: sidecarRelPath }),
      );
    }
    const settle = async (): Promise<void> => {
      const versions = await Promise.all([relPath, sidecarRelPath].map((rel) => readText(p, rel)));
      const unsaved = hasUnsavedText(relPath, versions);
      const survives = keepsUnsavedText(conflict, keep);
      if (unsaved && !survives && !shown.unsavedText) {
        throw new Error(t("The file changed in the meantime. Look at both versions, then choose again."));
      }
      await engine.resolveConflict(sidecarRelPath, keep, shown.hash);
      const copy = tabOf(sidecarRelPath);
      if (copy) await discardOpenFile(copy.path);
      await followDisk(p.rootPath, relPath, unsaved && survives);
    };
    // In line with saves of the file, so none of them lands in between.
    const tab = tabOf(relPath);
    await (tab ? queueOnFile(tab.path, settle) : settle());
    const kept = tabOf(relPath);
    if (kept?.diskConflict) askAboutDiskConflict(kept);
    else if (kept?.dirty && keepsUnsavedText(conflict, keep)) await saveOpenFile(p, kept);
  } finally {
    release();
  }
}

/** Bring the tab of a file whose conflict was just settled in line with it. */
async function followDisk(root: string, relPath: string, keepText: boolean): Promise<void> {
  const tab = tabOf(relPath);
  if (!tab) return;
  const disk = await readText({ rootPath: root }, relPath);
  if (disk === null) {
    // The deletion was accepted, so the tab has no file to belong to.
    if (!keepText) inBackground(discardOpenFile(tab.path));
    return;
  }
  const hash = await sha256Hex(disk);
  if (toLF(disk) === toLF(tab.content)) {
    markFileSaved(tab.tabId, tab.content, hash);
  } else if (keepText) {
    // The text stays unsaved, now as an edit of the version that was kept.
    markFileSaved(tab.tabId, disk, hash);
  } else {
    adoptDiskContent(tab.path, disk, hash);
    // Not awaited: it waits in the line this runs in.
    void queueOnFile(tab.path, () => ipc.clearSnapshot(root, relPath)).catch(() => {});
  }
}

/** The text of a project file, or null when there is none to compare. */
async function readText(p: { rootPath: string }, relPath: string): Promise<string | null> {
  try {
    return await ipc.readProjectTextFile(p.rootPath, relPath);
  } catch (e) {
    if (isNotFoundError(e) || !tabOf(relPath)) return null;
    throw e;
  }
}
