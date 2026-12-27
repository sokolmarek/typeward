/**
 * Conflict resolver. Lists every file that changed on both sides, says whose
 * version is where, and offers to keep one of them or to open both as tabs.
 *
 * What each button does and says comes from `conflict-view.ts`; the engine
 * carries it out, drops the conflict from its list and queues the upload.
 */

import { AlertTriangle, FileText } from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show, createMemo, createResource, createSignal } from "solid-js";

import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import { allSyncStatuses } from "~/integrations/cloud/core";
import { readLocalFile } from "~/integrations/cloud/core/local-files";
import { resolveCloudConflict } from "~/integrations/cloud/init";
import type { SyncConflict } from "~/integrations/types";
import { describeIpcError } from "~/lib/errors";
import { recordError } from "~/lib/telemetry";
import { activateFileByRelPath, openFile, project } from "~/stores/editor-store";

import {
  decodeText,
  describeConflict,
  type ConflictChoice,
  type ConflictState,
} from "./conflict-view";

interface ConflictResolverDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export const ConflictResolverDialog: Component<ConflictResolverDialogProps> = (props) => {
  const [actionError, setActionError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  // A failed attempt often means that the files are not what was shown.
  const [failures, setFailures] = createSignal(0);

  const conflicts = createMemo(() => [...allSyncStatuses().values()].flatMap((s) => s.conflicts));

  const run = async (conflict: SyncConflict, action: () => Promise<void>) => {
    setBusy(true);
    setActionError(null);
    try {
      await action();
    } catch (e) {
      recordError("cloud-conflict", `resolving ${conflict.relPath} failed`, e);
      setActionError(
        `Couldn't resolve the conflict in "${conflict.relPath}": ${describeIpcError(e)}`,
      );
      setFailures((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };

  const choose = (conflict: SyncConflict, choice: ConflictChoice, shownHash: string | null) =>
    run(conflict, async () => {
      if (choice.confirm && !(await confirmChoice(choice.label, choice.confirm))) return;
      await resolveCloudConflict(conflict, choice.keep, shownHash);
    });

  const openBoth = (conflict: SyncConflict) =>
    run(conflict, async () => {
      const root = project()?.rootPath;
      if (!root) return;
      // Read both before opening either. A failed read must not become an empty
      // tab: it has no base hash to check, so saving it would replace the real
      // file with nothing.
      const tabs = [];
      for (const relPath of [conflict.relPath, conflict.sidecarRelPath]) {
        const path = joinAbs(root, relPath);
        const file = await readLocalFile(path);
        const content = file && decodeText(file.bytes);
        if (!file || content === null) throw new Error(`"${relPath}" could not be read as text.`);
        tabs.push({ path, relPath, content, dirty: false, baseHash: file.hash });
      }
      for (const tab of tabs) if (!activateFileByRelPath(tab.relPath)) openFile(tab);
      props.onOpenChange(false);
    });

  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={`Resolve sync conflicts (${conflicts().length})`}
      description="These files changed both here and on the server. Keep one version, or open both to merge by hand."
      widthClass="w-[640px]"
      footer={
        <Button variant="ghost" onClick={() => props.onOpenChange(false)}>
          Close
        </Button>
      }
    >
      <Show when={actionError()}>
        <div
          role="alert"
          class="mb-2 select-text rounded-md border border-[var(--color-err)]/40 bg-[var(--color-err)]/10 px-3 py-2 text-sm text-[var(--color-err)]"
        >
          {actionError()}
        </div>
      </Show>
      <Show
        when={conflicts().length > 0}
        fallback={
          <div class="flex flex-col items-center gap-2 py-8 text-center text-fg-2">
            <AlertTriangle class="ui-icon-menu text-fg-3/60" />
            <div>No outstanding conflicts.</div>
          </div>
        }
      >
        <div class="flex flex-col gap-2">
          <For each={conflicts()}>
            {(conflict) => (
              <ConflictRow
                conflict={conflict}
                busy={busy()}
                failures={failures()}
                onChoose={(choice, shownHash) => void choose(conflict, choice, shownHash)}
                onOpenBoth={() => void openBoth(conflict)}
              />
            )}
          </For>
        </div>
      </Show>
    </Dialog>
  );
};

interface ConflictRowProps {
  conflict: SyncConflict;
  busy: boolean;
  /** Reads both versions again whenever this changes. */
  failures: number;
  onChoose: (choice: ConflictChoice, shownHash: string | null) => void;
  onOpenBoth: () => void;
}

const ConflictRow: Component<ConflictRowProps> = (props) => {
  // A file held by another program cannot be judged, and guessing would offer
  // to delete the wrong version: show no choices until it can be read.
  const [state, { refetch }] = createResource<ConflictState | "loading" | "unreadable", number>(
    () => props.failures,
    () =>
      loadState(props.conflict).catch((e) => {
        recordError("cloud-conflict", `reading ${props.conflict.relPath} failed`, e);
        return "unreadable" as const;
      }),
    { initialValue: "loading" },
  );
  const loaded = () => {
    const s = state();
    return typeof s === "string" ? undefined : s;
  };
  const view = createMemo(() => {
    const s = loaded();
    return s && describeConflict(s);
  });

  return (
    <div class="glass-inset flex flex-col gap-2 rounded-md px-3 py-2.5">
      <div class="flex items-center gap-2">
        <FileText class="ui-icon-sm text-fg-3" />
        <span class="mono truncate text-sm text-fg-1">{props.conflict.relPath}</span>
      </div>
      <div class="text-xs text-fg-3">
        {view()?.summary ??
          (state() === "loading"
            ? "Reading both versions…"
            : "The two versions could not be read. Another program may have them open.")}
      </div>
      <Show when={loaded()?.copyExists}>
        <div class="text-xs text-fg-3">
          Conflict copy: <span class="mono select-text">{props.conflict.sidecarRelPath}</span>
        </div>
      </Show>
      <div class="flex items-center gap-1.5">
        <For each={view()?.choices ?? []}>
          {(choice) => (
            <Button
              variant="ghost"
              size="sm"
              disabled={props.busy}
              onClick={() => props.onChoose(choice, loaded()!.originalHash)}
            >
              {choice.label}
            </Button>
          )}
        </For>
        <Show when={loaded()?.comparable}>
          <Button variant="secondary" size="sm" disabled={props.busy} onClick={props.onOpenBoth}>
            Open both
          </Button>
        </Show>
        <Show when={state() === "unreadable"}>
          <Button variant="ghost" size="sm" onClick={() => void refetch()}>
            Try again
          </Button>
        </Show>
      </div>
    </div>
  );
};

async function loadState(conflict: SyncConflict): Promise<ConflictState> {
  const root = project()?.rootPath;
  if (!root) throw new Error("No project is open.");
  const [original, copy] = await Promise.all([
    readLocalFile(joinAbs(root, conflict.relPath)),
    readLocalFile(joinAbs(root, conflict.sidecarRelPath)),
  ]);
  return {
    conflict,
    originalHash: original?.hash ?? null,
    copyExists: copy !== null,
    comparable:
      original !== null &&
      copy !== null &&
      decodeText(original.bytes) !== null &&
      decodeText(copy.bytes) !== null,
  };
}

function joinAbs(root: string, rel: string): string {
  const sep = root.includes("\\") ? "\\" : "/";
  const trimmed = root.replace(/[\\/]+$/, "");
  const cleaned = rel.replace(/^[\\/]+/, "");
  return `${trimmed}${sep}${cleaned}`;
}

async function confirmChoice(
  title: string,
  confirm: { message: string; okLabel: string },
): Promise<boolean> {
  try {
    const { ask } = await import("@tauri-apps/plugin-dialog");
    return await ask(confirm.message, {
      title,
      kind: "warning",
      okLabel: confirm.okLabel,
      cancelLabel: "Cancel",
    });
  } catch {
    return window.confirm(confirm.message);
  }
}
