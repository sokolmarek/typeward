/**
 * Auto-updater front end - a thin, defensive wrapper over
 * `@tauri-apps/plugin-updater` + `@tauri-apps/plugin-process`.
 *
 * DORMANCY. `__UPDATER_CONFIGURED__` is a build-time constant (vite.config.ts)
 * that reads the pubkey out of `tauri.conf.json`. While it is empty we never
 * even import the plugin, so a keyless build has no boot cost and no runtime
 * error. The plugin JS is dynamic-imported only on a real check, so it stays
 * off the boot bundle either way.
 *
 * PRIVACY. A check is a plain HTTPS GET to the GitHub releases manifest, issued
 * by Rust (not the webview, so it needs no CSP origin). It sends the plugin's
 * own user agent and nothing else: no install id, no version, no telemetry.
 * The UX prompts, never installs silently.
 *
 * PLATFORM. `downloadAndInstall` does not mean the same thing everywhere:
 *   - Windows: the plugin hands the NSIS installer to ShellExecute and then
 *     calls `std::process::exit(0)` itself. Nothing after that line in this
 *     module runs. The installer restarts the app (install mode `passive`
 *     passes NSIS `/P /R`), which is why `tauri.conf.json` pins that mode.
 *   - macOS and Linux: install returns normally and WE relaunch.
 * Anything that must survive the swap has to be flushed BEFORE the call, on
 * every platform, because on Windows there is no "after".
 */

import { t } from "~/i18n";
import { inBackground } from "~/lib/in-background";
import { loadInstallKind, updatesItself } from "~/lib/install-kind";
import { isTauriMobile } from "~/lib/platform";
import { recordError } from "~/lib/telemetry";
import { ipcErrorText } from "~/lib/errors";
import { notifyError, notifyInfo, notifySuccess } from "~/lib/toast";
import { openFiles, project } from "~/stores/editor-store";
import {
  dismissNotification,
  notifications,
  pushNotification,
} from "~/stores/notifications-store";
import { setRequestUpdateDialog } from "~/commands/palette-store";
import { writeSnapshot } from "~/ipc";

// `typeof` guard keeps this safe in any context where the define didn't run.
const CONFIGURED =
  typeof __UPDATER_CONFIGURED__ === "boolean" ? __UPDATER_CONFIGURED__ : false;

/** True only on desktop with a configured pubkey. Both the boot check and the
 *  Settings "Check for updates" button gate on this. */
export function isUpdaterConfigured(): boolean {
  return CONFIGURED && !isTauriMobile();
}

// The plugin's `Update` handle from the last successful check. Kept in module
// scope (not a signal) because it carries live methods and a Rust-side resource
// that must be released; the dialog reads only display metadata through the
// palette-store signal and calls back here to install. Minimal structural type
// avoids importing the plugin's types into the boot graph just for annotations.
interface PendingUpdate {
  version: string;
  currentVersion: string;
  date?: string;
  body?: string;
  downloadAndInstall: (
    onEvent?: (e: {
      event: "Started" | "Progress" | "Finished";
      data?: { contentLength?: number; chunkLength?: number };
    }) => void,
  ) => Promise<void>;
  close?: () => Promise<void>;
}

let pendingUpdate: PendingUpdate | null = null;
let checkInFlight: Promise<void> | null = null;
/** The user waits for the check that is running, also when the boot timer began it. */
let userAsked = false;

/** Release the Rust-side resource behind a handle we are about to drop. */
function releasePending(): void {
  const stale = pendingUpdate;
  pendingUpdate = null;
  if (!stale?.close) return;
  // Best effort: a failed release leaks one handle until exit, which must
  // never turn into a user-visible error.
  void stale.close().catch(() => {});
}

/** Drop the pending handle without installing (dialog dismissed). */
export function discardPendingUpdate(): void {
  releasePending();
}

export interface InstallProgress {
  /** 0..1 when the total size is known, else undefined (indeterminate). */
  fraction: number | undefined;
  downloadedBytes: number;
  totalBytes: number;
}

