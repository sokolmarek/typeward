import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { notifyError, notifyInfo, notifySuccess } from "~/lib/toast";
import { project } from "~/stores/editor-store";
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
    "Repository created",
    "Stage your files in the SCM tab of the sidebar, then make your first commit.",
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
      "This project already has a git repository",
      "Use it from the SCM tab of the sidebar.",
    );
    return;
  } catch (e) {
    const message = describeIpcError(e);
    if (!isNotARepository(message)) {
      notifyError("Couldn't check this project for a repository", message);
      return;
    }
  }
  try {
    await createRepository(root);
  } catch (e) {
    notifyError("Couldn't create a repository", describeIpcError(e));
  }
}
