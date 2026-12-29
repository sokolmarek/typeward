import type { Component } from "solid-js";
import { For, Show, createMemo, createSignal } from "solid-js";

import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import { t, tn } from "~/i18n";
import { answerMissingFiles } from "~/integrations/cloud/commands";
import { allSyncStatuses } from "~/integrations/cloud/core";
import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";

/**
 * Asks about synced files that are gone from this device all at once. They may
 * have been deleted on purpose or lost, and only the user knows.
 */
export const MissingFilesDialog: Component<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
}> = (props) => {
  const [busy, setBusy] = createSignal<"delete" | "restore" | null>(null);
  const [error, setError] = createSignal<string | null>(null);

  const missing = createMemo(() => [...allSyncStatuses().values()].flatMap((s) => s.heldDeletions));

  const answer = async (choice: "delete" | "restore") => {
    setBusy(choice);
    setError(null);
    try {
      await answerMissingFiles(choice);
      props.onOpenChange(false);
    } catch (e) {
      setError(describeIpcError(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t("Files missing from this project")}
      widthClass="w-[560px]"
      footer={
        <>
          <Button variant="ghost" onClick={() => props.onOpenChange(false)}>
            {t("Decide later")}
          </Button>
          <Show when={missing().length > 0}>
            <Button
              variant="danger"
              loading={busy() === "delete"}
              disabled={busy() !== null}
              onClick={() => inBackground(answer("delete"))}
            >
              {t("Delete on the server")}
            </Button>
            <Button
              variant="primary"
              loading={busy() === "restore"}
              disabled={busy() !== null}
              onClick={() => inBackground(answer("restore"))}
            >
              {t("Get them back")}
            </Button>
          </Show>
        </>
      }
    >
      <div class="flex flex-col gap-3 text-sm text-fg-2">
        <Show when={missing().length > 0} fallback={<p>{t("No files are missing.")}</p>}>
          <p>
            {tn(
              missing().length,
              "This file was synced before and is no longer in the project folder.",
              "These {n} files were synced before and are no longer in the project folder.",
            )}{" "}
            {t("Nothing has been deleted on the server. If you deleted them on purpose, delete them there too. Otherwise get them back from the server.")}
          </p>
          <ul class="mono scroll max-h-56 select-text overflow-auto rounded-md border border-glass-stroke px-3 py-2 text-xs text-fg-2">
            <For each={missing()}>{(rel) => <li class="truncate py-0.5">{rel}</li>}</For>
          </ul>
        </Show>
        <Show when={error()}>
          <div role="alert" class="select-text text-[var(--color-err)]">
            {error()}
          </div>
        </Show>
      </div>
    </Dialog>
  );
};