/** Package types whose updates the OS package manager owns, not us. */
const PACKAGE_MANAGED = new Set(["deb", "rpm"]);

/**
 * How long a check may take. The plugin waits forever by default, and Settings
 * would show a check that never ends. It does not apply to the download.
 */
const CHECK_TIMEOUT_MS = 20_000;

const NOTIFICATION_KEY = "update-available:";

/** Whether version `a` came out after `b`. A pre-release is older than its release. */
function isNewer(a: string, b: string): boolean {
  const [left, right] = [a, b].map((version) => {
    const [numbers, preRelease] = version.split("+")[0].split(/-(.*)/);
    return { numbers, preRelease };
  });
  const byNumber = left.numbers.localeCompare(right.numbers, "en", { numeric: true });
  if (byNumber !== 0) return byNumber > 0;
  if (!left.preRelease || !right.preRelease) return !left.preRelease && !!right.preRelease;
  return left.preRelease.localeCompare(right.preRelease, "en", { numeric: true }) > 0;
}

/** The announcement of a version is kept until the user removes it, and would
 *  go on offering the version that runs by now. */
function forgetInstalledUpdates(): void {
  for (const { id, key } of notifications()) {
    if (!key?.startsWith(NOTIFICATION_KEY)) continue;
    if (!isNewer(key.slice(NOTIFICATION_KEY.length), __APP_VERSION__)) dismissNotification(id);
  }
}

/**
 * A check fails with a target-not-found error when the release carries no
 * artifact for how this copy was installed. That is expected, not broken: we
 * publish one signed artifact per package type, and a `.deb` can only be
 * updated by a `.deb`. Turn it into an explanation instead of an error.
 */
function isTargetMissing(message: string): boolean {
  return (
    message.includes("was not found in the response") ||
    message.includes("were found in the response")
  );
}

async function explainUnavailable(message: string): Promise<void> {
  const kind = await loadInstallKind();
  if (PACKAGE_MANAGED.has(kind)) {
    notifyInfo(
      t("Updates come from your package manager"),
      t(
        "This copy of Typeward was installed from a {kind} package. Install the new version the same way, or download it from the Typeward releases page.",
        { kind: `.${kind}` },
      ),
    );
    return;
  }
  notifyInfo(
    t("No update available for this build"),
    t(
      "This release has no download matching how Typeward was installed. Grab the latest version from the Typeward releases page.",
    ),
  );
  recordError("updater", "no updater target for this install kind", message);
}

/**
 * Check for a newer release. On the `silent` (auto/boot) path every failure and
 * the unconfigured case are swallowed - the user is never interrupted. On the
 * manual path (Settings button) the outcome is always surfaced: the dialog for
 * an available update, else a toast.
 *
 * Concurrent calls share one in-flight check: the Settings button and the boot
 * timer can otherwise race and leave two `Update` handles with one reference.
 */
export async function checkForUpdates({
  silent,
}: {
  silent: boolean;
}): Promise<void> {
  await loadInstallKind();
  if (!updatesItself()) {
    if (!silent) {
      notifyInfo(
        t("Updates are managed by your app store"),
        t("Install Typeward updates from the store you got it from."),
      );
    }
    return;
  }

  if (!isUpdaterConfigured()) {
    if (!silent) {
      notifyInfo(
        t("Updates aren't configured yet"),
        t(
          "This build predates automatic updates. Grab new versions from the Typeward releases page.",
        ),
      );
    }
    return;
  }

  if (!silent) userAsked = true;
  if (checkInFlight) return checkInFlight;
  checkInFlight = runCheck(() => !userAsked).finally(() => {
    checkInFlight = null;
    userAsked = false;
  });
  return checkInFlight;
}

