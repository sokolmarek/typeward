import { exists } from "@tauri-apps/plugin-fs";
import { createResource, createRoot, createSignal } from "solid-js";
import { inBackground } from "~/lib/in-background";
import { project } from "~/stores/editor-store";

/**
 * Monotonic version bumped after every in-app git operation. Presence checks
 * like the editor sidebar's `.git` probe key on it so the SCM tab appears right
 * after `git init` instead of only on the next project reopen, and the branch
 * pill in the top bar keys on it so its counts follow a commit, pull or push.
 * The unified file watcher can't drive this: `.git/` churn is filtered at the
 * Rust source to avoid autosave feedback loops.
 */
const [gitStateVersion, setGitStateVersion] = createSignal(0);

export { gitStateVersion };

/**
 * Whether the open project is a git repository. `.git` can be a folder or, in a
 * worktree, a file; `exists` covers both. Without the native side there is none.
 */
const [isGitRepo, { refetch }] = createRoot(() =>
  createResource(
    () => [project()?.rootPath ?? null, gitStateVersion()] as const,
    async ([root]) => {
      if (!root) return false;
      try {
        return await exists(`${root}/.git`);
      } catch {
        return false;
      }
    },
    { initialValue: false },
  ),
);

export { isGitRepo };

/** Look again, for a repository that was made or removed outside the app. */
export const recheckGitRepo = (): void => inBackground(refetch());

export const bumpGitState = (): void => {
  setGitStateVersion((v) => v + 1);
};
