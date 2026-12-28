/**
 * Sync state of the open cloud project: a pill in the top bar, and a panel with
 * the details, the last sync and what the user can do about it.
 *
 * Absent when nothing syncs, so users without cloud sync see no chrome. A cloud
 * project whose engine can't start still has a "disconnected" status: the badge
 * must never vanish while the user believes syncing is on.
 */

import { Popover } from "@kobalte/core/popover";
import { AlertTriangle, Cloud, CloudOff, Loader2, RefreshCw, X } from "lucide-solid";
import type { Component } from "solid-js";
import { Match, Show, Switch, createMemo, createSignal } from "solid-js";

import { openSettings } from "~/commands/actions";
import { Button } from "~/components/primitives/Button";
import { rich, t, tn } from "~/i18n";
import { syncProjectNow } from "~/integrations/cloud/commands";
import { allSyncStatuses, setSyncDialog } from "~/integrations/cloud/core";
import { readCloudOrigin } from "~/integrations/cloud/registry";
import type { SyncPhase, SyncStatus } from "~/integrations/types";
import { inBackground } from "~/lib/in-background";
import { absoluteStamp, relativeTime } from "~/lib/time";
import { project } from "~/stores/editor-store";

const PHASE_RANK: Record<SyncPhase, number> = {
  conflict: 6,
  error: 5,
  disconnected: 4,
  offline: 3,
  pulling: 2,
  pushing: 2,
  idle: 1,
};

type Tone = "err" | "warn" | "active" | "calm";

const TONE_COLOR: Record<Tone, string> = {
  err: "var(--color-err)",
  warn: "var(--color-warn)",
  active: "var(--color-accent-1)",
  calm: "var(--color-fg-2)",
};

function toneOf(status: SyncStatus): Tone {
  if (status.conflicts.length > 0 || status.phase === "error") return "err";
  if (status.heldDeletions.length > 0 || status.phase === "disconnected") return "warn";
  return status.phase === "pulling" || status.phase === "pushing" ? "active" : "calm";
}

function labelFor({ phase, conflicts, heldDeletions }: SyncStatus): string {
  if (conflicts.length > 0) return tn(conflicts.length, "{n} conflict", "{n} conflicts");
  if (heldDeletions.length > 0) {
    return tn(heldDeletions.length, "{n} file missing", "{n} files missing");
  }
  switch (phase) {
    case "pulling":
      return t("Pulling…");
    case "pushing":
      return t("Pushing…");
    case "error":
      return t("Sync error");
    case "offline":
      return t("Offline, will retry");
    case "disconnected":
      return t("Sync off");
    default:
      return t("Synced");
  }
}

