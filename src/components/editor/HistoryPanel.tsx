import { History as HistoryIcon, RotateCcw, Trash2 } from "lucide-solid";
import type { Component } from "solid-js";
import {
  For,
  Show,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  onCleanup,
} from "solid-js";
import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import { t, tn } from "~/i18n";
import { bytes, date } from "~/i18n/format";
import * as ipc from "~/ipc";
import { saveOpenFile } from "~/commands/actions";
import { notifyLocalSave } from "~/integrations/cloud/init";
import { describeIpcError } from "~/lib/errors";
import { sha256Hex } from "~/lib/hash";
import { inBackground } from "~/lib/in-background";
import { recordError } from "~/lib/telemetry";
import { notifyError, notifySuccess } from "~/lib/toast";
import { adoptDiskContent, openFiles, project } from "~/stores/editor-store";
import { DiffView, isSameText } from "./DiffView";

/**
 * Project history (the top-bar HistoryMenu popover): every recorded version
 * across the whole project, newest first, grouped under local-calendar-day
 * headers with a per-entry time and change summary. Each entry opens as a
 * read-only diff against the file's current state with a Restore action.
 * Versions are recorded on save by the Rust store (history.rs) — at most one
 * per file per five minutes — and restore always snapshots the state it
 * overwrites, so nothing here is destructive.
 */
