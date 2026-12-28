import { createEffect, createRoot, on } from "solid-js";
import type { Project } from "~/adapters/types";
import { saveOpenFile } from "~/commands/actions";
import { shortcutOf } from "~/commands/registry";
import { t } from "~/i18n";
import * as ipc from "~/ipc";
import { inBackground } from "~/lib/in-background";
import { relPathWithin } from "~/lib/project-paths";
import { formatShortcutForDisplay } from "~/lib/shortcuts";
import { notifyError } from "~/lib/toast";
import { recordError } from "~/lib/telemetry";
import {
  activeFile,
  openFiles,
  pendingSave,
  project,
  type OpenFile,
} from "~/stores/editor-store";
import { editorSettings } from "~/stores/settings-store";
import { touchAffordances } from "~/stores/viewport-store";
import { autosaveHeld, queueOnFile } from "./save-queue";

/** What became of the text that could not be saved, and how to try again. */
function afterFailedSave(kept: boolean): string {
  const shortcut = shortcutOf("core.save");
  const keys = shortcut ? formatShortcutForDisplay(shortcut) : "";
  const command = t("Save and compile");
  if (kept) {
    const again = touchAffordances()
      ? t('To try now, select "Not saved" at the bottom of the screen.')
      : keys
        ? t("To try now, press {keys}.", { keys })
        : t("To try now, run {command}.", { command });
    return `${t("Typeward kept a recovery copy inside the project and tries again after your next edit.")} ${again}`;
  }
  const rescue = touchAffordances()
    ? t('Copy the text somewhere safe, or select "Not saved" at the bottom of the screen to try again.')
    : keys
      ? t("Copy the text somewhere safe, or press {keys} to try again.", { keys })
      : t("Copy the text somewhere safe, or run {command} to try again.", { command });
  return `${t("A recovery copy could not be written either, so your latest edits exist only in this window.")} ${rescue}`;
}

/**
 * Debounced autosave. After an idle delay (the `autosaveDelayMs` setting,
 * default 500ms) the active file's pending edits are flushed:
 *
 *   - `autosaveEnabled` on (default): a real save to disk via `saveOpenFile`
 *     (conflict-guarded write + cloud push + auto-compile). The dirty→clean
 *     transition then clears any crash-recovery snapshot.
 *   - off: only a crash-recovery snapshot to
 *     `<project>/.typeward/snapshots/<rel>.snap`, cleared on the next manual save.
 *
 * The snapshot is also the fallback when a real save fails, or may not happen
 * because the file changed on disk too and the user has yet to choose.
 *
 * Idempotent: a second call is a no-op. The createRoot keeps the effect alive
 * for the page's lifetime; installing twice would leak a second undisposable
 * root running duplicate writes.
 */
let _autosaveInstalled = false;

/** Save the unsaved tabs now instead of after the delay. */
export let flushAutosave: () => Promise<void> = async () => {};

