/**
 * Conflict resolver. Lists every file that changed on both sides, says whose
 * version is where, and offers to keep one of them or to open both as tabs.
 *
 * What each button does and says comes from `conflict-view.ts`; the engine
 * carries it out, drops the conflict from its list and queues the upload.
 */

import { CircleCheck, FileText } from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show, createMemo, createResource, createSignal, onCleanup } from "solid-js";

import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import { rich, t } from "~/i18n";
import { bytes } from "~/i18n/format";
import { allSyncStatuses } from "~/integrations/cloud/core";
import { readLocalFile } from "~/integrations/cloud/core/local-files";
import {
  hasUnsavedText,
  resolveCloudConflict,
  type ShownConflict,
} from "~/integrations/cloud/commands";
import type { SyncConflict } from "~/integrations/types";
import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { recordError } from "~/lib/telemetry";
import { absoluteStamp } from "~/lib/time";
import { activateFileByRelPath, openFile, project } from "~/stores/editor-store";

import {
  decodeText,
  describeConflict,
  describeVersions,
  type ConflictChoice,
  type ConflictState,
  type FileVersion,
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
        t('Couldn\'t resolve the conflict in "{file}": {reason}', {
          file: conflict.relPath,
          reason: describeIpcError(e),
        }),
      );
      setFailures((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };

  const choose = (conflict: SyncConflict, choice: ConflictChoice, shown: ShownConflict) =>
    run(conflict, async () => {
      if (choice.confirm && !(await confirmChoice(choice.label, choice.confirm))) return;
      await resolveCloudConflict(conflict, choice.keep, shown);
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
        if (!file || content === null) {
          throw new Error(t('"{file}" could not be read as text.', { file: relPath }));
        }
        tabs.push({ path, relPath, content, dirty: false, baseHash: file.hash });
      }
      for (const tab of tabs) if (!activateFileByRelPath(tab.relPath)) openFile(tab);
      props.onOpenChange(false);
    });

  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={
        conflicts().length > 0
          ? t("Resolve sync conflicts ({count})", { count: conflicts().length })
          : t("Resolve sync conflicts")
      }
      description={
        conflicts().length > 0
          ? t("These files changed both here and on the server. Keep one version, or open both to merge by hand.")
          : undefined
      }
      widthClass="w-[640px]"
      footer={
        <Button variant="ghost" onClick={() => props.onOpenChange(false)}>
          {t("Close")}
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
            <CircleCheck class="ui-icon-menu text-[var(--color-ok)]" />
            <div>{t("All conflicts are resolved.")}</div>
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
                onChoose={(choice, shown) => inBackground(choose(conflict, choice, shown))}
                onOpenBoth={() => inBackground(openBoth(conflict))}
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
  onChoose: (choice: ConflictChoice, shown: ShownConflict) => void;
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
  const unsavedText = createMemo(() => {
    const s = loaded();
    return !!s && hasUnsavedText(s.conflict.relPath, [s.original?.text, s.copy?.text]);
  });
  const view = createMemo(() => {
    const s = loaded();
    return s && describeConflict(s, unsavedText());
  });
  const versions = createMemo(() => {
    const s = loaded();
    return s ? describeVersions(s) : [];
  });
  const comparable = () => versions().length === 2 && versions().every((v) => v.file.text !== null);

  return (
    <div class="glass-inset flex flex-col gap-2 rounded-md px-3 py-2.5">
      <div class="flex items-center gap-2">
        <FileText class="ui-icon-sm text-fg-3" />
        <span class="mono truncate text-sm text-fg-1">{props.conflict.relPath}</span>
      </div>
      <div class="text-xs text-fg-2">
        {view()?.summary ??
          (state() === "loading"
            ? t("Reading both versions…")
            : t("The two versions could not be read. Another program may have them open."))}
      </div>
      <div class="flex gap-2">
        <For each={versions()}>
          {(version) => (
            <VersionPreview
              title={version.title}
              relPath={props.conflict.relPath}
              file={version.file}
              modifiedAt={version.modifiedAt}
            />
          )}
        </For>
      </div>
      <Show when={loaded()?.copy}>
        <div class="text-xs text-fg-2">
          {rich(
            "Conflict copy: <a>{file}</a>",
            { a: (text) => <span class="mono select-text">{text}</span> },
            { file: props.conflict.sidecarRelPath },
          )}
        </div>
      </Show>
      <div class="flex items-center gap-1.5">
        <For each={view()?.choices ?? []}>
          {(choice) => (
            <Button
              size="sm"
              disabled={props.busy}
              onClick={() =>
                props.onChoose(choice, {
                  hash: loaded()!.original?.hash ?? null,
                  unsavedText: unsavedText(),
                })
              }
            >
              {choice.label}
            </Button>
          )}
        </For>
        <Show when={comparable()}>
          <Button variant="secondary" size="sm" disabled={props.busy} onClick={props.onOpenBoth}>
            {t("Open both")}
          </Button>
        </Show>
        <Show when={state() === "unreadable"}>
          <Button variant="ghost" size="sm" onClick={() => inBackground(refetch())}>
            {t("Try again")}
          </Button>
        </Show>
      </div>
    </div>
  );
};

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
};
/** Larger images are only named, or a few conflicts would fill the memory. */
const MAX_PREVIEW_BYTES = 20 * 1024 * 1024;

/** One version: when it was made, how large it is, and how an image looks. */
const VersionPreview: Component<{
  title: string;
  relPath: string;
  file: FileVersion;
  modifiedAt?: number;
}> = (props) => {
  const imageUrl = createMemo(() => {
    const type = IMAGE_TYPES[props.relPath.slice(props.relPath.lastIndexOf(".") + 1).toLowerCase()];
    const { bytes } = props.file;
    if (!type || bytes.byteLength > MAX_PREVIEW_BYTES) return undefined;
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type }));
    onCleanup(() => URL.revokeObjectURL(url));
    return url;
  });
  return (
    <div class="flex min-w-0 flex-1 flex-col gap-1.5 rounded border border-glass-stroke px-2.5 py-2">
      <Show when={imageUrl()}>
        {(url) => (
          <img
            src={url()}
            alt={t("{version} of {file}", { version: props.title, file: props.relPath })}
            // Figures are mostly drawn for paper, often without a background.
            class="h-36 w-full rounded bg-white object-contain"
          />
        )}
      </Show>
      <div class="text-xs font-medium text-fg-2">{props.title}</div>
      <div class="mono text-xs text-fg-2">
        {[props.modifiedAt && absoluteStamp(props.modifiedAt), bytes(props.file.bytes.byteLength)]
          .filter(Boolean)
          .join(" · ")}
      </div>
    </div>
  );
};

async function loadState(conflict: SyncConflict): Promise<ConflictState> {
  const root = project()?.rootPath;
  if (!root) throw new Error(t("No project is open."));
  const read = async (rel: string): Promise<FileVersion | null> => {
    const file = await readLocalFile(joinAbs(root, rel));
    return file && { ...file, text: decodeText(file.bytes) };
  };
  const [original, copy] = await Promise.all([
    read(conflict.relPath),
    read(conflict.sidecarRelPath),
  ]);
  return { conflict, original, copy };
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
      cancelLabel: t("Cancel"),
    });
  } catch {
    return window.confirm(confirm.message);
  }
}