export const HistoryPanel: Component<{
  /** Whether the comparison window is open. */
  onComparing?: (open: boolean) => void;
  /** A version is in place of the current text now. */
  onRestored?: () => void;
}> = (props) => {
  // Bumped after restore/clear so the resource refetches without a remount.
  const [historyGen, setHistoryGen] = createSignal(0);
  const [selected, setSelected] = createSignal<ipc.ProjectHistoryVersion | null>(null);
  const [busy, setBusy] = createSignal(false);
  createEffect(() => props.onComparing?.(selected() !== null));
  onCleanup(() => props.onComparing?.(false));

  const [history] = createResource(
    () => {
      const p = project();
      return p ? { root: p.rootPath, gen: historyGen() } : null;
    },
    // Reading a rejected resource throws, so a failure is part of the value.
    async (src): Promise<ipc.ProjectHistory & { error?: string }> => {
      try {
        return await ipc.historyListProject(src.root);
      } catch (e) {
        recordError("history-list", "history_list_project failed", e);
        return { versions: [], setAside: null, error: describeIpcError(e) };
      }
    },
  );
  const versions = () => history()?.versions ?? [];

  // Per-entry change summaries. The list is newest-first, so within a file
  // the next entry is the version this one replaced. The store records bytes,
  // not lines — a summary states only size facts, never a line count.
  const summaries = createMemo(() => {
    const byFile = new Map<string, ipc.ProjectHistoryVersion[]>();
    for (const v of versions()) {
      const arr = byFile.get(v.relPath);
      if (arr) arr.push(v);
      else byFile.set(v.relPath, [v]);
    }
    const out = new Map<ipc.ProjectHistoryVersion, string>();
    for (const arr of byFile.values()) {
      for (let i = 0; i < arr.length; i++) {
        out.set(
          arr[i],
          i + 1 < arr.length ? sizeDelta(arr[i].size - arr[i + 1].size) : t("first version"),
        );
      }
    }
    return out;
  });

  // Fold into day groups. The list order (newest first) is preserved, so a
  // break on the local calendar day is enough.
  const groups = createMemo(() => {
    const out: { label: string; items: ipc.ProjectHistoryVersion[] }[] = [];
    let dayKey = "";
    for (const v of versions()) {
      const day = new Date(v.ts).toDateString();
      if (day !== dayKey) {
        dayKey = day;
        out.push({ label: dayLabel(v.ts), items: [] });
      }
      out[out.length - 1].items.push(v);
    }
    return out;
  });

  /** The version's file, when it's open in a tab (buffer beats disk). */
  const openBuffer = (relPath: string) =>
    openFiles().find((f) => f.relPath === relPath);

  const [versionContent] = createResource(
    () => {
      const p = project();
      const v = selected();
      return p && v ? { root: p.rootPath, rel: v.relPath, hash: v.hash } : null;
    },
    (src) => ipc.historyReadVersion(src.root, src.rel, src.hash),
  );

  // Current state of the selected version's file — the open buffer when the
  // file has a tab, else its on-disk content (versions of files that aren't
  // open must still diff correctly).
  const [currentContent] = createResource(
    () => {
      const p = project();
      const v = selected();
      return p && v ? { root: p.rootPath, rel: v.relPath } : null;
    },
    async (src) => {
      const buf = openBuffer(src.rel);
      if (buf) return buf.content;
      try {
        return await ipc.readProjectTextFile(src.root, src.rel);
      } catch {
        // Deleted/renamed since the version was recorded — diff vs nothing.
        return "";
      }
    },
  );

  // A resource keeps its last value while the next one loads, which would show
  // one version under the name of another. `.error` first: reading an errored
  // resource re-throws, and a throw from a binding escapes to the app-shell
  // ErrorBoundary, which blanks the editor.
  const comparison = createMemo(() => {
    if (versionContent.error || versionContent.loading || currentContent.loading) return null;
    const before = versionContent();
    const after = currentContent();
    return before === undefined || after === undefined ? null : { before, after };
  });

  const restore = async (version: ipc.ProjectHistoryVersion) => {
    const p = project();
    if (!p || busy()) return;
    setBusy(true);
    try {
      // A dirty open buffer is saved first so the pre-restore state lands on
      // disk — the Rust restore then force-records exactly that state before
      // overwriting it. Files without a tab are already at their disk state.
      const buf = openBuffer(version.relPath);
      if (buf?.dirty) await saveOpenFile(p, buf);
      const restored = await ipc.historyRestore(p.rootPath, version.relPath, version.hash);
      // Store-level replace for an open tab (never a CM dispatch swap):
      // content, clean flag, and a recomputed base hash so the save conflict
      // guard doesn't misfire. The bumped adopt generation remounts the keyed
      // editor on the restored content.
      if (buf) adoptDiskContent(buf.path, restored, await sha256Hex(restored));
      // The restore wrote to disk outside the save funnel — queue the cloud
      // push like every save path, or other devices keep the pre-restore
      // content and interim remote edits mint spurious conflict sidecars.
      notifyLocalSave(p.rootPath, [version.relPath]);
      setSelected(null);
      setHistoryGen((n) => n + 1);
      notifySuccess(
        t("Version restored"),
        t(
          '"{file}" now holds the version from {when}. The replaced state was kept in history.',
          { file: version.relPath, when: formatWhen(version.ts) },
        ),
      );
      props.onRestored?.();
    } catch (e) {
      notifyError(t("Couldn't restore version"), describeIpcError(e));
      recordError("history-restore", `history_restore failed for ${version.relPath}`, e);
    } finally {
      setBusy(false);
    }
  };

  const clearHistory = async () => {
    const p = project();
    if (!p || busy()) return;
    let proceed = false;
    try {
      const { ask } = await import("@tauri-apps/plugin-dialog");
      proceed = await ask(
        t(
          'Delete every recorded version for "{project}"? Files on disk are untouched, but earlier states can no longer be restored.',
          { project: p.name },
        ),
        {
          title: t("Clear project history"),
          kind: "warning",
          okLabel: t("Clear all history"),
          cancelLabel: t("Cancel"),
        },
      );
    } catch {
      proceed = window.confirm(t("Delete every recorded version for this project?"));
    }
    if (!proceed) return;
    setBusy(true);
    try {
      await ipc.historyClear(p.rootPath);
      setHistoryGen((n) => n + 1);
    } catch (e) {
      notifyError(t("Couldn't clear history"), describeIpcError(e));
      recordError("history-clear", "history_clear failed", e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="flex h-full flex-col">
      <div class="label-xs flex h-9 flex-shrink-0 items-center justify-between px-3 text-fg-3">
        <span>{t("Project history")}</span>
        <Show when={versions().length > 0 || history()?.setAside}>
          <button
            type="button"
            title={t("Clear project history…")}
            aria-label={t("Clear project history…")}
            onClick={() => inBackground(clearHistory())}
            class="flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--color-control-fill)]"
          >
            <Trash2 class="ui-icon-menu" style={{ opacity: 0.8 }} />
          </button>
        </Show>
      </div>

      <div class="min-h-0 flex-1 overflow-auto scroll px-2 pb-2">
        <Show when={history()?.error}>
          {(message) => (
            <div role="alert" class="px-2 py-3 text-sm leading-relaxed">
              <p class="text-fg-1">{t("The recorded versions could not be loaded.")}</p>
              <p class="mt-1 text-fg-3">{message()}</p>
              <Button
                variant="secondary"
                size="sm"
                class="mt-2"
                onClick={() => setHistoryGen((n) => n + 1)}
              >
                {t("Try again")}
              </Button>
            </div>
          )}
        </Show>
        <Show when={history()?.setAside}>
          {(folder) => (
            <div class="px-2 py-3 text-sm leading-relaxed text-fg-2">
              {t(
                "An earlier list of versions was damaged, so Typeward started a new one. The older versions are kept in this folder:",
              )}
              <span class="mono mt-1 block select-text break-all text-xs text-fg-3">
                {folder()}
              </span>
            </div>
          )}
        </Show>
        <Show
          when={versions().length > 0}
          fallback={
            <Show when={history() && !history()!.error && !history()!.setAside}>
              <EmptyState text={t("No versions yet. Typeward records one automatically on save, at most one per file every five minutes.")} />
            </Show>
          }
        >
          <For each={groups()}>
            {(group) => (
              <>
                <div
                  class="label-xs sticky top-0 z-10 px-1.5 pb-1 pt-2 text-fg-3"
                  style={{ background: "var(--color-popover-bg)" }}
                >
                  {group.label}
                </div>
                <ul class="flex flex-col gap-1">
                  <For each={group.items}>
                    {(v) => (
                      <li>
                        <button
                          type="button"
                          onClick={() => setSelected(v)}
                          title={`${formatWhen(v.ts)} · ${bytes(v.size)}`}
                          class="lift glass-soft flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left hover:bg-[var(--color-control-fill)]"
                        >
                          <HistoryIcon size={12} class="flex-shrink-0 text-fg-3" />
                          <span class="min-w-0 flex-1">
                            <span class="mono block truncate text-sm text-fg-1">
                              {v.relPath}
                            </span>
                            <span class="block text-xs text-fg-3">
                              {formatTime(v.ts)} · {summaries().get(v)}
                            </span>
                          </span>
                        </button>
                      </li>
                    )}
                  </For>
                </ul>
              </>
            )}
          </For>
        </Show>
      </div>

      {/* Diff-and-restore dialog for the selected version. The diff shows the
          recorded version as the base and the file's current state as the
          target, so additions since that version read as insertions. */}
      <Dialog
        open={selected() !== null}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
        title={t("Restore this version?")}
        description={
          selected()
            ? t('"{file}" from {when} ({size}) compared against the current state.', {
                file: selected()!.relPath,
                when: formatWhen(selected()!.ts),
                size: bytes(selected()!.size),
              })
            : ""
        }
        widthClass="w-[760px]"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setSelected(null)}>
              {t("Cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={
                busy() ||
                !comparison() ||
                isSameText(comparison()!.before, comparison()!.after)
              }
              leadingIcon={<RotateCcw size={14} />}
              onClick={() => {
                const v = selected();
                if (v) inBackground(restore(v));
              }}
            >
              {t("Restore this version")}
            </Button>
          </>
        }
      >
        <Show
          when={!versionContent.error}
          fallback={
            <div class="text-sm" style={{ color: "var(--color-err)" }}>
              {describeIpcError(versionContent.error)}
            </div>
          }
        >
          <Show
            when={comparison()}
            fallback={<div class="text-sm text-fg-3">{t("Loading version…")}</div>}
          >
            {(texts) => (
              <DiffView
                before={texts().before}
                after={texts().after}
                removedLabel={t("Only in this version")}
                addedLabel={t("Only in the current text")}
              />
            )}
          </Show>
        </Show>
        <div class="mt-3 text-xs leading-relaxed text-fg-3">
          {t(
            "Restoring replaces the file on disk and in the editor. The current state is recorded in history first, so this cannot lose work.",
          )}
        </div>
      </Dialog>
    </div>
  );
};

const EmptyState: Component<{ text: string }> = (props) => (
  <div class="px-2 py-3 text-sm leading-relaxed text-fg-3">{props.text}</div>
);

function formatWhen(ms: number): string {
  const delta = Date.now() - ms;
  if (delta < 60_000) return t("just now");
  if (delta < 3_600_000) return tn(Math.floor(delta / 60_000), "{n}m ago", "{n}m ago");
  if (delta < 86_400_000) return tn(Math.floor(delta / 3_600_000), "{n}h ago", "{n}h ago");
  return date(ms, { dateStyle: "medium", timeStyle: "short" });
}

function formatTime(ms: number): string {
  return date(ms, { hour: "numeric", minute: "2-digit" });
}

function dayLabel(ms: number): string {
  const day = new Date(ms);
  const now = new Date();
  if (day.toDateString() === now.toDateString()) return t("Today");
  if (day.toDateString() === new Date(now.getTime() - 86_400_000).toDateString()) {
    return t("Yesterday");
  }
  const opts: Intl.DateTimeFormatOptions = {
    weekday: "long",
    month: "long",
    day: "numeric",
  };
  if (day.getFullYear() !== now.getFullYear()) opts.year = "numeric";
  return date(day, opts);
}

function sizeDelta(d: number): string {
  if (d === 0) return t("edited, size unchanged");
  return d > 0 ? `+${bytes(d)}` : `-${bytes(-d)}`;
}