export const SyncStatusBadge: Component = () => {
  const [open, setOpen] = createSignal(false);
  const [busy, setBusy] = createSignal(false);

  // One project syncs at a time. While one is replaced by the next there can be
  // two entries for a moment.
  const status = createMemo<SyncStatus | undefined>(
    () => [...allSyncStatuses().values()].sort((a, b) => PHASE_RANK[b.phase] - PHASE_RANK[a.phase])[0],
  );
  const origin = () => {
    const p = project();
    return p && readCloudOrigin(p);
  };

  const syncNow = async () => {
    setBusy(true);
    try {
      await syncProjectNow();
    } finally {
      setBusy(false);
    }
  };
  /** The dialog takes the focus, so the panel has to be gone first. */
  const leaveFor = (action: () => void) => {
    setOpen(false);
    action();
  };

  return (
    <Show when={status()}>
      {(s) => (
        <Popover open={open()} onOpenChange={setOpen} placement="bottom-end" gutter={6}>
          {/* Not a live region: the poll loop flips pulling/idle every minute,
              which would spam screen readers indefinitely. */}
          <Popover.Trigger
            class={`lift flex items-center gap-1.5 rounded-md px-2 py-1 text-xs ${
              toneOf(s()) === "calm" ? "text-fg-2" : "text-fg-1"
            }`}
            title={t("Cloud sync")}
            style={{
              background:
                toneOf(s()) === "calm"
                  ? "var(--color-control-fill)"
                  : `color-mix(in srgb, ${TONE_COLOR[toneOf(s())]} 14%, transparent)`,
            }}
          >
            {/* Only the icon has the colour of the state, so the words read as
                easily as the rest of the bar. */}
            <span class="flex" style={{ color: TONE_COLOR[toneOf(s())] }}>
              <StatusIcon status={s()} />
            </span>
            <span>{labelFor(s())}</span>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              class="glass z-50 flex w-[320px] max-w-[calc(100vw-16px)] flex-col gap-3 rounded-xl p-3.5 text-sm text-fg-2 outline-none"
              style={{ background: "var(--color-popover-bg)" }}
            >
              <div class="flex flex-col gap-0.5">
                <Popover.Title class="text-sm font-semibold text-fg-1">{t("Cloud sync")}</Popover.Title>
                <Show when={origin()}>
                  {(o) => (
                    <div class="select-text break-words text-xs text-fg-3">
                      {rich(
                        "<a>{folder}</a> on {account}",
                        { a: (text) => <span class="mono">{text}</span> },
                        { folder: o().remotePath, account: o().accountId },
                      )}
                    </div>
                  )}
                </Show>
              </div>

              <Show when={s().conflicts.length > 0}>
                <div class="flex flex-col items-start gap-2">
                  <p>
                    {tn(
                      s().conflicts.length,
                      "{n} file changed both here and on the server. Choose which version to keep.",
                      "{n} files changed both here and on the server. Choose which version to keep.",
                    )}
                  </p>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => leaveFor(() => setSyncDialog("conflicts"))}
                  >
                    {t("Resolve conflicts…")}
                  </Button>
                </div>
              </Show>

              <Show when={s().heldDeletions.length > 0}>
                <div class="flex flex-col items-start gap-2">
                  <p>
                    {tn(
                      s().heldDeletions.length,
                      "{n} file is missing from this project, and still on the server.",
                      "{n} files are missing from this project, and still on the server.",
                    )}
                  </p>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => leaveFor(() => setSyncDialog("missing-files"))}
                  >
                    {t("Decide what happens…")}
                  </Button>
                </div>
              </Show>

              <StatusText status={s()} />

              <div class="flex items-center justify-between gap-2 border-t border-glass-stroke pt-3">
                <span class="text-xs text-fg-3">
                  <Show when={s().lastSyncAt} fallback={t("Not synced since the project was opened")}>
                    {(at) => (
                      <span title={absoluteStamp(at())}>
                        {t("Last synced {when}", { when: relativeTime(at()) })}
                      </span>
                    )}
                  </Show>
                </span>
                <Show
                  when={s().phase !== "disconnected"}
                  fallback={
                    <Button size="sm" onClick={() => leaveFor(() => openSettings("int-cloud"))}>
                      {t("Open Settings")}
                    </Button>
                  }
                >
                  <Button
                    size="sm"
                    loading={busy()}
                    leadingIcon={<RefreshCw class="ui-icon-sm" />}
                    onClick={() => inBackground(syncNow())}
                  >
                    {t("Sync now")}
                  </Button>
                </Show>
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover>
      )}
    </Show>
  );
};

/** What the state means, beyond the word on the pill. */
const StatusText: Component<{ status: SyncStatus }> = (props) => {
  const settled = () =>
    props.status.conflicts.length + props.status.heldDeletions.length === 0;
  return (
    <Switch>
      <Match when={props.status.phase === "offline"}>
        <div class="flex flex-col gap-1.5">
          <p>{t("The server can't be reached. Your changes stay on this device for now.")}</p>
          <p class="select-text break-words text-xs text-fg-3">{props.status.message}</p>
        </div>
      </Match>
      <Match when={props.status.message}>
        <p class="select-text break-words">{props.status.message}</p>
      </Match>
      <Match when={props.status.phase === "pulling"}>
        <p>{t("Getting changes from the server…")}</p>
      </Match>
      <Match when={props.status.phase === "pushing"}>
        <p>{t("Sending your changes to the server…")}</p>
      </Match>
      <Match when={props.status.phase === "idle" && settled()}>
        <p>{t("This device and the server have the same files.")}</p>
      </Match>
    </Switch>
  );
};

const StatusIcon: Component<{ status: SyncStatus }> = (props) => (
  <Switch fallback={<Cloud class="ui-icon-sm" />}>
    <Match when={props.status.conflicts.length + props.status.heldDeletions.length > 0}>
      <AlertTriangle class="ui-icon-sm" />
    </Match>
    <Match when={props.status.phase === "pulling" || props.status.phase === "pushing"}>
      <Loader2 class="ui-icon-sm animate-spin" />
    </Match>
    <Match when={props.status.phase === "error"}>
      <X class="ui-icon-sm" />
    </Match>
    <Match when={props.status.phase === "offline" || props.status.phase === "disconnected"}>
      <CloudOff class="ui-icon-sm" />
    </Match>
  </Switch>
);
