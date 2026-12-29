import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Download, ExternalLink } from "lucide-solid";
import type { Component } from "solid-js";
import { For, Match, Show, Switch, createSignal } from "solid-js";

import { InertMarkdown } from "~/components/preview/InertMarkdown";
import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import { t } from "~/i18n";
import { number } from "~/i18n/format";
import { describeIpcError } from "~/lib/errors";
import { APP_LINKS, openAppLink } from "~/lib/external-link";
import { inBackground } from "~/lib/in-background";
import { notifyError, notifySuccess } from "~/lib/toast";
import {
  discardPendingUpdate,
  installPendingUpdate,
  RpmNotInstalledError,
  UnsavedBeforeUpdateError,
  type InstallProgress,
} from "~/lib/updater";
import {
  requestUpdateDialog_,
  setRequestUpdateDialog,
} from "~/commands/palette-store";

/**
 * "Update available" dialog. Nothing installs without it: lazy-mounted once at the App root and driven by the
 * `requestUpdateDialog` signal, same pattern as SaveTemplateDialog. Release
 * notes come with the feed, which nobody signs, so they render without links
 * and images like any other text from elsewhere.
 */
export const UpdateDialog: Component = () => {
  const info = requestUpdateDialog_;
  const [installing, setInstalling] = createSignal(false);
  const [progress, setProgress] = createSignal<InstallProgress | null>(null);
  // Set while the dialog asks whether to install over files it could not save.
  const [unsaved, setUnsaved] = createSignal<UnsavedBeforeUpdateError | null>(null);
  // Set when the user has to install the package by hand.
  const [refused, setRefused] = createSignal<RpmNotInstalledError | null>(null);

  const close = () => {
    // Don't let a click dismiss it mid-install; the relaunch will take over.
    if (installing()) return;
    // Release the plugin's Update handle too, or the Rust-side resource it
    // holds lives until the app exits.
    discardPendingUpdate();
    setUnsaved(null);
    setRefused(null);
    setRequestUpdateDialog(null);
  };

  const install = async () => {
    if (installing()) return;
    const accepted = unsaved()?.files;
    setInstalling(true);
    setUnsaved(null);
    setProgress(null);
    try {
      await installPendingUpdate((p) => setProgress(p), accepted);
      // On success the app relaunches into the new version and never returns
      // here; if it somehow does, the dialog just stays until restart.
    } catch (e) {
      if (e instanceof UnsavedBeforeUpdateError) setUnsaved(e);
      else if (e instanceof RpmNotInstalledError) setRefused(e);
      else notifyError(t("Update failed to install"), describeIpcError(e));
      setInstalling(false);
    }
  };

  const copyCommand = async (command: string) => {
    try {
      await writeText(command);
      notifySuccess(t("Copied"));
    } catch (e) {
      notifyError(t("Couldn't copy"), describeIpcError(e));
    }
  };

  return (
    <Dialog
      open={info() !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={t("Update available")}
      description={
        info()
          ? t("Typeward {version} is ready to install (you're on {current}).", {
              version: info()!.version,
              current: info()!.currentVersion,
            })
          : undefined
      }
      widthClass="w-[480px]"
      footer={
        <Show
          when={!installing()}
          fallback={
            <div class="text-sm text-fg-3">
              {progress()?.fraction === undefined
                ? t("Downloading update…")
                : t("Downloading… {percent}", {
                    percent: number(progress()!.fraction!, { style: "percent" }),
                  })}
            </div>
          }
        >
          <Switch
            fallback={
              <>
                <Button variant="ghost" onClick={close}>
                  {t("Later")}
                </Button>
                <Button
                  variant="primary"
                  leadingIcon={<Download class="ui-icon-sm" />}
                  onClick={() => inBackground(install())}
                >
                  {t("Install and relaunch")}
                </Button>
              </>
            }
          >
            <Match when={unsaved()}>
              <Button variant="ghost" onClick={() => setUnsaved(null)}>
                {t("Cancel")}
              </Button>
              <Button variant="danger" onClick={() => inBackground(install())}>
                {t("Install anyway")}
              </Button>
            </Match>
            <Match when={refused()}>
              {(r) => (
                <>
                  <Button variant="ghost" onClick={close}>
                    {t("Close")}
                  </Button>
                  <Button onClick={() => inBackground(copyCommand(r().command))}>
                    {t("Copy command")}
                  </Button>
                  <Button
                    variant="primary"
                    trailingIcon={<ExternalLink class="ui-icon-sm" />}
                    onClick={() => openAppLink(APP_LINKS.latestRelease)}
                  >
                    {t("Open the releases page")}
                  </Button>
                </>
              )}
            </Match>
          </Switch>
        </Show>
      }
    >
      <Show when={unsaved()}>
        {(u) => (
          <div role="alert" class="flex flex-col gap-2 text-sm text-fg-2">
            <div>{t("Nothing was installed. Typeward could not save:")}</div>
            <ul class="mono scroll glass-inset max-h-40 select-text overflow-auto rounded-md px-3 py-2 text-xs text-fg-1">
              <For each={u().files}>{(rel) => <li>{rel}</li>}</For>
            </ul>
            <div>
              {u().recoverable
                ? t("Cancel to save them yourself first. If you install now, Typeward closes without saving them. It kept a recovery copy of each one and offers it when you open this project again.")
                : t("Cancel to save them yourself first. If you install now, Typeward closes and the edits in them are lost.")}
            </div>
          </div>
        )}
      </Show>
      <Show when={refused()}>
        {(r) => (
          <div role="alert" class="flex flex-col gap-2 text-sm text-fg-2">
            <div>
              {t("The update was not installed. On Fedora, download the new .rpm from the releases page and run this command in the folder you saved it to:")}
            </div>
            <code class="mono glass-inset select-text break-all rounded-md px-3 py-2 text-xs text-fg-1">
              {r().command}
            </code>
          </div>
        )}
      </Show>
      <Show when={!unsaved() && !refused() && info()}>
        {(i) => (
          <div class="flex flex-col gap-3">
            <Show
              when={i().notes.length > 0}
              fallback={
                <div class="text-sm text-fg-3">
                  {t("This release has no notes. Install to get the latest fixes and improvements.")}
                </div>
              }
            >
              <div>
                <div class="label-xs mb-1.5 text-fg-3">{t("What's new")}</div>
                <div class="scroll max-h-64 select-text overflow-auto break-words rounded-md p-3 text-sm text-fg-2 glass-inset">
                  {/* The releases page keeps the line breaks as well. */}
                  <InertMarkdown content={i().notes} breaks />
                </div>
              </div>
            </Show>
            <div class="text-xs text-fg-3">
              {t("Typeward saves your open files first, then closes and reopens on the new version.")}
            </div>
          </div>
        )}
      </Show>
    </Dialog>
  );
};