async function runCheck(silent: () => boolean): Promise<void> {
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = (await check({ timeout: CHECK_TIMEOUT_MS })) as PendingUpdate | null;
    if (!update) {
      releasePending();
      if (!silent()) {
        notifySuccess(t("You're up to date"), t("No newer version available."));
      }
      return;
    }
    // A second check supersedes whatever the first one found.
    releasePending();
    pendingUpdate = update;
    // `once` per version: the boot check runs on every launch, and an update
    // the user keeps postponing must not re-announce itself each time. A newer
    // release carries a new key and does announce.
    const isNews = pushNotification({
      kind: "info",
      title: t("Typeward {version} is available", { version: update.version }),
      body: t("You're on {version}. Open Settings to install it.", {
        version: update.currentVersion,
      }),
      key: NOTIFICATION_KEY + update.version,
      once: true,
    });
    if (silent() && !isNews) {
      releasePending();
      return;
    }
    setRequestUpdateDialog({
      version: update.version,
      currentVersion: update.currentVersion,
      notes: (update.body ?? "").trim(),
      date: update.date,
    });
  } catch (e) {
    const message = ipcErrorText(e);
    // Network blips, an unreachable manifest, a signature mismatch - none of
    // these should ever nag on the auto path.
    if (silent()) {
      recordError("updater", "silent update check failed", e);
    } else if (isTargetMissing(message)) {
      await explainUnavailable(message);
    } else {
      // Being offline, a server that does not answer and a feed that cannot be
      // read each have several wordings, none of which helps the user.
      recordError("updater", "update check failed", e);
      notifyError(
        t("Couldn't check for updates"),
        t(
          "Typeward could not get the update information from GitHub. Check your internet connection, or try again later.",
        ),
      );
    }
  }
}

/**
 * Persist everything the running app is holding that a restart would drop.
 *
 * Mirrors the guard in `window-close-guard.ts`, minus its discard prompt:
 * the user already chose to install, so dirty buffers are saved rather than
 * queried. Autosave snapshots are deliberately not forced - they exist for
 * crash recovery, and a real save of the same buffer supersedes them.
 *
 * Each step is isolated so one failure cannot skip the others. A failure here
 * does not block the update for good, but text in an open file must not vanish
 * without a word: `installPendingUpdate` checks what is still unsaved.
 */
async function flushBeforeRestart(): Promise<void> {
  const steps: Array<() => Promise<void> | void> = [];
  try {
    const [actions, reviews, ai] = await Promise.all([
      import("~/commands/actions"),
      import("~/stores/review-store"),
      import("~/stores/ai-chat-store"),
    ]);
    steps.push(() => ai.abortActiveAiStream());
    steps.push(async () => {
      await actions.saveAllDirtyFiles();
    });
    steps.push(() => reviews.flushPendingReviewSave());
    steps.push(() => ai.flushPendingAiChatSaves());
  } catch (e) {
    recordError("updater", "could not load flush handlers before update", e);
    return;
  }
  for (const step of steps) {
    try {
      await step();
    } catch (e) {
      recordError("updater", "flush before update failed", e);
    }
  }
}

/** Thrown instead of installing while open files hold text that is not saved. */
export class UnsavedBeforeUpdateError extends Error {
  constructor(
    /** Project-relative paths. */
    readonly files: string[],
    /** Whether every one of them has a recovery copy on disk. */
    readonly recoverable: boolean,
  ) {
    super(`These files are not saved: ${files.join(", ")}`);
    this.name = "UnsavedBeforeUpdateError";
  }
}

/**
 * Thrown when the system did not take the new .rpm. Fedora refuses packages
 * without a signature from version 45 on, and dnf still installs them from a
 * file. A cancelled password question ends the same way, so the cause is open.
 */
export class RpmNotInstalledError extends Error {
  /** For the folder the user saved the package to. The shell fills in the processor. */
  readonly command: string;

  constructor(version: string) {
    super(`the .rpm of ${version} was not installed`);
    this.name = "RpmNotInstalledError";
    this.command = `sudo dnf install ./Typeward-${version}-1.*.rpm`;
  }
}

