import type { Component } from "solid-js";
import { For, Show, createEffect, createResource, createSignal } from "solid-js";
import type { Project } from "~/adapters/types";
import { TextField } from "~/components/forms/TextField";
import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import { rich, t, tn } from "~/i18n";
import { unsentFiles } from "~/integrations/cloud/init";
import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { isTauriMobile } from "~/lib/platform";
import { trashLabel } from "~/lib/platform-nouns";

const strong = (text: string) => <span class="font-semibold text-fg-1">{text}</span>;

export const NameDialog: Component<{
  open: boolean;
  title: string;
  description?: string;
  initial: string;
  confirmLabel: string;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
}> = (props) => {
  const [name, setName] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [err, setErr] = createSignal<string | null>(null);

  // Seed the field from the target each time the dialog opens; leave it alone
  // while closing so the value doesn't flicker during Kobalte's exit anim.
  createEffect(() => {
    if (props.open) {
      setName(props.initial);
      setErr(null);
      setBusy(false);
    }
  });

  const submit = async () => {
    const n = name().trim();
    if (!n) {
      setErr(t("Name is required"));
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await props.onSubmit(n);
      props.onClose();
    } catch (e) {
      setErr(describeIpcError(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(o) => {
        if (!o) props.onClose();
      }}
      title={props.title}
      description={props.description}
      widthClass="w-[420px]"
      footer={
        <>
          <Button variant="ghost" onClick={() => props.onClose()}>
            {t("Cancel")}
          </Button>
          <Button variant="primary" onClick={() => inBackground(submit())} loading={busy()}>
            {busy() ? t("Working…") : props.confirmLabel}
          </Button>
        </>
      }
    >
      <div class="flex flex-col gap-3">
        <TextField
          label={t("Name")}
          hideLabel
          type="text"
          value={name()}
          onInput={(e) => setName(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.isComposing && !busy()) inBackground(submit());
          }}
          autofocus
          error={err() ?? undefined}
        />
      </div>
    </Dialog>
  );
};

export const DeleteConfirmDialog: Component<{
  project: Project | null;
  onClose: () => void;
  onConfirm: (project: Project) => Promise<void>;
}> = (props) => {
  const [busy, setBusy] = createSignal(false);
  const [err, setErr] = createSignal<string | null>(null);

  createEffect(() => {
    if (props.project) {
      setErr(null);
      setBusy(false);
    }
  });

  const [unsent] = createResource(() => props.project, unsentFiles);
  /** Empty while it is not known, so the files of another project never show. */
  const unsentNow = () => (unsent.loading || unsent.error ? [] : (unsent() ?? []));

  const confirm = async () => {
    const p = props.project;
    if (!p) return;
    setBusy(true);
    setErr(null);
    try {
      await props.onConfirm(p);
      props.onClose();
    } catch (e) {
      setErr(describeIpcError(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={props.project != null}
      onOpenChange={(o) => {
        if (!o) props.onClose();
      }}
      title={t("Delete permanently")}
      widthClass="w-[440px]"
      footer={
        <>
          <Button variant="ghost" onClick={() => props.onClose()}>
            {t("Cancel")}
          </Button>
          <Button variant="danger" onClick={() => inBackground(confirm())} loading={busy()}>
            {busy() ? t("Deleting…") : t("Delete permanently")}
          </Button>
        </>
      }
    >
      <div class="flex flex-col gap-3 text-sm text-fg-2">
        <p>
          {isTauriMobile()
            ? rich(
                "Remove <b>{name}</b> from your library and delete its folder? You cannot undo this.",
                { b: strong },
                { name: props.project?.name ?? "" },
              )
            : rich(
                "Remove <b>{name}</b> from your library and move its folder to the {trash}?",
                { b: strong },
                { name: props.project?.name ?? "", trash: trashLabel() },
              )}
        </p>
        {/* Raw field, not readCloudOrigin: this holds even for a project bound
            to a provider this build dropped. Deleting the local folder never
            reaches the server either way. */}
        <Show when={props.project?.integrations?.cloudOrigin}>
          {(origin) => (
            <p>
              {rich(
                "Only the copy on this device is deleted. The files on the server stay in <a>{path}</a>.",
                {
                  a: (text) => <span class="mono select-text break-words text-fg-1">{text}</span>,
                },
                { path: origin().remotePath },
              )}
            </p>
          )}
        </Show>
        <Show when={unsent.error}>
          <p>{t("Typeward could not check whether everything in this copy is on the server.")}</p>
        </Show>
        <Show when={unsentNow().length > 0}>
          <div class="flex flex-col gap-1.5">
            <p class="text-fg-1">
              {tn(
                unsentNow().length,
                "The server does not have the latest version of this file:",
                "The server does not have the latest version of these {n} files:",
              )}
            </p>
            <ul class="mono scroll max-h-40 select-text overflow-auto rounded-md border border-glass-stroke px-3 py-2 text-xs">
              <For each={unsentNow()}>{(rel) => <li class="truncate py-0.5">{rel}</li>}</For>
            </ul>
          </div>
        </Show>
        <Show when={err()}>
          <div class="select-text text-[var(--color-err)]">{err()}</div>
        </Show>
      </div>
    </Dialog>
  );
};

export const RestorePromptDialog: Component<{
  project: Project | null;
  onClose: () => void;
  onRestoreOpen: (project: Project) => Promise<void>;
}> = (props) => {
  const [busy, setBusy] = createSignal(false);
  const [err, setErr] = createSignal<string | null>(null);

  createEffect(() => {
    if (props.project) {
      setErr(null);
      setBusy(false);
    }
  });

  const confirm = async () => {
    const p = props.project;
    if (!p) return;
    setBusy(true);
    setErr(null);
    try {
      await props.onRestoreOpen(p);
      props.onClose();
    } catch (e) {
      setErr(describeIpcError(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={props.project != null}
      onOpenChange={(o) => {
        if (!o) props.onClose();
      }}
      title={t("Project is in the trash")}
      widthClass="w-[420px]"
      footer={
        <>
          <Button variant="ghost" onClick={() => props.onClose()}>
            {t("Cancel")}
          </Button>
          <Button variant="primary" onClick={() => inBackground(confirm())} loading={busy()}>
            {busy() ? t("Restoring…") : t("Restore & open")}
          </Button>
        </>
      }
    >
      <div class="flex flex-col gap-3 text-sm text-fg-2">
        <p>
          {rich(
            "<b>{name}</b> is in the trash. Restore it to open it.",
            { b: strong },
            { name: props.project?.name ?? "" },
          )}
        </p>
        <Show when={err()}>
          <div class="select-text text-[var(--color-err)]">{err()}</div>
        </Show>
      </div>
    </Dialog>
  );
};

