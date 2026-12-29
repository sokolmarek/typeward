import { batch } from "solid-js";
import type { Project } from "~/adapters/types";
import {
  createAsyncGenerationGuard,
  type AsyncGenerationToken,
} from "~/lib/async-generation";
import { inBackground } from "~/lib/in-background";

/**
 * The order in which one open project gives way to the next.
 *
 * Kept free of stores and IPC (`open-project.ts` supplies those) because the
 * order is the point, and every step here has lost text or crossed two
 * projects when it ran out of turn.
 *
 * The rule that makes it safe: everything that can wait, fail or ask the user
 * happens while the old project is still whole, and the change itself is one
 * synchronous block. A click that arrives during the waiting half finds the old
 * project intact, and one that arrives later finds the new one complete. No
 * state in between exists for it to land in.
 */

/** What became of the text that was not on disk when a project was left. */
export type UnsavedOutcome = "saved" | "discarded" | "stay";

export interface ProjectSessionDeps {
  /** Look up the project at `path`. Rejects when it cannot be opened. */
  readProject: (path: string) => Promise<Project>;
  currentProject: () => Project | null;
  setProject: (p: Project | null) => void;
  hasUnsavedText: () => boolean;
  /** Save, or ask what to do with, every unsaved file of `leaving`. */
  settleUnsavedText: (
    leaving: Project,
    next: Project | null,
  ) => Promise<UnsavedOutcome>;
  /** Save what can be saved without asking. Must not reject. */
  saveUnsavedText: (leaving: Project) => Promise<void>;
  /** Give up the text the user chose not to save, for good. Synchronous. */
  discardUnsavedText: (leaving: Project) => void;
  /** Write debounced side data such as review comments. Must not reject. */
  flushSideData: () => Promise<void>;
  /** Cancel a running compile and wait for it to end. Must not reject. */
  stopCompile: () => Promise<void>;
  /**
   * Detach the language server, the watcher and the index. The detaching is
   * synchronous; the promise resolves once the processes behind it are gone.
   */
  stopBackground: () => Promise<void>;
  /** Drop the tabs and all other state that belongs to one project. */
  resetWorkspace: () => void;
  /** Load the project's files and start its background work. */
  start: (p: Project, isCurrent: () => boolean) => void;
  /** The project was open all along: take over its fresh details. */
  resume: (p: Project, isCurrent: () => boolean) => void;
}

export type OpenOutcome =
  | { status: "open"; project: Project }
  /** The user chose to stay in the project that has unsaved text. */
  | { status: "kept"; project: Project }
  | { status: "trashed" }
  | { status: "failed"; error: unknown }
  /** A newer request took over; there is nothing left to do for this one. */
  | { status: "superseded" };

export interface ProjectSession {
  open: (path: string) => Promise<OpenOutcome>;
  /**
   * Close the open project. Resolves to false when it stayed open. `ask: false`
   * is for a project that is about to be deleted: the text is saved if possible
   * (so the copy in the trash is complete) and nothing can stop the close.
   */
  close: (opts?: { ask?: boolean }) => Promise<boolean>;
}

export function createProjectSession(deps: ProjectSessionDeps): ProjectSession {
  // Two counters, because they end at different times. A request is replaced by
  // the next click. A run lasts as long as its project stays open, so coming
  // back to it must not cancel a language server that is still starting.
  const requests = createAsyncGenerationGuard();
  const runs = createAsyncGenerationGuard();
  let run: AsyncGenerationToken = runs.next();

  const leave = async (
    leaving: Project,
    next: Project | null,
    request: AsyncGenerationToken,
  ): Promise<"left" | "stay" | "superseded"> => {
    for (;;) {
      const outcome = await deps.settleUnsavedText(leaving, next);
      if (!request.isCurrent()) return "superseded";
      if (outcome === "stay") return "stay";
      await deps.flushSideData();
      if (!request.isCurrent()) return "superseded";
      await deps.stopCompile();
      if (!request.isCurrent()) return "superseded";
      if (outcome === "discarded") {
        deps.discardUnsavedText(leaving);
        return "left";
      }
      // The editor stays usable during the waits above, so there can be new
      // text by now.
      if (!deps.hasUnsavedText()) return "left";
    }
  };

  /** Must stay synchronous: see the rule at the top of the file. */
  const replaceWith = (next: Project | null): Promise<void> => {
    runs.invalidate();
    // Batched, so no effect runs between the old tabs going and the new project
    // arriving. The order inside still matters for code that reads directly.
    return batch(() => {
      const gone = deps.stopBackground();
      deps.resetWorkspace();
      deps.setProject(next);
      return gone;
    });
  };

  return {
    async open(path) {
      const request = requests.next();
      let next: Project;
      try {
        next = await deps.readProject(path);
      } catch (error) {
        return request.isCurrent()
          ? { status: "failed", error }
          : { status: "superseded" };
      }
      if (!request.isCurrent()) return { status: "superseded" };
      if (next.trashedAt != null) return { status: "trashed" };

      const current = deps.currentProject();
      if (current?.rootPath === next.rootPath) {
        deps.resume(next, run.isCurrent);
        return { status: "open", project: next };
      }
      if (current) {
        const result = await leave(current, next, request);
        if (result === "superseded") return { status: "superseded" };
        if (result === "stay") return { status: "kept", project: current };
      }
      inBackground(replaceWith(next));
      run = runs.next();
      deps.start(next, run.isCurrent);
      return { status: "open", project: next };
    },

    async close({ ask = true } = {}) {
      const request = requests.next();
      const current = deps.currentProject();
      if (!current) return true;
      if (ask) {
        if ((await leave(current, null, request)) !== "left") return false;
      } else {
        await deps.saveUnsavedText(current);
        await deps.flushSideData();
        await deps.stopCompile();
        if (!request.isCurrent()) return false;
      }
      await replaceWith(null);
      return true;
    },
  };
}
