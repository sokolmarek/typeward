import { notifyLocalPathsChanged } from "~/integrations/cloud/init";
import type { Project } from "~/adapters/types";
import { reconcileOpenFilesWithDisk } from "~/commands/actions";
import { t, tn } from "~/i18n";
import * as ipc from "~/ipc";
import { flushAutosave } from "~/lib/autosave";
import { holdAutosave, queueOnFile } from "~/lib/autosave/save-queue";
import { editOpenText } from "~/lib/editing/kept-states";
import { describeIpcError } from "~/lib/errors";
import { sha256Hex } from "~/lib/hash";
import { inBackground } from "~/lib/in-background";
import { openProjectFile } from "~/lib/open-project";
import { joinProjectPath } from "~/lib/project-paths";
import { toLF } from "~/lib/reviews/lines";
import { recordError } from "~/lib/telemetry";
import { notifyChoice, notifyError, notifySuccess } from "~/lib/toast";
import { openFiles, project, updateFileContentByPath } from "~/stores/editor-store";
import { noteProjectFilesChanged } from "~/stores/index-store";
import { dropReplaced } from "~/stores/search-store";

/** The matches of one file that are to be replaced. */
export interface Picked {
  relPath: string;
  hash: string;
  matches: ipc.SearchMatch[];
}

type Failed = ipc.ReplaceResult["failed"];

/** A replacement offers to restore files only until the next one. */
let round = 0;

/**
 * Replace one match in the editor, where it can be seen and undone. Resolves to
 * whether it was replaced.
 */
export async function replaceMatch(p: Project, picked: Picked, text: string): Promise<boolean> {
  if (!(await openProjectFile(picked.relPath))) return false;
  const failed = await changeOpenFile(p, picked, text, { reveal: true });
  if (failed) reportFailed([failed]);
  return !failed;
}

/**
 * Replace the picked matches. A file with a tab changes in its editor, as one
 * step to undo, and is saved like any other edit. Every other file changes on
 * disk, once the version history has its present text.
 */
export async function replaceMatches(p: Project, files: Picked[], text: string): Promise<void> {
  const isOpen = (f: Picked) => openFiles().some((o) => o.relPath === f.relPath);
  const open = files.filter(isOpen);
  const closed = files.filter((f) => !isOpen(f));
  const result = await changeClosedFiles(p, closed, text);
  if (!result) return;
  const { changed, failed } = result;
  for (const f of await Promise.all(open.map((file) => changeOpenFile(p, file, text)))) {
    if (f) failed.push(f);
  }
  // Autosave waits for the tab in front, and these can be behind it.
  inBackground(flushAutosave());

  const done = files.filter((f) => !failed.some((x) => x.relPath === f.relPath));
  if (failed.length > 0) reportFailed(failed);
  if (done.length > 0) reportDone(p, done, closed, changed);
}

const editsOf = (file: Picked, text: string): ipc.FileEdits["edits"] =>
  file.matches.map((m) => ({ from: m.from, to: m.to, text: toLF(m.replacement ?? text) }));

/** Resolves to null when nothing was changed, which the user has been told. */
async function changeClosedFiles(
  p: Project,
  files: Picked[],
  text: string,
): Promise<ipc.ReplaceResult | null> {
  if (files.length === 0) return { changed: [], failed: [] };
  // One of them may be opened while it is replaced.
  const release = holdAutosave();
  try {
    // The save of a tab that was closed just now may still be on its way.
    await Promise.all(
      files.map((f) => queueOnFile(joinProjectPath(p.rootPath, f.relPath), async () => {})),
    );
    const result = await ipc.replaceInProject(
      p.rootPath,
      files.map((f) => ({ relPath: f.relPath, hash: f.hash, edits: editsOf(f, text) })),
    );
    await filesChanged(p, result.changed.map((f) => f.relPath));
    for (const { relPath, hash } of result.changed) {
      const file = files.find((f) => f.relPath === relPath);
      if (file) dropReplaced(relPath, editsOf(file, text), hash);
    }
    return result;
  } catch (e) {
    recordError("replace", "replace_in_project failed", e);
    notifyError(t("Couldn't replace"), describeIpcError(e));
    return null;
  } finally {
    release();
  }
}