export function setupAutosave(): void {
  if (_autosaveInstalled) return;
  _autosaveInstalled = true;
  createRoot(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    // Last snapshotted content per tab. A single shared string would let one
    // file's save clear the marker another was compared against, and two files
    // with identical content would skip a needed snapshot. Keyed by tab, not by
    // path: a discard deletes the snapshot, and reopening the file starts over.
    const lastSnapshotByTab = new Map<number | undefined, string>();
    type AutosaveState = {
      project: Project;
      file: OpenFile;
    };
    let prev: AutosaveState | null = null;
    // Monotonic id for effect runs; see the generation check in the effect.
    let runSeq = 0;

    const sameTab = (a: AutosaveState | null, b: AutosaveState | null): boolean =>
      !!a && !!b && a.file.tabId === b.file.tabId;

    /** Keep a recovery copy. Resolves to whether one is on disk. */
    const keepSnapshot = async (root: string, file: OpenFile): Promise<boolean> => {
      try {
        await queueOnFile(file.path, async () => {
          const current = pendingSave(root, file);
          if (!current || current.content === lastSnapshotByTab.get(file.tabId)) return;
          await ipc.writeSnapshot(root, current.relPath, current.content);
          lastSnapshotByTab.set(file.tabId, current.content);
        });
        return true;
      } catch (e) {
        recordError("autosave-snapshot", `snapshot of ${file.relPath} failed`, e);
        return false;
      }
    };

    /**
     * Flush a pending edit: a real save when autosave is on, else a snapshot.
     *
     * `OpenFile` is an immutable snapshot, so the captured state can be
     * arbitrarily old by the time a timer or an awaited flush gets to it.
     * `pendingSave` maps it to what the tab holds now, and to nothing when the
     * tab was renamed (writing the old path would resurrect the file), already
     * saved, or discarded. A tab that was simply closed, or whose project was
     * torn down, has no live buffer: flushing the captured edit is then the
     * lossless choice.
     */
    const persist = async (s: AutosaveState): Promise<void> => {
      const root = s.project.rootPath;
      const file = pendingSave(root, s.file);
      if (!file) return;
      // The effects below run again when the hold is released.
      if (autosaveHeld() && openFiles().includes(file)) return;
      if (!editorSettings().autosaveEnabled || file.diskConflict) {
        await keepSnapshot(root, file);
        return;
      }
      try {
        await saveOpenFile(s.project, file, { auto: true });
      } catch (e) {
        recordError("autosave-failed", `autosave of ${file.relPath} failed`, e);
        const kept = await keepSnapshot(root, file);
        // Once per streak, not once per idle tick. The status bar keeps saying
        // that the file is not saved in between.
        if (file.saveError) return;
        notifyError(t("Couldn't save \"{file}\"", { file: file.relPath }), afterFailedSave(kept));
      }
    };

    flushAutosave = async () => {
      const p = project();
      if (!p) return;
      await Promise.all(
        openFiles()
          .filter((f) => f.dirty && relPathWithin(p.rootPath, f.path) !== null)
          .map((file) => persist({ project: p, file })),
      );
    };

    createEffect(
      on(
        (): AutosaveState | null => {
          const f = activeFile();
          const p = project();
          // Read only to run again when saves are released.
          autosaveHeld();
          // A tab of another project is never this project's to write: its
          // text would land in the wrong folder under the same file name.
          return f && p && relPathWithin(p.rootPath, f.path) !== null
            ? { project: p, file: f }
            : null;
        },
        async (current) => {
          // A project switch sets the new project before it closes the old
          // tabs. For that moment an old tab is paired with the new project,
          // and saving the pair would write one project's text into the other.
          const mispaired =
            sameTab(prev, current) &&
            prev?.project.rootPath !== current?.project.rootPath;
          const state = mispaired ? null : current;

          // The effect body is async and Solid does not await one run before
          // starting the next, so a run that suspends on the flush below can
          // resume *after* a newer run has already armed its timer. Without
          // this generation check the stale run overwrites `timer`, orphaning
          // the newer handle: both fire, and the stale one — armed later —
          // lands last.
          const myRun = ++runSeq;
          const previous = prev;
          prev = state;

          if (timer) {
            clearTimeout(timer);
            timer = null;
            // Switching away from a dirty file mid-debounce: flush its pending
            // edit rather than dropping it, so edits in the last <500ms before a
            // tab switch survive (real save or snapshot per the setting).
            if (previous?.file.dirty && !sameTab(previous, state)) {
              await persist(previous);
            }
          }
          // A newer run took over while the flush was in flight; it owns the
          // timer and the `prev` bookkeeping from here.
          if (runSeq !== myRun) return;
          if (!state) return;

          // Clear the snapshot only on an actual dirty -> clean transition for
          // the SAME file (i.e. a real save). Merely activating an
          // already-clean file (e.g. the root file on project open) must NOT
          // delete its orphan snapshot — crash recovery still needs it.
          if (!state.file.dirty) {
            if (sameTab(previous, state) && previous?.file.dirty) {
              const { file, project: p } = state;
              try {
                await queueOnFile(file.path, () =>
                  ipc.clearSnapshot(p.rootPath, file.relPath),
                );
                lastSnapshotByTab.delete(file.tabId);
              } catch {
                /* non-Tauri / no permissions; harmless */
              }
            }
            return;
          }

          timer = setTimeout(() => {
            inBackground(persist(state));
          }, editorSettings().autosaveDelayMs);
        },
      ),
    );

    // The effect above only knows the active tab. Tabs edited and left while
    // saves were held have nobody else to save them.
    createEffect(
      on(
        autosaveHeld,
        (held) => {
          const p = project();
          if (held || !p) return;
          for (const file of openFiles()) {
            if (file.dirty && file !== activeFile()) inBackground(persist({ project: p, file }));
          }
        },
        { defer: true },
      ),
    );
  });
}
