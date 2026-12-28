import {
  deletePathAndCloseTabs,
  reconcileOpenFilesWithDisk,
  saveAllDirtyFiles,
  saveOpenFile,
} from "~/commands/actions";
import { notifyLocalPathsChanged } from "~/integrations/cloud/init";
import { t } from "~/i18n";
import * as ipc from "~/ipc";
import { holdAutosave } from "~/lib/autosave/save-queue";
import { describeIpcError, ipcErrorText } from "~/lib/errors";
import { notifyError, notifyInfo, notifySuccess } from "~/lib/toast";
import { closeFile, openFiles, project } from "~/stores/editor-store";
import { bumpGitState } from "~/stores/git-store";

/**
 * Whether a `git_status` failure means the folder has no repository. Anchored
 * to GitError::OpenFailed's exact wording: a broader match (any message
 * mentioning "repository") reclassified real git errors as "not a repo" and
 * offered to create one over a live repo.
 */
export const isNotARepository = (message: string): boolean =>
  /could not be opened/i.test(message);

/** Create a repository in the project folder. Rejects when git refuses. */
export async function createRepository(rootPath: string): Promise<void> {
  await ipc.gitInit(rootPath);
  bumpGitState();
  notifySuccess(
    t("Repository created"),
    t("Stage your files in the SCM tab of the sidebar, then make your first commit."),
  );
}

/**
 * The palette's way into git. The SCM tab only exists once the project is a
 * repository, so the button in that tab cannot be the only one.
 */
export async function initializeRepository(): Promise<void> {
  const root = project()?.rootPath;
  if (!root) return;
  try {
    await ipc.gitStatus(root);
    // It may have been created outside the app, after the sidebar looked.
    bumpGitState();
    notifyInfo(
      t("This project already has a git repository"),
      t("Use it from the SCM tab of the sidebar."),
    );
    return;
  } catch (e) {
    if (!isNotARepository(ipcErrorText(e))) {
      notifyError(t("Couldn't check this project for a repository"), describeIpcError(e));
      return;
    }
  }
  try {
    await createRepository(root);
  } catch (e) {
    notifyError(t("Couldn't create a repository"), describeIpcError(e));
  }
}

/**
 * Run a git command that replaces files. Git sees only the disk, so open files
 * are saved first. Until the tabs show the new text, an autosave would write the
 * old text back over it.
 */
export async function replacingFiles<T extends ipc.GitChangedFiles>(
  root: string,
  command: () => Promise<T>,
): Promise<T> {
  const release = holdAutosave();
  try {
    await saveAllDirtyFiles();
    let result: T;
    try {
      result = await command();
    } finally {
      await reconcileOpenFilesWithDisk(root);
    }
    notifyLocalPathsChanged(root, { changed: result.changed, removed: result.removed });
    return result;
  } finally {
    release();
  }
}

export async function switchBranch(root: string, branch: ipc.GitBranch): Promise<void> {
  await replacingFiles(root, async () => {
    const files = await ipc.gitBranchCheckout(root, branch.name, branch.remote);
    // The other branch still has these files, so there is nothing to ask about.
    // A tab that was typed in meanwhile stays, and is asked about.
    for (const rel of files.removed) {
      const index = openFiles().findIndex((f) => f.relPath === rel && !f.dirty);
      if (index >= 0 && project()?.rootPath === root) closeFile(index);
    }
    return files;
  });
}

/**
 * Put one file back to how `commit` has it, or with null to how it is staged or
 * was last committed. With `keep` the text that is replaced goes into Project
 * history first, and nothing is replaced when it cannot.
 */
export async function restoreFile(
  root: string,
  path: string,
  commit: string | null,
  keep: boolean,
): Promise<void> {
  const release = holdAutosave();
  try {
    await saveTab(path);
    if (keep && !(await ipc.historyRecord(root, path, true))) {
      throw new Error(
        t(
          '"{file}" was left as it is, because its current text could not be kept in Project history.',
          { file: path },
        ),
      );
    }
    try {
      await ipc.gitRestoreFile(root, path, commit);
    } finally {
      await reconcileOpenFilesWithDisk(root, [path]);
    }
    notifyLocalPathsChanged(root, { changed: [path] });
  } finally {
    release();
  }
}

/** Move a file git does not know to the trash, with what was last typed in it. */
export async function trashNewFile(path: string): Promise<void> {
  const p = project();
  if (!p) return;
  const release = holdAutosave();
  try {
    await saveTab(path);
    await deletePathAndCloseTabs(p, path);
    notifyLocalPathsChanged(p.rootPath, { removed: [path] });
  } finally {
    release();
  }
}

async function saveTab(path: string): Promise<void> {
  const p = project();
  const tab = openFiles().find((f) => f.relPath === path);
  if (p && tab?.dirty) await saveOpenFile(p, tab);
}