/** Resolves to why the file could not be changed, or to null. */
async function changeOpenFile(
  p: Project,
  file: Picked,
  text: string,
  opts?: { reveal?: boolean },
): Promise<Failed[number] | null> {
  const failed = {
    relPath: file.relPath,
    reason: t("it changed since the search. Search again first."),
  };
  const tab = openFiles().find((f) => f.relPath === file.relPath);
  if (!tab || (await sha256Hex(tab.content)) !== file.hash) return failed;
  try {
    // One by one, the usual limit applies: a version for each of them would
    // push the older ones out.
    await ipc.historyRecord(p.rootPath, file.relPath, !opts?.reveal);
  } catch (e) {
    // The editor can undo this, and a file that is not on disk has no version.
    recordError("replace", `no version of ${file.relPath} was recorded`, e);
  }
  // The user may have typed, closed the tab or left the project meanwhile.
  const now = openFiles().find((f) => f.tabId === tab.tabId);
  if (project()?.rootPath !== p.rootPath || now?.content !== tab.content) return failed;
  const edits = editsOf(file, text);
  const after = editOpenText(
    now.path,
    now.content,
    edits.map(({ from, to, text: insert }) => ({ from, to, insert })),
    opts?.reveal,
  );
  if (after === null) return failed;
  updateFileContentByPath(now.path, after);
  dropReplaced(file.relPath, edits, await sha256Hex(after));
  return null;
}

/** Tell everything that follows the files on disk. */
async function filesChanged(p: Project, relPaths: string[]): Promise<void> {
  if (relPaths.length === 0) return;
  notifyLocalPathsChanged(p.rootPath, { changed: relPaths });
  noteProjectFilesChanged();
  // One of them may have been opened in the meantime.
  await reconcileOpenFilesWithDisk(p.rootPath, relPaths);
}

const listed = (failed: Failed): string =>
  [
    ...failed
      .slice(0, 5)
      .map((f) => t('"{file}": {reason}', { file: f.relPath, reason: describeIpcError(f.reason) })),
    ...(failed.length > 5 ? [tn(failed.length - 5, "and {n} more", "and {n} more")] : []),
  ].join("\n");

const reportFailed = (failed: Failed): void =>
  notifyError(
    tn(failed.length, "A file was not changed", "{n} files were not changed"),
    listed(failed),
  );

function reportDone(
  p: Project,
  done: Picked[],
  closed: Picked[],
  changed: ipc.ReplaceResult["changed"],
): void {
  const mine = ++round;
  const matches = done.reduce((n, f) => n + f.matches.length, 0);
  const title = t("Replaced {matches} {files}", {
    matches: tn(matches, "{n} match", "{n} matches"),
    files: tn(done.length, "in {n} file", "in {n} files"),
  });
  if (changed.length === 0) {
    notifySuccess(title, t("Undo takes it back, one file at a time."));
    return;
  }
  const versions = changed.map(({ relPath, hash }) => ({
    relPath,
    after: hash,
    before: closed.find((f) => f.relPath === relPath)!.hash,
  }));
  notifyChoice(
    title,
    changed.length === done.length
      ? t("The project history has the earlier text.")
      : tn(
          changed.length,
          "Undo works in the open files. The project history has the earlier text of the other {n}.",
          "Undo works in the open files. The project history has the earlier text of the other {n}.",
        ),
    [
      {
        label:
          done.length > changed.length
            ? tn(changed.length, "Restore {n} closed file", "Restore {n} closed files")
            : tn(changed.length, "Restore {n} file", "Restore {n} files"),
        run: () => inBackground(restoreFiles(p, versions)),
      },
    ],
    () => round !== mine || project()?.rootPath !== p.rootPath,
  );
}

async function restoreFiles(
  p: Project,
  versions: { relPath: string; before: string; after: string }[],
): Promise<void> {
  round++;
  const failed: Failed = [];
  const restored: string[] = [];
  const release = holdAutosave();
  try {
    for (const { relPath, before, after } of versions) {
      try {
        const edited = openFiles().some((f) => f.relPath === relPath && f.dirty);
        const now = await ipc.readProjectTextFile(p.rootPath, relPath);
        if (edited || (await sha256Hex(now)) !== after) {
          failed.push({
            relPath,
            reason: t("it has changed again. Its versions are in the project history."),
          });
          continue;
        }
        await ipc.historyRestore(p.rootPath, relPath, before);
        restored.push(relPath);
      } catch (e) {
        recordError("replace", `restoring ${relPath} failed`, e);
        failed.push({ relPath, reason: describeIpcError(e) });
      }
    }
    await filesChanged(p, restored);
  } finally {
    release();
  }
  if (failed.length > 0) {
    notifyError(
      tn(failed.length, "A file was not restored", "{n} files were not restored"),
      listed(failed),
    );
  }
  if (restored.length > 0) {
    notifySuccess(tn(restored.length, "Restored {n} file", "Restored {n} files"));
  }
}