async function installFailure(e: unknown, version: string): Promise<unknown> {
  // The wording of `PackageInstallFailed` and `DebInstallFailed` in the plugin.
  if (!/Failed to install (?:\.deb )?package/.test(ipcErrorText(e))) return e;
  const kind = await loadInstallKind();
  if (kind !== "rpm" && kind !== "deb") return e;
  recordError("updater", `the system did not install the .${kind}`, e);
  if (kind === "rpm") return new RpmNotInstalledError(version);
  return new Error(t("Try again, or download the new .deb from the releases page and install it."));
}

/** Keep a recovery copy of every buffer that could not be saved. */
async function snapshotUnsaved(): Promise<UnsavedBeforeUpdateError | null> {
  const root = project()?.rootPath;
  const unsaved = openFiles().filter((f) => f.dirty);
  if (!root || unsaved.length === 0) return null;
  let recoverable = true;
  for (const file of unsaved) {
    try {
      await writeSnapshot(root, file.relPath, file.content);
    } catch (e) {
      recoverable = false;
      recordError("updater", `no recovery copy of ${file.relPath}`, e);
    }
  }
  return new UnsavedBeforeUpdateError(
    unsaved.map((f) => f.relPath),
    recoverable,
  );
}

/**
 * Download + install the update found by the last check, reporting progress,
 * then relaunch into the new version. Throws on failure so the caller can keep
 * its button in an error state; callers surface the message.
 *
 * Throws `UnsavedBeforeUpdateError`, and installs nothing, when files stay
 * unsaved. `acceptUnsaved` lists the ones the user agreed to leave behind.
 * Throws `RpmNotInstalledError` when the user has to install a package by hand.
 */
export async function installPendingUpdate(
  onProgress?: (p: InstallProgress) => void,
  acceptUnsaved: string[] = [],
): Promise<void> {
  const update = pendingUpdate;
  if (!update) throw new Error(t("No pending update to install."));

  // Must happen before downloadAndInstall: on Windows the plugin terminates
  // this process from inside that call, so there is no "after" to flush in.
  await flushBeforeRestart();
  const unsaved = await snapshotUnsaved();
  if (unsaved?.files.some((rel) => !acceptUnsaved.includes(rel))) throw unsaved;

  let downloaded = 0;
  let total = 0;
  try {
    await update.downloadAndInstall((e) => {
      if (e.event === "Started") {
        total = e.data?.contentLength ?? 0;
      } else if (e.event === "Progress") {
        downloaded += e.data?.chunkLength ?? 0;
      }
      onProgress?.({
        fraction: total > 0 ? Math.min(1, downloaded / total) : undefined,
        downloadedBytes: downloaded,
        totalBytes: total,
      });
    });
  } catch (e) {
    throw await installFailure(e, update.version);
  }

  // Reached on macOS and Linux only. On Windows the NSIS installer has already
  // taken over and restarts the app itself.
  pendingUpdate = null;
  const { relaunch } = await import("@tauri-apps/plugin-process");
  await relaunch();
}

/**
 * What the start of the app has to do for updates: learn how this copy was
 * installed, before anybody opens Settings, forget the announcement of the
 * version that runs now, and fire the delayed post-paint boot check. The check
 * is a no-op unless auto-checking is on AND the updater is configured (dormant
 * otherwise). Never blocks startup; the timer is cleared on teardown so it
 * can't fire into a torn-down app.
 */
export function scheduleBootUpdateCheck(
  checkAutomatically: () => boolean,
): () => void {
  inBackground(loadInstallKind());
  forgetInstalledUpdates();
  if (!isUpdaterConfigured()) return () => {};
  const timer = setTimeout(() => {
    if (checkAutomatically()) void checkForUpdates({ silent: true }).catch((e: unknown) =>
      recordError("updater", "silent update check failed", e),
    );
  }, 10_000);
  return () => clearTimeout(timer);
}
