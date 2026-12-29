/**
 * Sync engine: orchestrates pull, push and conflict handling for a single
 * (provider, project) pair. Provider-specific transport details (enumeration,
 * delta derivation, conditional writes) live in the provider.
 *
 * Two rules carry the data safety, and every path below serves them:
 *
 * - `files[rel]` in the sync state always pairs a remote revision with the hash
 *   of the content AT that revision. It is never written ahead of a transfer,
 *   so a local file whose hash differs from it still has something to upload,
 *   however the last session ended.
 * - Nothing replaces or removes content without a second copy: every branch that
 *   overrides a differing version leaves it in a `.conflict-*` file and records
 *   a conflict saying whose version that file holds.
 */

import { type Msg, msg, t, tn, tr, type Values } from "~/i18n";
import { describeIpcError, ipcErrorText } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import {
  exists,
  readDir,
  readTextFile,
  remove,
  rename,
  stat,
  writeTextFile,
} from "@tauri-apps/plugin-fs";
import { nanoid } from "nanoid";

import type { CloudFsProvider, DeltaChange, RemoteFile, SyncConflict } from "~/integrations/types";
import { recordError } from "~/lib/telemetry";
import { notifyChoice } from "~/lib/toast";
import {
  dismissNotification,
  notifications,
  pushNotification,
} from "~/stores/notifications-store";

import { decideConflict, parseConflictCopy, suffixWithConflict } from "./conflict";
import { compiledPdfs, isNeverUploaded, isSyncIgnored } from "./ignore";
import {
  listLocalFiles,
  mkdirParents,
  readLocalFile,
  writeVerified,
  type LocalFile,
  type LocalListing,
} from "./local-files";
import {
  cachePathForRemoteRel,
  cursorPathForCacheRoot,
  legacyProviderStateDir,
  normalizeRemoteRelPath,
  pathKey,
  projectCacheRoot,
  projectFilePath,
  providerStateDir,
  stagingDir,
  stagingPath,
  syncStatePathForCacheRoot,
  type NormalizedRelPath,
} from "./paths";
import { setSyncDialog } from "./prompts";
import { RemoteChangedError } from "./remote-changed";
import { SyncError } from "./sync-error";
import { getSyncStatus, setConflicts, setHeldDeletions, setSyncPhase } from "./sync-status";

/**
 * Transport-shaped failures (reqwest strings crossing the IPC verbatim) are
 * retried by the engine's own poll/backoff loops — the badge shows them as a
 * neutral "Offline — will retry" instead of a red raw-string error. Anything
 * unmatched stays a real error.
 */
function isNetworkShapedError(detail: string): boolean {
  const d = detail.toLowerCase();
  return (
    d.includes("error sending request") ||
    d.includes("connection refused") ||
    d.includes("connection reset") ||
    d.includes("timed out") ||
    d.includes("timeout") ||
    d.includes("dns error") ||
    d.includes("failed to lookup") ||
    d.includes("no such host") ||
    d.includes("network is unreachable") ||
    d.includes("host unreachable")
  );
}

/**
 * A transfer that failed, with the name of what it was about. The server's
 * answer alone ("server returned 500") does not say which file is affected.
 */
class TransferError extends Error {
  constructor(what: string, cause: unknown) {
    const reason = describeIpcError(rootCause(cause)).replace(/\.$/, "");
    super(t("{what} ({reason})", { what, reason }), { cause });
  }
}

function rootCause(err: unknown): unknown {
  return err instanceof TransferError ? rootCause(err.cause) : err;
}

/** Why a pass failed, kept until a pass of the same kind succeeds. */
interface PassFailure {
  message: string;
  /** The server was out of reach, as opposed to answering with an error. */
  offline: boolean;
}

/** What went wrong, without the full stop that messages from Rust lack anyway. */
const reasonOf = (err: unknown): string => describeIpcError(err).replace(/[.\s]+$/, "");

/** The first three names, and how many more there are. */
function namesOf(names: string[]): string {
  const first = names.slice(0, 3).join(", ");
  const rest = names.length - 3;
  return rest > 0
    ? tn(rest, "{names} and {n} more", "{names} and {n} more", { names: first })
    : first;
}

export interface SyncEngineOptions {
  providerId: string;
  projectId: string;
  /** Provider-side identifier of the remote root folder backing this project. */
  rootId: string;
  /** User's Typeward projects root — usually `~/Documents/Typeward`. */
  projectsRoot: string;
  /** Actual local project/cache root opened by the editor. */
  cacheRoot?: string;
  /** The project's main file, which tells its compiled PDF from a figure. */
  rootFile?: string;
  /** Default poll interval; providers can override per call. */
  pollIntervalMs?: number;
  /**
   * Called for each project file right after it was written, replaced or removed
   * on disk, with its project-relative path. An open editor holds older text by
   * then, and a long pass must not leave it like that until the end. A conflict
   * over the file is on record by that time, see `isInConflict`.
   */
  onPulled?: (rootPath: string, relPath: string) => void;
}

/** Project-relative files or folders the user changed outside the save path. */
export interface LocalPathChange {
  /** Paths with new content: created, imported, copied, or the new name after a move. */
  changed?: string[];
  /** Paths that no longer exist: deleted, or the old name after a move. */
  removed?: string[];
}

export interface PullPassResult {
  applied: number;
  conflicts: SyncConflict[];
  nextCursor: string;
}

const DEFAULT_POLL_MS = 60_000;
// Coalesce a burst of saves into one upload pass; retry a failed push later.
const PUSH_DEBOUNCE_MS = 1_500;
const PUSH_RETRY_MS = 15_000;
const PUSH_RETRY_MAX_MS = 5 * 60_000;
// Aborted replays of one delta page tolerated before it's processed in
// salvage mode (failing entries become persisted pending-retries and the
// cursor advances past the page).
const PULL_PAGE_MAX_ATTEMPTS = 3;
// Another program may write a file in several steps. A file it touched is looked
// at again and again, and taken for finished once it stayed the same.
const LOOK_INTERVAL_MS = 3_000;
const LOOKS_UNCHANGED = 2;
// An empty file is mostly a program between emptying and filling it. Many files
// at once are a copy or a branch switch in progress, perhaps to be undone soon.
const LOOKS_UNCHANGED_SLOW = 6;
const MANY_FILES = 50;
// A file that cannot be read for a minute is reported instead of awaited.
const LOOKS_UNREADABLE = 20;
// More files than this going missing at once is not taken for the user deleting
// them: a folder can also be emptied by accident, or by another program.
const MAX_UNASKED_DELETIONS = 10;
// How often one file is compared and sent again within a pass while the other
// side keeps changing it, before it is left for a later pass.
const MAX_SETTLE_ATTEMPTS = 3;

interface SyncedFileState {
  id: string;
  relPath: NormalizedRelPath;
  /** Remote revision whose content has `hash`; absent when the server gave none. */
  rev?: string;
  hash: string;
  size: number;
  mtimeMs: number;
}

interface PendingRetryEntry {
  relPath: NormalizedRelPath;
  /** Why it could not be applied, in English. The sync badge translates it. */
  reason: string;
  /** What goes into `reason` when it is a text of the app and not of the system. */
  values?: Values;
}

interface SyncStateManifest {
  version: 1;
  files: Record<string, SyncedFileState>;
  /**
   * Changes whose local apply kept failing after their page went into salvage
   * mode (e.g. a remote file named `aux.tex` that Windows refuses to create).
   * Retried at the start of every pull pass. Optional so manifests written
   * before this field existed keep loading.
   */
  pendingRetries?: Record<string, PendingRetryEntry>;
  /**
   * Unresolved conflicts by the path of their `.conflict-*` copy, so they are
   * still offered after a restart. Optional for the same reason.
   */
  conflicts?: Record<string, SyncConflict>;
  /**
   * What the server may hold because of us: the hash of each upload that failed,
   * or `DELETED`, by path. A connection can break after the server did its work
   * and before we hear so. Meeting one of these states later is not a change made
   * by another device. Optional for the same reason.
   */
  unconfirmed?: Record<string, string[]>;
}

/** Stands for a deletion among the `unconfirmed` content hashes. */
const DELETED = "deleted";

export class SyncEngine {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pushTimer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private cursor: string | undefined;
  private syncState: SyncStateManifest | undefined;
  /**
   * Serializes every pass (pull + push) so they never interleave on the
   * shared cursor/cache. `pullNow`, the poll tick, and push drains all chain
   * off this; a rejected pass doesn't poison the chain.
   */
  private chain: Promise<unknown> = Promise.resolve();
  /** Project-relative paths awaiting upload (normalized remote form). */
  private pendingPush = new Set<NormalizedRelPath>();
  /**
   * Paths awaiting deletion on the server, each with the uploads that must land
   * first. After a rename the server must hold the new name before it loses the
   * old one, or a failure in between leaves the content on this device only.
   */
  private pendingDelete = new Map<NormalizedRelPath, Set<NormalizedRelPath>>();
  /** Those of them that nobody asked for: the files were found missing. */
  private unasked = new Set<NormalizedRelPath>();
  /**
   * Flipped by `stop()`; a late pass that was already in flight when teardown
   * ran checks this before writing status or persisting state so it can't
   * resurrect a cleared badge or clobber a replacement engine's manifest.
   */
  private dead = false;
  /**
   * Consecutive drainPush failures — grows the retry delay exponentially so a
   * permanently failing upload (offline laptop, revoked token) doesn't fire a
   * network attempt and flip the badge to error every 15s forever. No terminal
   * give-up on auth-looking errors: error shapes are stringly through the
   * IPC/provider layers and a false positive would silently stop sync.
   */
  private pushFailures = 0;
  /**
   * Consecutive aborted attempts of the delta page fetched at a given cursor.
   * The first PULL_PAGE_MAX_ATTEMPTS failures abort without advancing the
   * cursor so transients never lose a revision; after that the page runs in
   * salvage mode. In-memory on purpose — a restart earns the page a fresh set
   * of transient-friendly attempts.
   */
  private pageFailure: { cursor: string | null; attempts: number } | null = null;

  /** Why the last pull and the last push failed, null once one succeeded. A
   * successful push must not hide that nothing arrives, nor the other way round. */
  private readonly failed: { pull: PassFailure | null; push: PassFailure | null } = {
    pull: null,
    push: null,
  };

  /** Files another program touched, with how they looked and for how long. */
  private readonly noticed = new Map<NormalizedRelPath, { stamp: string; looks: number }>();
  private lookTimer: ReturnType<typeof setTimeout> | null = null;
  /** Some of them differ from the server, and wait until they stop changing. */
  private changesWait = false;
  /** The watcher lost track, so every file has to be looked at. */
  private lookAtAll = false;
  /** A `.conflict-*` file changed outside, so the list may no longer be right. */
  private conflictCopyTouched = false;

  /** Whether `adoptLegacyStateDir` has already run for this engine. */
  private stateDirAdopted = false;

  constructor(
    private readonly provider: CloudFsProvider,
    private readonly opts: SyncEngineOptions,
  ) {}

  cacheRoot(): string {
    return this.opts.cacheRoot ??
      projectCacheRoot(this.opts.projectsRoot, this.opts.providerId, this.opts.projectId);
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      // Both halves of the sync baseline (cursor + sync-state manifest) must
      // load from disk, or NOT start — an existing-but-unreadable cursor or
      // manifest that gets laundered into a clean slate forces a destructive
      // whole-project re-sync (an undefined cursor makes a poll-and-diff
      // provider emit zero deletions, resurrecting remotely-deleted files; an
      // empty manifest drops conflict detection).
      // Queued like a pass, so a change that arrives meanwhile runs after it.
      await this.runExclusive(async () => {
        await this.ensureCursorLoaded();
        await this.ensureSyncStateLoaded();
        // Whatever an interrupted transfer left behind; nothing refers to it.
        const staging = stagingDir(this.cacheRoot(), this.opts.providerId);
        await remove(staging, { recursive: true }).catch(() => {});
      });
    } catch (err) {
      // Back out (clearing `running` so a later start() can retry on project
      // reopen / re-instantiation) and surface the error on the badge.
      this.running = false;
      recordError(
        "cloud-sync",
        `sync baseline load failed for ${this.opts.projectId}`,
        err,
      );
      if (this.dead) return;
      const message = t("{reason}. Select Sync now to try again.", { reason: reasonOf(err) });
      setSyncPhase(this.opts.providerId, this.opts.projectId, "error", message);
      return;
    }
    if (!this.running) return;
    this.publishConflicts();
    // The pull is queued ahead of the comparison, so a file another device
    // added in the meantime is already known when it runs.
    inBackground(this.tick());
    inBackground(this.reconcileLocalChanges());
  }

  /**
   * Stop the engine and wait for any in-flight pull/push pass to drain, so a
   * late pass can't write status or persist cache/manifest state after teardown
   * (which would resurrect a cleared badge or race a replacement engine sharing
   * the same cache). Idempotent.
   */
  async stop(): Promise<void> {
    this.dead = true;
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pushTimer) {
      clearTimeout(this.pushTimer);
      this.pushTimer = null;
    }
    if (this.lookTimer) {
      clearTimeout(this.lookTimer);
      this.lookTimer = null;
    }
    // Drain the in-flight pass; the chain resolves even on a rejected pass.
    try {
      await this.chain;
    } catch {
      // A failing pass doesn't block teardown.
    }
    setSyncPhase(this.opts.providerId, this.opts.projectId, "idle");
  }

  /**
   * Do now what the timers would do later: fetch, compare the project folder,
   * and send. Resolves when all of it was tried; the status says how it went.
   */
  async syncNow(): Promise<void> {
    if (this.dead) return;
    // The records could not be read when the project opened.
    if (!this.running) await this.start();
    else await this.tick();
    if (!this.running) return;
    await this.reconcileLocalChanges();
    if (this.pushTimer) {
      clearTimeout(this.pushTimer);
      this.pushTimer = null;
    }
    this.pushFailures = 0;
    await this.drainPush();
  }

  /**
   * Compare the project folder with the sync state and queue what differs. This
   * is what recovers a push lost to a project switch, an offline save or a quit,
   * and what picks up files that were added, renamed or deleted while no engine
   * was running. Without it they would stay on this device, unannounced.
   */
  private async reconcileLocalChanges(): Promise<void> {
    try {
      await this.runExclusive(() => this.reconcilePass());
    } catch (err) {
      recordError(
        "cloud-sync",
        `startup reconcile failed for ${this.opts.projectId}`,
        err,
      );
    }
  }

  private async reconcilePass(): Promise<void> {
    if (!this.running) return;
    const { listing, uploads, missing } = await this.compareFolder();
    if (!this.running) return;
    await this.restoreConflicts(listing);
    this.enqueueFound(uploads, await this.deletionsToSend(missing, uploads, listing));
  }

  /** The files whose content is only on this device, conflict copies included. */
  async unsentFiles(): Promise<string[]> {
    return this.runExclusive(async () => {
      await this.ensureSyncStateLoaded();
      const { listing, uploads } = await this.compareFolder();
      return [...uploads, ...listing.relPaths.filter((rel) => parseConflictCopy(rel))];
    });
  }

  /**
   * How the project folder differs from what was synced. `sizeAndDate` trusts a
   * file that still has the recorded size and date, which is enough to follow
   * another program and much cheaper than reading everything.
   */
  private async compareFolder(sizeAndDate = false): Promise<{
    listing: LocalListing;
    uploads: NormalizedRelPath[];
    missing: NormalizedRelPath[];
  }> {
    const { files } = this.syncState!;
    const listing = await listLocalFiles(this.cacheRoot());
    const uploads: NormalizedRelPath[] = [];
    const missing: NormalizedRelPath[] = [];
    for (const known of Object.values(files)) {
      if (this.dead) break;
      const rel = known.relPath;
      try {
        if (sizeAndDate && (await this.stampOf(rel)) === recordedStamp(known)) continue;
        const local = await readLocalFile(this.abs(rel));
        if (!local) missing.push(rel);
        else if (!this.isUnedited(known, local)) uploads.push(rel);
      } catch {
        // Unreadable right now: let the push try, retry, and say so on the badge.
        uploads.push(rel);
      }
    }

    const listed = new Set(listing.relPaths);
    const knownByKey = new Map(Object.keys(files).map((rel) => [pathKey(rel), rel]));
    const compiled = compiledPdfs(listing.relPaths, this.opts.rootFile);
    for (const rel of listing.relPaths) {
      if (files[rel] || isSyncIgnored(rel) || compiled.has(rel)) continue;
      // On a disk that ignores letter case this can be a synced file whose name
      // the server spells differently.
      const twin = knownByKey.get(pathKey(rel));
      if (twin && !listed.has(twin) && (await exists(this.abs(twin)))) continue;
      uploads.push(normalizeRemoteRelPath(rel));
    }
    return { listing, uploads, missing };
  }

  /**
   * Which of the files missing here to delete on the server. Files that vanish
   * look the same whether the user deleted them, a drive was pulled out or a
   * program went wrong, and the server may hold the only other copy. So nothing
   * is deleted on the word of an incomplete listing, and when many files or all
   * of them are gone the user is asked first.
   */
  private async deletionsToSend(
    missing: NormalizedRelPath[],
    uploads: NormalizedRelPath[],
    listing: LocalListing,
  ): Promise<NormalizedRelPath[]> {
    if (missing.length === 0) {
      this.hold([]);
      return [];
    }
    const { files } = this.syncState!;
    // The comparison took a while, and a program that deletes a folder may have
    // gone on meanwhile. What counts is how many files are missing by now.
    const absent: NormalizedRelPath[] = [];
    for (const { relPath } of Object.values(files)) {
      if (await this.isGone(relPath)) absent.push(relPath);
    }
    // Looked up last: a drive that went away during the comparison made every
    // file after that moment look deleted.
    if (!listing.complete || !(await safeExists(projectFilePath(this.cacheRoot())))) return [];
    const nothingLeft = absent.length === Object.keys(files).length;
    const isMany = (count: number) => count > MAX_UNASKED_DELETIONS || (nothingLeft && count > 0);
    // Without those deleted in the app, or because the user has said so.
    const gone = absent.filter((rel) => !this.pendingDelete.has(rel) || this.unasked.has(rel));
    let lost: NormalizedRelPath[] = [];
    if (isMany(gone.length)) {
      // A file that has another name now is not lost, whether that name is still
      // to be uploaded or synced already.
      const contents = new Set<string>();
      for (const rel of uploads) {
        const local = files[rel] ? null : await readLocalFile(this.abs(rel)).catch(() => null);
        if (local) contents.add(local.hash);
      }
      const notAsSynced = new Set<string>([...absent, ...uploads]);
      for (const { relPath, hash } of Object.values(files)) {
        if (!notAsSynced.has(relPath)) contents.add(hash);
      }
      lost = gone.filter((rel) => !contents.has(files[rel].hash));
      if (!isMany(lost.length)) lost = [];
    }
    for (const rel of lost) this.pendingDelete.delete(rel);
    this.hold(lost);
    return missing.filter((rel) => gone.includes(rel) && !lost.includes(rel));
  }

  /** Show which deletions wait for the user, and ask when they are new. */
  private hold(relPaths: string[]): void {
    if (this.dead) return;
    const { providerId, projectId } = this.opts;
    const held = () => getSyncStatus(providerId, projectId).heldDeletions;
    const heldBefore = held().length;
    setHeldDeletions(providerId, projectId, relPaths);
    if (relPaths.length === 0 || heldBefore > 0) return;
    notifyChoice(
      tn(
        relPaths.length,
        "{n} file is missing from this project",
        "{n} files are missing from this project",
      ),
      t("Typeward has not deleted anything on the server. Choose whether to get the files back or to delete them there too."),
      [{ label: t("Choose"), run: () => setSyncDialog("missing-files") }],
      () => held().length === 0,
    );
  }

  /** Drop held deletions that a pull or another program has settled. */
  private async refreshHeld(): Promise<void> {
    const held = getSyncStatus(this.opts.providerId, this.opts.projectId).heldDeletions;
    if (held.length === 0) return;
    const still: string[] = [];
    for (const rel of held) {
      // One that cannot be looked at stays in the question: nothing would bring
      // it back there. Sending the deletion looks once more.
      const isBack = await exists(this.abs(rel)).catch(() => false);
      if (this.syncState!.files[rel] && !isBack) still.push(rel);
    }
    this.hold(still);
  }

  /** A file that cannot be looked at is not known to be gone. */
  private async isGone(rel: string): Promise<boolean> {
    return !(await exists(this.abs(rel)).catch(() => true));
  }

  /** The user's answer about the held deletions. The next sync carries it out. */
  async answerHeldDeletions(answer: "delete" | "restore"): Promise<void> {
    await this.runExclusive(async () => {
      await this.refreshHeld();
      const status = getSyncStatus(this.opts.providerId, this.opts.projectId);
      const held = normalizeAll(status.heldDeletions);
      if (answer === "delete") {
        this.enqueue([], held);
      } else {
        // Without its record a file is new to this device. The server does not
        // report it again by itself, so ask for it like for one that failed.
        const { files, unconfirmed } = this.syncState!;
        const retries = (this.syncState!.pendingRetries ??= {});
        for (const rel of held) {
          delete files[rel];
          delete unconfirmed?.[rel];
          retries[rel] = { relPath: rel, reason: msg("not downloaded yet"), values: {} };
        }
        await this.persistSyncState();
      }
      this.hold([]);
    });
  }

  /**
   * Another program, or the app outside its save path, changed files on disk.
   * Undefined means that any file may have changed. What turns out to be a new
   * state is queued once the program seems to be done with it.
   */
  noteDiskChanges(relPaths: string[] | undefined): void {
    if (!this.running) return;
    if (relPaths) {
      for (const rel of this.withoutPrivate(relPaths)) this.notice(rel);
      if (relPaths.some((rel) => parseConflictCopy(rel))) this.conflictCopyTouched = true;
    } else {
      this.lookAtAll = true;
    }
    this.lookSoon();
  }

  private notice(rel: NormalizedRelPath): void {
    if (!this.noticed.has(rel)) this.noticed.set(rel, { stamp: "", looks: 0 });
  }

  private lookSoon(): void {
    const work = this.noticed.size > 0 || this.lookAtAll || this.conflictCopyTouched;
    if (!work || !this.running || this.lookTimer) return;
    this.lookTimer = setTimeout(() => {
      this.lookTimer = null;
      void this.runExclusive(() => this.lookPass())
        .finally(() => this.lookSoon())
        .catch((err) => recordError("cloud-sync", "looking at changed files failed", err));
    }, LOOK_INTERVAL_MS);
  }

  /** Look at the noticed files, and queue the ones that stopped changing. */
  private async lookPass(): Promise<void> {
    if (!this.running) return;
    if (this.conflictCopyTouched) {
      this.conflictCopyTouched = false;
      await this.restoreConflicts(await listLocalFiles(this.cacheRoot()));
    }
    if (this.lookAtAll) {
      this.lookAtAll = false;
      const { uploads, missing } = await this.compareFolder(true);
      for (const rel of [...uploads, ...missing]) this.notice(rel);
    }

    const uploads: NormalizedRelPath[] = [];
    const missing: NormalizedRelPath[] = [];
    let listing: LocalListing | undefined;
    const list = async () => (listing ??= await listLocalFiles(this.cacheRoot()));
    const isOutput = this.compiledPdfTest(list);
    let own: Set<string> | undefined;
    // The watcher also reports links and what is behind them, and a link can lead
    // to any file on the disk. The listing leaves them out.
    const mayUpload = async (rel: NormalizedRelPath) =>
      !!this.syncState!.files[rel] ||
      (own ??= new Set((await list()).relPaths.map(pathKey))).has(pathKey(rel));
    // Folders found on the way add their files to the map, and the loop meets
    // those too.
    for (const [rel, seen] of this.noticed) {
      if (!this.running) return;
      try {
        const stamp = await this.stampOf(rel);
        const known = this.syncState!.files[rel];
        if (stamp === FOLDER || (stamp === MISSING && !known)) {
          if (stamp === FOLDER) for (const file of await this.filesAt(rel)) this.notice(file);
          this.noticeSyncedAt(rel);
          this.noticed.delete(rel);
          continue;
        }
        if (!(await this.isNews(rel, stamp, isOutput))) {
          this.noticed.delete(rel);
          continue;
        }
        const looks = seen.stamp === stamp ? seen.looks + 1 : 1;
        this.noticed.set(rel, { stamp, looks });
        const slow = stamp.startsWith("0:") || this.noticed.size > MANY_FILES;
        if (looks < (slow ? LOOKS_UNCHANGED_SLOW : LOOKS_UNCHANGED)) continue;
        if (stamp === MISSING) {
          missing.push(rel);
          continue;
        }
        const local = await readLocalFile(this.abs(rel));
        if (local && this.isUnedited(known, local)) known!.mtimeMs = local.mtimeMs;
        else if (local && (await mayUpload(rel))) uploads.push(rel);
        this.noticed.delete(rel);
      } catch {
        // Still open in the program that writes it, or gone between two
        // questions about it. After a while the upload may fail over it, which
        // puts the reason on the badge.
        const looks = seen.looks + 1;
        this.noticed.set(rel, { stamp: seen.stamp, looks });
        if (looks < LOOKS_UNREADABLE) continue;
        this.noticed.delete(rel);
        if (await mayUpload(rel)) uploads.push(rel);
      }
    }
    // Queued before the deletions are judged, which can fail.
    this.enqueue(uploads);
    this.enqueueFound(uploads, await this.settledDeletions(missing, uploads));
    await this.refreshHeld();
    const wasWaiting = this.changesWait;
    this.changesWait = this.noticed.size > 0;
    if (wasWaiting || this.changesWait) this.settlePhaseAfterPass();
  }

  /**
   * Notice the synced files behind a path that is a folder or gone. The server
   * can spell them differently than this disk, which the watcher goes by.
   */
  private noticeSyncedAt(rel: NormalizedRelPath): void {
    const key = pathKey(rel);
    for (const { relPath } of Object.values(this.syncState!.files)) {
      const other = pathKey(relPath);
      if (other === key || other.startsWith(`${key}/`)) this.notice(relPath);
    }
  }

  /**
   * The noticed deletions that can be judged by now. A renamed file is a missing
   * name and a new one, and a program that replaces a file deletes it for a
   * moment, so they wait until everything else has settled.
   */
  private async settledDeletions(
    missing: NormalizedRelPath[],
    uploads: NormalizedRelPath[],
  ): Promise<NormalizedRelPath[]> {
    if (missing.length === 0 || this.noticed.size > missing.length) return [];
    const now = await this.compareFolder(true);
    const isOutput = this.compiledPdfTest(async () => now.listing);
    const held = getSyncStatus(this.opts.providerId, this.opts.projectId).heldDeletions;
    const judged = new Set<string>([...missing, ...held]);
    const unseen: NormalizedRelPath[] = [];
    for (const rel of [...now.uploads, ...now.missing]) {
      if (judged.has(rel) || uploads.includes(rel)) continue;
      if (this.pendingPush.has(rel) || this.pendingDelete.has(rel) || (await isOutput(rel))) continue;
      unseen.push(rel);
    }
    if (unseen.length > 0) {
      for (const rel of unseen) this.notice(rel);
      return [];
    }
    const gone = now.missing.filter((rel) => judged.has(rel));
    const found = await this.deletionsToSend(gone, now.uploads, now.listing);
    const { heldDeletions } = getSyncStatus(this.opts.providerId, this.opts.projectId);
    for (const rel of missing) {
      // Without an answer the folder could not be read well enough. That often
      // passes, so ask again for a while.
      const answered = found.includes(rel) || heldDeletions.includes(rel);
      if (answered || this.noticed.get(rel)!.looks >= LOOKS_UNREADABLE) this.noticed.delete(rel);
    }
    return found;
  }

  /** How a file looks from outside. Equal stamps mean nobody touched it. */
  private async stampOf(rel: NormalizedRelPath): Promise<string> {
    const abs = this.abs(rel);
    if (!(await exists(abs))) return MISSING;
    const info = await stat(abs);
    return info.isDirectory ? FOLDER : `${info.size}:${info.mtime?.getTime() ?? 0}`;
  }

  /** Whether what is on disk is something the server should hear about. */
  private async isNews(
    rel: NormalizedRelPath,
    stamp: string,
    isOutput: (rel: string) => Promise<boolean>,
  ): Promise<boolean> {
    // Our own saves, renames and deletions are queued when they happen.
    if (this.pendingPush.has(rel) || this.pendingDelete.has(rel)) return false;
    const known = this.syncState!.files[rel];
    if (known && stamp === recordedStamp(known)) return false;
    if (!known && isSyncIgnored(rel)) return false;
    if (await isOutput(rel)) return false;
    // The same rule for a differently spelled name as in `compareFolder`: the
    // record is under the server's spelling, so that one is looked at.
    const twin = known ? undefined : this.twinOf(rel);
    if (!twin || !(await exists(this.abs(twin))) || !(await this.isRespelled(rel))) return true;
    this.notice(this.syncState!.files[twin].relPath);
    return false;
  }

  /**
   * Tells the PDFs that compiling writes. They change with every build, so even
   * one that is synced is only compared when the project opens or on Sync now.
   */
  private compiledPdfTest(
    list: () => Promise<LocalListing>,
  ): (rel: string) => Promise<boolean> {
    const ofRootFile = compiledPdfs([], this.opts.rootFile);
    let all: Set<string> | undefined;
    return async (rel) => {
      if (!/\.pdf$/i.test(rel)) return false;
      if (ofRootFile.has(rel)) return true;
      all ??= compiledPdfs((await list()).relPaths, this.opts.rootFile);
      return all.has(rel);
    };
  }

  /**
   * Bring the conflict list in line with the `.conflict-*` files on disk: drop
   * the ones the user already deleted, and list copies that have no record (an
   * older version kept none) rather than leave them without a way to resolve
   * them. A copy that is itself synced came from another device as a plain file.
   */
  private async restoreConflicts(listing: LocalListing): Promise<void> {
    const { files } = this.syncState!;
    const conflicts = (this.syncState!.conflicts ??= {});
    let changed = false;
    if (listing.complete) {
      for (const copy of Object.keys(conflicts)) {
        if (await exists(this.abs(copy))) continue;
        delete conflicts[copy];
        changed = true;
      }
    }
    for (const copy of listing.relPaths) {
      const original = parseConflictCopy(copy);
      if (!original || conflicts[copy] || files[copy]) continue;
      conflicts[copy] = {
        relPath: original,
        sidecarRelPath: copy,
        sidecarHolds: "unknown",
        originalMissing: !(await exists(this.abs(original))),
      };
      changed = true;
    }
    if (!changed) return;
    await this.persistSyncState();
    this.publishConflicts();
  }

  async pullNow(): Promise<PullPassResult> {
    return this.runExclusive(async () => {
      await this.ensureCursorLoaded();
      return this.pullPass();
    });
  }

  /**
   * Populate a brand-new cache from existing remote content: download every
   * file, record its sync state (rev + content hash), and persist the
   * post-enumeration cursor. Run once at project creation, BEFORE the engine
   * starts — so the local working copy mirrors the remote and the first poll's
   * delta() continues from the cursor instead of replaying the whole tree as
   * conflicts against a planted starter. Returns the number of files seeded.
   */
  async seedFromRemote(): Promise<number> {
    await this.ensureSyncStateLoaded();
    const { files, cursor } = await this.provider.enumerateFiles(this.opts.rootId);
    for (const file of files) {
      let normRel: NormalizedRelPath;
      try {
        normRel = checkRemoteName(file.relPath);
      } catch {
        // Skip unsafe remote paths (traversal, .typeward, absolute) — same
        // rule the pull path enforces.
        continue;
      }
      const abs = this.abs(normRel);
      const twin = this.twinOf(normRel);
      if (twin && (await exists(abs))) {
        await this.recordPendingRetry(normRel, sameNameError(normRel, twin));
        continue;
      }
      await mkdirParents(abs);
      await this.download(file, abs);
      await this.recordSynced(normRel, file, await readDownload(abs));
    }
    this.cursor = cursor;
    await this.persistCursor(cursor);
    return files.length;
  }

  /**
   * Queue local saves for upload. Called from the save path via the
   * init-layer notifier. Paths that must stay on this device (`.typeward/...`,
   * VCS folders, conflict copies) are silently skipped.
   */
  queuePush(relPaths: string[]): void {
    this.enqueue(this.withoutPrivate(relPaths));
  }

  /** Normalized, and without the paths that never leave this device. */
  private withoutPrivate(relPaths: string[]): NormalizedRelPath[] {
    // The state is absent while the engine still loads it.
    const files = this.syncState?.files ?? {};
    return normalizeAll(relPaths).filter((rel) => files[rel] || !isNeverUploaded(rel));
  }

  /**
   * Queue files the user created, moved or deleted outside the save path. A
   * folder stands for the files in it. The deletions wait for the uploads of the
   * same change, so a rename never passes through a state where the server holds
   * neither name.
   */
  async queueLocalChanges(change: LocalPathChange): Promise<void> {
    if (!this.running) return;
    const changed = normalizeAll(change.changed ?? []);
    // A new name that cannot be synced has no upload to wait for. The server
    // then keeps the old name rather than nothing.
    const allSyncable = changed.length === (change.changed?.length ?? 0);
    const removed = allSyncable ? normalizeAll(change.removed ?? []) : [];
    try {
      // Behind the running pass: an upload still in flight for the old name is
      // in the sync state by the time its removal is looked up.
      await this.runExclusive(() => this.localChangePass(changed, removed));
    } catch (err) {
      recordError("cloud-sync", `queueing file changes failed for ${this.opts.projectId}`, err);
    }
  }

  private async localChangePass(
    changed: NormalizedRelPath[],
    removed: NormalizedRelPath[],
  ): Promise<void> {
    if (!this.running) return;
    const isGone = (rel: string) =>
      removed.some((root) => rel === root || rel.startsWith(`${root}/`));
    const gone = Object.keys(this.syncState!.files).filter(isGone) as NormalizedRelPath[];
    const uploads = new Set<NormalizedRelPath>();
    for (const rel of changed) {
      for (const file of await this.filesAt(rel)) uploads.add(file);
    }

    const movedTo =
      changed.length === 1 && removed.length === 1
        ? (rel: string) => `${changed[0]}${rel.slice(removed[0].length)}` as NormalizedRelPath
        : undefined;
    // A synced file keeps syncing after its folder moved, even with a name a
    // scan would skip. Otherwise its only copy would go from the server.
    if (movedTo) for (const rel of gone) uploads.add(movedTo(rel));
    await this.relocateConflicts(isGone, movedTo);

    // Renamed again before the first rename was pushed: what waited for the
    // intermediate name now waits for the final one. Deleted instead: nothing
    // is left to wait for.
    for (const [rel, waitsFor] of this.pendingDelete) {
      const remaining = [...waitsFor].filter((upload) => !isGone(upload));
      if (remaining.length === waitsFor.size) continue;
      this.pendingDelete.set(rel, new Set([...remaining, ...uploads]));
    }
    this.enqueue(uploads, gone);
  }

  /** The files a created, copied or moved path stands for. */
  private async filesAt(rel: NormalizedRelPath): Promise<NormalizedRelPath[]> {
    const abs = this.abs(rel);
    if (isNeverUploaded(rel) || !(await exists(abs))) return [];
    if (!(await stat(abs)).isDirectory) return [rel];
    const { relPaths } = await listLocalFiles(this.cacheRoot(), rel);
    return normalizeAll(relPaths.filter((file) => !isSyncIgnored(file)));
  }

  /** Keep conflict records pointing at files that moved; drop deleted copies. */
  private async relocateConflicts(
    isGone: (rel: string) => boolean,
    movedTo: ((rel: string) => string) | undefined,
  ): Promise<void> {
    const conflicts = this.syncState!.conflicts ?? {};
    let changed = false;
    for (const conflict of Object.values(conflicts)) {
      const copyGone = isGone(conflict.sidecarRelPath);
      const fileMoved = movedTo !== undefined && isGone(conflict.relPath);
      if (!copyGone && !fileMoved) continue;
      changed = true;
      delete conflicts[conflict.sidecarRelPath];
      const copy = copyGone ? movedTo?.(conflict.sidecarRelPath) : conflict.sidecarRelPath;
      // Deleted, or renamed into an ordinary file: the user has settled it.
      if (!copy || !parseConflictCopy(copy)) continue;
      conflicts[copy] = {
        ...conflict,
        sidecarRelPath: copy,
        relPath: fileMoved ? movedTo(conflict.relPath) : conflict.relPath,
      };
    }
    if (!changed) return;
    await this.persistSyncState();
    this.publishConflicts();
  }

  /**
   * Settle one conflict: keep the file as it is, or replace it with the
   * conflict copy. Works on bytes, and deletes the copy only after the file is
   * known to hold them. The result is queued for upload.
   *
   * `shownHash` is the hash of the file the user was asked about, null when there
   * was none. Sync goes on while the question is on screen, and a version that
   * arrived meanwhile must not be discarded by an answer about the one before.
   */
  async resolveConflict(
    sidecarRelPath: string,
    keep: "original" | "copy",
    shownHash: string | null,
  ): Promise<void> {
    await this.runExclusive(async () => {
      await this.ensureSyncStateLoaded();
      const conflict = this.syncState!.conflicts?.[sidecarRelPath];
      if (!conflict) return;
      const original = await readLocalFile(this.abs(conflict.relPath));
      if ((original?.hash ?? null) !== shownHash) {
        throw new Error(t("The file changed in the meantime. Look at both versions, then choose again."));
      }
      const copyAbs = this.abs(conflict.sidecarRelPath);
      const copy = await readLocalFile(copyAbs);
      if (keep === "copy") {
        if (!copy) {
          throw new Error(t('"{file}" is no longer in the project folder.', { file: sidecarRelPath }));
        }
        await writeVerified(this.abs(conflict.relPath), copy, this.stagingPath());
        this.noteResolvedWith(conflict);
      }
      if (copy) await remove(copyAbs);
      delete this.syncState!.conflicts![sidecarRelPath];
      await this.persistSyncState();
      this.publishConflicts();
      this.queuePush([conflict.relPath]);
    });
  }

  /** Queue uploads, and deletions that have to wait for all of them. */
  private enqueue(
    uploads: Iterable<NormalizedRelPath>,
    deletions: Iterable<NormalizedRelPath> = [],
  ): void {
    if (!this.running) return;
    const batch = [...uploads];
    let added = false;
    for (const rel of batch) {
      if (this.pendingPush.has(rel)) continue;
      this.pendingPush.add(rel);
      added = true;
    }
    for (const rel of deletions) {
      const waitsFor = this.pendingDelete.get(rel);
      if (!waitsFor) added = true;
      this.pendingDelete.set(rel, new Set([...(waitsFor ?? []), ...batch]));
      this.unasked.delete(rel);
    }
    if (added) this.armPush(PUSH_DEBOUNCE_MS);
  }

  /** Queue what was found on disk, as opposed to what the user did in the app. */
  private enqueueFound(uploads: NormalizedRelPath[], deletions: NormalizedRelPath[]): void {
    this.enqueue(uploads, deletions);
    for (const rel of deletions) this.unasked.add(rel);
  }

  private armPush(delay: number): void {
    if (this.pushTimer) clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      inBackground(this.drainPush());
    }, delay);
  }

  private retryPushSoon(): void {
    this.pushFailures = 0;
    if (this.running && this.hasPendingPush()) this.armPush(PUSH_DEBOUNCE_MS);
  }

  private hasPendingPush(): boolean {
    return this.pendingPush.size + this.pendingDelete.size > 0;
  }

  private runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private noteFailure(kind: "pull" | "push", err: unknown): void {
    this.failed[kind] = {
      message: t("{reason}. Typeward tries again by itself.", { reason: reasonOf(err) }),
      offline: isNetworkShapedError(ipcErrorText(rootCause(err))),
    };
    this.settlePhaseAfterPass();
  }

  private async download(file: RemoteFile, absPath: string): Promise<void> {
    try {
      await this.provider.downloadFile(file, absPath);
    } catch (err) {
      throw new TransferError(t('Couldn\'t download "{file}"', { file: file.relPath }), err);
    }
  }

  /**
   * Show the unresolved conflicts and, when a pass just found the first ones,
   * raise a toast that stays until one of them is resolved, because from then
   * on its text is wrong (the badge itself deliberately stays non-live, see its
   * comment). Later passes that add more stay quiet: the badge already shows the
   * count.
   */
  private publishConflicts(announce = false): void {
    // A stopped engine would re-insert the status entry that teardown is about
    // to delete, stranding a phantom conflict badge on a closed project.
    if (this.dead) return;
    const { providerId, projectId } = this.opts;
    const conflicts = Object.values(this.syncState?.conflicts ?? {});
    const shown = () => getSyncStatus(providerId, projectId).conflicts;
    const shownBefore = shown().length;
    const key = `sync-conflict:${providerId}:${projectId}`;
    setConflicts(providerId, projectId, conflicts);
    if (conflicts.length === 0 && shownBefore > 0) {
      const entry = notifications().find((n) => n.key === key);
      if (entry) dismissNotification(entry.id);
    }
    if (!announce || shownBefore > 0 || conflicts.length === 0) return;
    const rest = conflicts.length - 1;
    const title = t('Sync conflict in "{file}"', { file: conflicts[0].relPath });
    const outcome = describeOutcome(conflicts[0]);
    const others = tn(
      rest,
      "{n} more file has a conflict too.",
      "{n} more files have a conflict too.",
    );
    const body = rest > 0 ? `${outcome} ${others}` : outcome;
    pushNotification({ kind: "err", title, body, key });
    notifyChoice(
      title,
      body,
      [{ label: t("Resolve##a conflict"), run: () => setSyncDialog("conflicts") }],
      () => {
        const open = new Set(shown().map((c) => c.sidecarRelPath));
        return !conflicts.every((c) => open.has(c.sidecarRelPath));
      },
    );
  }

  private async tick(): Promise<void> {
    if (!this.running) return;
    try {
      await this.runExclusive(async () => {
        if (this.running) await this.pullPass();
      });
    } catch (err) {
      this.noteFailure("pull", err);
    }
    if (!this.running) return;
    // The user can ask for a pull while the regular one runs.
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => inBackground(this.tick()), this.opts.pollIntervalMs ?? DEFAULT_POLL_MS);
  }

  private async drainPush(): Promise<void> {
    try {
      await this.runExclusive(() => this.pushPass());
    } catch (err) {
      this.noteFailure("push", err);
      // Leave the failed paths queued and retry on an exponential backoff
      // (base 15s, doubling to a 5-minute cap).
      const delay = Math.min(PUSH_RETRY_MS * 2 ** this.pushFailures, PUSH_RETRY_MAX_MS);
      this.pushFailures++;
      if (this.running && this.hasPendingPush() && !this.pushTimer) this.armPush(delay);
    }
  }

  private async pushPass(): Promise<void> {
    if (!this.running || !this.hasPendingPush()) return;
    // Snapshot + pre-clear (not delete-per-success) so a queuePush for a path
    // whose stale upload is in flight re-adds it to the emptied set and
    // re-arms the debounce for the newer save.
    const uploads = [...this.pendingPush];
    const deletions = [...this.pendingDelete];
    this.pendingPush.clear();
    this.pendingDelete.clear();
    setSyncPhase(this.opts.providerId, this.opts.projectId, "pushing");
    // Attempt every item: one permanently failing upload (an oversized file, a
    // provider-rejected name) must not head-of-line-block the rest of the
    // queue. Only the failed items re-queue; the aggregate rethrow still arms
    // drainPush's backoff.
    const failures: { rel: NormalizedRelPath; err: unknown; isDeletion: boolean }[] = [];
    const vanished = new Set<NormalizedRelPath>();
    try {
      for (const rel of uploads) {
        // Closing the project must not wait for the whole queue. The next
        // start compares the folder again and finds what is left.
        if (!this.running) return;
        try {
          if (!(await this.uploadLocal(rel))) vanished.add(rel);
        } catch (err) {
          failures.push({ rel, err, isDeletion: false });
          this.pendingPush.add(rel);
        }
      }
      for (const [rel, waitsFor] of deletions) {
        if (!this.running) return;
        // The file that was to replace this one is gone, and nobody told us it
        // was deleted. Keep the server's copy until the whole folder was looked
        // at, which shows where the content went.
        if ([...waitsFor].some((upload) => vanished.has(upload))) continue;
        const waiting = [...waitsFor].filter((upload) => this.pendingPush.has(upload));
        if (waiting.length > 0) {
          this.pendingDelete.set(rel, new Set(waiting));
          continue;
        }
        try {
          await this.deleteRemote(rel);
        } catch (err) {
          failures.push({ rel, err, isDeletion: true });
          this.pendingDelete.set(rel, new Set());
        }
      }
    } finally {
      this.publishConflicts(true);
      if (vanished.size > 0) {
        this.lookAtAll = true;
        this.lookSoon();
      }
    }
    if (failures.length > 0) {
      const { isDeletion, err } = failures[0];
      const alike = failures.filter((f) => f.isDeletion === isDeletion);
      const names = namesOf(alike.map((f) => t('"{name}"', { name: f.rel })));
      throw new TransferError(
        isDeletion
          ? t("Couldn't delete {names} on the server", { names })
          : t("Couldn't upload {names}", { names }),
        err,
      );
    }
    this.pushFailures = 0;
    this.failed.push = null;
    this.settlePhaseAfterPass();
  }

  /**
   * Send one local file up, on the condition that the server still holds what
   * we last synced (or nothing, for a new file). When it does not, compare both
   * versions right away and try again with whatever that left here. Resolves to
   * false when there is no local file to send.
   */
  private async uploadLocal(rel: NormalizedRelPath): Promise<boolean> {
    for (let attempt = 0; attempt < MAX_SETTLE_ATTEMPTS; attempt++) {
      const local = await readLocalFile(this.abs(rel));
      // Gone again. Whether to delete it on the server too is decided where a
      // possible new name of it is known.
      if (!local) return false;
      const known = this.syncState!.files[rel];
      if (this.isUnedited(known, local)) return true;
      if (!known || known.rev) {
        try {
          const uploaded = await this.provider.uploadFile(
            this.opts.rootId,
            rel,
            local.bytes,
            known?.rev ? { kind: "unchanged", rev: known.rev } : { kind: "create" },
          );
          await this.recordSynced(rel, uploaded, local);
          // Saved again while the bytes were in transit.
          if ((await readLocalFile(this.abs(rel)))?.hash !== local.hash) this.queuePush([rel]);
          return true;
        } catch (err) {
          if (!(err instanceof RemoteChangedError)) {
            await this.noteUnconfirmed(rel, local.hash);
            throw err;
          }
        }
      }
      await this.settleWithRemote(rel);
    }
    throw new Error(t('"{file}" keeps changing on the server.', { file: rel }));
  }

  /** Delete one file on the server that was deleted or renamed here. */
  private async deleteRemote(rel: NormalizedRelPath): Promise<void> {
    for (let attempt = 0; attempt < MAX_SETTLE_ATTEMPTS; attempt++) {
      const { files } = this.syncState!;
      const known = files[rel];
      if (!known) return;
      if ((await exists(this.abs(rel))) && !(await this.isRespelled(rel))) {
        // It came back, for example out of the system trash.
        this.queuePush([rel]);
        return;
      }
      const twin = this.twinOf(rel);
      if (twin && files[twin].rev === known.rev) {
        // A server that ignores letter case has one file for both spellings.
        // Deleting the old name would delete the renamed file.
        await this.forget(rel);
        return;
      }
      if (known.rev) {
        try {
          await this.provider.deleteRemoteFile(this.opts.rootId, {
            id: known.id,
            relPath: rel,
            rev: known.rev,
          });
          await this.forget(rel);
          return;
        } catch (err) {
          if (!(err instanceof RemoteChangedError)) {
            await this.noteUnconfirmed(rel, DELETED);
            throw err;
          }
        }
      }
      await this.settleWithRemote(rel);
    }
    throw new Error(t('"{file}" keeps changing on the server.', { file: rel }));
  }

  /** Bring one path up to date with the server outside the regular pull. */
  private async settleWithRemote(rel: NormalizedRelPath): Promise<SyncConflict | undefined> {
    const file = await this.provider.statFile(this.opts.rootId, rel);
    return this.applyChange(
      file ? { kind: "modified", file } : { kind: "removed", relPath: rel },
    );
  }

  /** Another synced path that differs from `rel` only in letter case. */
  private twinOf(rel: string): string | undefined {
    const key = pathKey(rel);
    return Object.keys(this.syncState!.files).find((p) => p !== rel && pathKey(p) === key);
  }

  /**
   * True when `rel` only seems to exist because this disk ignores letter case
   * and holds the file under its twin's spelling (or holds one file for both).
   */
  private async isRespelled(rel: string): Promise<boolean> {
    const twin = this.twinOf(rel);
    if (!twin) return false;
    const listed = new Set((await listLocalFiles(this.cacheRoot())).relPaths);
    return !(listed.has(rel) && listed.has(twin));
  }

  /**
   * The record that applies to `rel` when another device changed only the letter
   * case of a synced name. On a disk that ignores case, the file under the old
   * name is this one, and without its record an unedited old version would count
   * as a local edit and win.
   *
   * Throws when the server has a file under each spelling: this disk has room for
   * one, and its content would replace the other file on the server.
   */
  private async recordOfRespelled(
    rel: NormalizedRelPath,
    file: RemoteFile,
  ): Promise<SyncedFileState | undefined> {
    const twin = this.twinOf(rel);
    if (!twin || !(await exists(this.abs(rel)))) return undefined;
    // Spelled this way on disk already: renamed or created here, not there.
    const { relPaths } = await listLocalFiles(this.cacheRoot());
    if (relPaths.includes(rel)) return undefined;
    const other = await this.provider.statFile(this.opts.rootId, twin);
    // One revision for both is a server that ignores case as well.
    if (other && other.rev !== file.rev) throw sameNameError(rel, twin);
    return this.syncState!.files[twin];
  }

  private async pullPass(): Promise<PullPassResult> {
    setSyncPhase(this.opts.providerId, this.opts.projectId, "pulling");
    await this.ensureSyncStateLoaded();

    const conflicts: SyncConflict[] = [];
    let applied = 0;
    let nextCursor = this.cursor ?? "";
    try {
      applied += await this.retryPendingChanges(conflicts);
      for (;;) {
        const pageCursor = this.cursor ?? null;
        const salvage =
          this.pageFailure !== null &&
          this.pageFailure.cursor === pageCursor &&
          this.pageFailure.attempts >= PULL_PAGE_MAX_ATTEMPTS;
        const result = await this.provider
          .delta(this.opts.rootId, this.cursor, Object.values(this.syncState!.files))
          .catch((err: unknown) => {
            throw new TransferError(t("Couldn't read the project folder on the server"), err);
          });
        for (const change of result.changes) {
          // Closing the project must not wait for the rest, and the folder may
          // be deleted right after. The cursor stays, so the page comes again.
          if (this.dead) return { applied, conflicts, nextCursor };
          const rel = change.kind === "removed" ? change.relPath : change.file.relPath;
          let normRel: NormalizedRelPath;
          try {
            normRel = checkRemoteName(rel);
          } catch (e) {
            // One unsafe/malformed remote entry (e.g. a file literally named
            // ".typeward" or carrying traversal segments) must not wedge the
            // page: refusing the write is correct, but aborting before
            // persistCursor would retry the same page forever and stall sync
            // for the whole project. Skip it and move on.
            recordError("cloud-sync", `skipped unsafe remote entry ${rel}`, e);
            continue;
          }
          try {
            const conflict = await this.applyChange(change);
            if (conflict) conflicts.push(conflict);
            else applied++;
          } catch (err) {
            // An operational failure (download, disk, sync-state write) aborts
            // the page — the cursor stays at the last good page and the next
            // pull replays the missed revision — until the SAME page has
            // aborted PULL_PAGE_MAX_ATTEMPTS times. Then it runs in salvage
            // mode: the failing entry becomes a persisted pending-retry and
            // the page completes, so one deterministically-poisoned file
            // (e.g. a remote `aux.tex` on Windows) can't wedge the whole
            // project's sync forever.
            if (!salvage) {
              this.notePageFailure(pageCursor);
              throw err instanceof TransferError
                ? err
                : new TransferError(t('Couldn\'t update "{file}"', { file: normRel }), err);
            }
            await this.recordPendingRetry(normRel, err);
          }
        }
        this.pageFailure = null;
        this.cursor = result.nextCursor;
        nextCursor = result.nextCursor;
        await this.persistCursor(result.nextCursor);
        if (!result.hasMore) break;
      }
    } finally {
      // Also after a failure: changes applied before it are on disk, and pages
      // that already advanced the cursor never replay.
      this.publishConflicts(true);
    }

    this.failed.pull = null;
    // The server is back within reach, so what waited for that can go now.
    if (this.failed.push?.offline) this.retryPushSoon();
    await this.refreshHeld();
    this.settlePhaseAfterPass();
    return { applied, conflicts, nextCursor };
  }

  private notePageFailure(pageCursor: string | null): void {
    this.pageFailure =
      this.pageFailure && this.pageFailure.cursor === pageCursor
        ? { cursor: pageCursor, attempts: this.pageFailure.attempts + 1 }
        : { cursor: pageCursor, attempts: 1 };
  }

  /**
   * Re-attempt every persisted pending-retry entry against what the server
   * holds now, not against the change that failed back then: the file may have
   * been replaced, deleted or recreated since. Success removes the entry;
   * failure keeps it, per entry, so one still-poisoned path can't block the
   * others or the pass. Returns how many entries applied cleanly.
   */
  private async retryPendingChanges(
    conflicts: SyncConflict[],
  ): Promise<number> {
    await this.ensureSyncStateLoaded();
    const pending = this.syncState!.pendingRetries;
    if (!pending) return 0;
    let applied = 0;
    let changed = false;
    for (const entry of Object.values(pending)) {
      if (this.dead) break;
      try {
        const conflict = await this.settleWithRemote(entry.relPath);
        if (conflict) conflicts.push(conflict);
        else applied++;
        delete pending[entry.relPath];
        changed = true;
      } catch (err) {
        const failed = retryEntry(entry.relPath, err);
        if (JSON.stringify(entry) !== JSON.stringify(failed)) {
          pending[entry.relPath] = failed;
          changed = true;
        }
      }
    }
    if (changed) await this.persistSyncState();
    return applied;
  }

  private async recordPendingRetry(normRel: NormalizedRelPath, err: unknown): Promise<void> {
    await this.ensureSyncStateLoaded();
    const pending = (this.syncState!.pendingRetries ??= {});
    pending[normRel] = retryEntry(normRel, err);
    recordError("cloud-sync", `deferred failing remote entry ${normRel} for retry`, err);
    await this.persistSyncState();
  }

  /**
   * Resting phase between passes. Conflicts come first, because only the user
   * can settle them. Then whatever is not synced, as a visible error: a failed
   * pull or push, and entries a pass had to skip. Then changes that are about to
   * be sent. Only without any of these does the project read as synced.
   */
  private settlePhaseAfterPass(): void {
    if (!this.running) return;
    const { providerId, projectId } = this.opts;
    const failure = this.failed.pull ?? this.failed.push;
    if (getSyncStatus(providerId, projectId).conflicts.length > 0) {
      setSyncPhase(providerId, projectId, "conflict", failure?.message);
      return;
    }
    if (failure) {
      setSyncPhase(providerId, projectId, failure.offline ? "offline" : "error", failure.message);
      return;
    }
    const pending = Object.values(this.syncState?.pendingRetries ?? {});
    if (pending.length > 0) {
      setSyncPhase(providerId, projectId, "error", pendingRetrySummary(pending));
      return;
    }
    const waits = this.changesWait || this.hasPendingPush();
    setSyncPhase(providerId, projectId, waits ? "pushing" : "idle");
  }

  /** Bring the local copy in line with one remote change. */
  private async applyChange(change: DeltaChange): Promise<SyncConflict | undefined> {
    await this.ensureSyncStateLoaded();
    // An unsafe path throws here (pullPass pre-validates and skips such entries
    // before applying); falling back to the raw string would thread an
    // unvalidated path into the writes below.
    return change.kind === "removed"
      ? this.applyRemoteRemoval(normalizeRemoteRelPath(change.relPath))
      : this.applyRemoteFile(normalizeRemoteRelPath(change.file.relPath), change.file);
  }

  private async applyRemoteRemoval(rel: NormalizedRelPath): Promise<SyncConflict | undefined> {
    const known = this.syncState!.files[rel];
    // A file that was never synced from here is not the one that was deleted.
    if (!known) return undefined;
    const abs = this.abs(rel);
    const local = await readLocalFile(abs);
    if (local && this.mayBeOurs(rel, DELETED)) {
      // We deleted it there, and it has been restored here since.
      await this.forget(rel);
      this.enqueue([rel]);
      return undefined;
    }
    let conflict: SyncConflict | undefined;
    // After a rename that only changed letter case, this disk has one file for
    // the deleted name and the new one.
    if (local && !(await this.isRespelled(rel))) {
      if (this.isUnedited(known, local)) {
        await remove(abs);
      } else {
        // Moved, not copied, so an edit saved this very moment moves along.
        const copy = await this.freeCopyPath(rel);
        await rename(abs, this.abs(copy));
        conflict = this.noteConflict({
          relPath: rel,
          sidecarRelPath: copy,
          sidecarHolds: "local",
          originalMissing: true,
          copyModifiedAt: local.mtimeMs,
        });
      }
      this.opts.onPulled?.(this.cacheRoot(), rel);
    }
    await this.forget(rel);
    return conflict;
  }

  private async applyRemoteFile(
    rel: NormalizedRelPath,
    file: RemoteFile,
  ): Promise<SyncConflict | undefined> {
    const recorded = this.syncState!.files[rel];
    // Nothing new at this revision: the echo of our own upload, a replayed
    // page, or a file deleted here whose deletion is still queued.
    if (recorded?.rev && recorded.rev === file.rev) return undefined;

    const known = recorded ?? (await this.recordOfRespelled(rel, file));
    const abs = this.abs(rel);
    const incoming = this.stagingPath();
    await mkdirParents(incoming);
    try {
      await this.download(file, incoming);
      const theirs = await readDownload(incoming);

      // The local file is read after the download, and again after anything
      // slow, so an edit saved meanwhile is compared instead of overwritten.
      for (let attempt = 0; attempt < MAX_SETTLE_ATTEMPTS; attempt++) {
        const mine = await readLocalFile(abs);
        if (mine?.hash === theirs.hash) {
          await this.recordSynced(rel, file, theirs);
          return undefined;
        }
        if (theirs.hash === known?.hash || this.mayBeOurs(rel, theirs.hash)) {
          // Only the revision moved, or an upload of ours got there after all.
          // The change made here since still has to go up.
          await this.recordSynced(rel, file, theirs);
          this.enqueue(mine ? [rel] : [], mine ? [] : [rel]);
          return undefined;
        }
        if (!mine) {
          // Nothing may come between the last look at the file and the rename,
          // or a file created here in that moment would be replaced unseen.
          await mkdirParents(abs);
          if (await exists(abs)) continue;
        }
        const remoteMtime = file.modifiedAt ? Date.parse(file.modifiedAt) || 0 : 0;
        if (!mine || this.isUnedited(known, mine)) {
          await rename(incoming, abs);
          this.noteServerVersion(rel, mine?.hash, theirs.hash, remoteMtime);
          this.opts.onPulled?.(this.cacheRoot(), rel);
          await this.recordSynced(rel, file, theirs);
          return undefined;
        }

        // Both sides differ. Without a sync record nothing says which one is
        // older history, so the file on this device is never the one replaced.
        if (!known || decideConflict(mine.mtimeMs, remoteMtime) === "local") {
          const copy = await this.keepCopy(rel, theirs);
          const conflict = this.noteConflict({
            relPath: rel,
            sidecarRelPath: copy.relPath,
            sidecarHolds: "remote",
            originalMissing: false,
            copyModifiedAt: remoteMtime || undefined,
          });
          // Their version is what the server holds, so that is what gets
          // recorded: until our upload succeeds, the file still counts as
          // changed here, and a replayed page has nothing left to do.
          await this.recordSynced(rel, file, theirs);
          this.enqueue([rel]);
          return conflict;
        }

        const copy = await this.keepCopy(rel, mine);
        try {
          if ((await readLocalFile(abs))?.hash !== mine.hash) {
            if (copy.created) await remove(this.abs(copy.relPath));
            continue;
          }
          await rename(incoming, abs);
        } catch (err) {
          // The file still holds our version, so the copy would only pile up.
          if (copy.created) await remove(this.abs(copy.relPath)).catch(() => {});
          throw err;
        }
        this.noteServerVersion(rel, mine.hash, theirs.hash, remoteMtime);
        const conflict = this.noteConflict({
          relPath: rel,
          sidecarRelPath: copy.relPath,
          sidecarHolds: "local",
          originalMissing: false,
          originalHash: theirs.hash,
          originalModifiedAt: remoteMtime || undefined,
          copyModifiedAt: mine.mtimeMs,
        });
        this.opts.onPulled?.(this.cacheRoot(), rel);
        await this.recordSynced(rel, file, theirs);
        return conflict;
      }
      throw new SyncError(msg('"{file}" keeps changing on disk.'), { file: rel });
    } finally {
      await remove(incoming).catch(() => {});
    }
  }

  /**
   * Keep `file` beside `rel` as a `.conflict-*` copy. A pass that fails further
   * on is replayed, so a copy with the same bytes is reused instead of adding
   * one per attempt.
   */
  private async keepCopy(
    rel: NormalizedRelPath,
    file: LocalFile,
  ): Promise<{ relPath: string; created: boolean }> {
    const slash = rel.lastIndexOf("/");
    const dir = rel.slice(0, slash + 1);
    const siblings = await readDir(slash < 0 ? this.cacheRoot() : this.abs(rel.slice(0, slash)));
    for (const { name } of siblings) {
      const copy = `${dir}${name}`;
      if (parseConflictCopy(copy) !== rel || this.syncState!.files[copy]) continue;
      if ((await readLocalFile(this.abs(copy)))?.hash === file.hash) {
        return { relPath: copy, created: false };
      }
    }
    const relPath = await this.freeCopyPath(rel);
    await writeVerified(this.abs(relPath), file, this.stagingPath());
    return { relPath, created: true };
  }

  private async freeCopyPath(rel: NormalizedRelPath): Promise<string> {
    for (let at = Date.now(); ; at++) {
      const copy = suffixWithConflict(rel, at);
      if (!(await exists(this.abs(copy)))) return copy;
    }
  }

  /**
   * The server's version just went into place at `rel` while a conflict on that
   * file is still open. Keep its record truthful: a file that already was the
   * server's version still is, and one that was ours no longer is.
   */
  private noteServerVersion(
    rel: string,
    before: string | undefined,
    after: string,
    modifiedAt: number,
  ): void {
    for (const conflict of Object.values(this.syncState!.conflicts ?? {})) {
      if (conflict.relPath !== rel) continue;
      if (conflict.sidecarHolds === "remote") {
        this.noteConflict({ ...conflict, sidecarHolds: "unknown" });
      } else if (conflict.sidecarHolds === "local" && conflict.originalHash === before) {
        this.noteConflict({
          ...conflict,
          originalMissing: false,
          originalHash: after,
          originalModifiedAt: modifiedAt || undefined,
        });
      }
    }
  }

  /**
   * The copy of `resolved` just became the file. Its other open conflicts get new
   * records, so that they are described anew: "your version is in place" no
   * longer holds unless this copy was yours.
   */
  private noteResolvedWith(resolved: SyncConflict): void {
    for (const conflict of Object.values(this.syncState!.conflicts ?? {})) {
      if (conflict === resolved || conflict.relPath !== resolved.relPath) continue;
      const stillOurs = conflict.sidecarHolds !== "remote" || resolved.sidecarHolds === "local";
      this.noteConflict({
        ...conflict,
        sidecarHolds: stillOurs ? conflict.sidecarHolds : "unknown",
        originalMissing: false,
      });
    }
  }

  /** Whether the user is asked about this file through the conflict list. */
  isInConflict(relPath: string): boolean {
    return Object.values(this.syncState?.conflicts ?? {}).some((c) => c.relPath === relPath);
  }

  /** Stage a conflict record; the caller persists it with the file's new state. */
  private noteConflict(conflict: SyncConflict): SyncConflict {
    (this.syncState!.conflicts ??= {})[conflict.sidecarRelPath] = conflict;
    return conflict;
  }

  /**
   * Adopt a state directory named before provider ids were escaped for the
   * filesystem (`providerStateSegment`). The raw id is a legal directory name
   * on macOS and Linux, so an install that already synced there keeps its
   * cursor and manifest under it, and reading past them would look like a first
   * run — the destructive whole-project re-sync the two loaders below refuse to
   * do. Runs once per engine, ahead of either load.
   *
   * A rename failure propagates: `start()` reports it on the badge and retries
   * on reopen, which beats silently continuing from an empty baseline. The
   * legacy probe cannot throw its way there, though: on Windows the old name is
   * invalid, so `safeExists` swallowing the syntax error is the correct answer.
   */
  private async adoptLegacyStateDir(): Promise<void> {
    if (this.stateDirAdopted) return;
    this.stateDirAdopted = true;
    const legacy = legacyProviderStateDir(this.cacheRoot(), this.opts.providerId);
    const current = providerStateDir(this.cacheRoot(), this.opts.providerId);
    if (legacy === current) return;
    if (!(await safeExists(legacy)) || (await safeExists(current))) return;
    await mkdirParents(current);
    await rename(legacy, current);
  }

  private async ensureCursorLoaded(): Promise<void> {
    if (this.cursor !== undefined) return;
    await this.adoptLegacyStateDir();
    const path = cursorPathForCacheRoot(this.cacheRoot(), this.opts.providerId);
    // A missing cursor is a first run (undefined = full enumerate). But an
    // EXISTING cursor that fails to read must NOT be laundered into undefined:
    // a poll-and-diff provider derives deletions only from the prior snapshot,
    // so an undefined cursor emits zero "removed" changes and resurrects
    // remotely-deleted files. Propagate so start() backs out and retries —
    // the same not-found-vs-read-failure split as ensureSyncStateLoaded.
    if (!(await exists(path))) {
      this.cursor = undefined;
      return;
    }
    this.cursor = (await readTextFile(path)).trim() || undefined;
  }

  private async persistCursor(value: string): Promise<void> {
    const path = cursorPathForCacheRoot(this.cacheRoot(), this.opts.providerId);
    await atomicWriteText(path, value);
  }

  private async ensureSyncStateLoaded(): Promise<void> {
    if (this.syncState) return;
    await this.adoptLegacyStateDir();
    const path = syncStatePathForCacheRoot(this.cacheRoot(), this.opts.providerId);
    // A missing manifest is a first run — start empty. But a manifest that
    // EXISTS and fails to read or parse must NOT be laundered into an empty
    // state: that silently drops the conflict-detection baseline and forces a
    // whole-project re-sync, which can resurrect a remotely-deleted file or
    // clobber the local side of a conflict that would otherwise be detected.
    // Let the failure propagate so the pass aborts and retries next cycle with
    // the on-disk baseline intact.
    if (!(await exists(path))) {
      this.syncState = emptySyncState();
      return;
    }
    const raw = (await readTextFile(path)).trim();
    if (!raw) {
      // Present but empty is degenerate, not a transient failure — first run.
      this.syncState = emptySyncState();
      return;
    }
    let parsed: SyncStateManifest;
    try {
      parsed = JSON.parse(raw) as SyncStateManifest;
    } catch (e) {
      throw new Error(t("cloud sync-state is unreadable: {reason}", { reason: describeIpcError(e) }));
    }
    this.syncState = parsed.version === 1 && parsed.files ? parsed : emptySyncState();
    // The resolver overwrites and deletes what these paths name, and the file
    // travels with a copied project folder, so it does not get to name others.
    for (const [copy, conflict] of Object.entries(this.syncState.conflicts ?? {})) {
      if (!isUsableRecord(copy, conflict)) delete this.syncState.conflicts![copy];
    }
  }

  private async persistSyncState(): Promise<void> {
    if (!this.syncState) return;
    const path = syncStatePathForCacheRoot(this.cacheRoot(), this.opts.providerId);
    await atomicWriteText(path, JSON.stringify(this.syncState, null, 2));
  }

  /**
   * Record that the server's revision `remote` holds exactly `content`. Pass the
   * bytes that were transferred, never what is on disk afterwards: the file may
   * have been saved again in between, and that edit would count as synced.
   */
  private async recordSynced(
    rel: NormalizedRelPath,
    remote: RemoteFile,
    content: LocalFile,
  ): Promise<void> {
    await this.ensureSyncStateLoaded();
    const state = this.syncState!;
    state.files[rel] = {
      id: remote.id,
      relPath: rel,
      rev: remote.rev,
      hash: content.hash,
      size: content.bytes.byteLength,
      mtimeMs: content.mtimeMs,
    };
    // Whatever was to be retried or confirmed for this path is older than this.
    delete state.pendingRetries?.[rel];
    delete state.unconfirmed?.[rel];
    await this.persistSyncState();
  }

  /** Remember a write that failed without telling whether the server did it. */
  private async noteUnconfirmed(rel: NormalizedRelPath, result: string): Promise<void> {
    const results = ((this.syncState!.unconfirmed ??= {})[rel] ??= []);
    if (results.includes(result)) return;
    results.push(result);
    // Failing to store this must not hide why the write itself failed.
    await this.persistSyncState().catch(() => {});
  }

  /** Whether the server may be in this state because of us. */
  private mayBeOurs(rel: string, result: string): boolean {
    return this.syncState!.unconfirmed?.[rel]?.includes(result) ?? false;
  }

  /**
   * Whether the local file is what the server had at the last sync. While a write
   * is unconfirmed the server may be ahead of that record, and then going back to
   * the old content is an edit too.
   */
  private isUnedited(known: SyncedFileState | undefined, local: LocalFile): boolean {
    return known?.hash === local.hash && !this.syncState!.unconfirmed?.[known.relPath];
  }

  private async forget(rel: NormalizedRelPath): Promise<void> {
    delete this.syncState!.files[rel];
    delete this.syncState!.pendingRetries?.[rel];
    delete this.syncState!.unconfirmed?.[rel];
    await this.persistSyncState();
  }

  private abs(rel: string): string {
    return cachePathForRemoteRel(this.cacheRoot(), rel);
  }

  private stagingPath(): string {
    return stagingPath(this.cacheRoot(), this.opts.providerId, nanoid());
  }
}

const MISSING = "missing";
const FOLDER = "folder";

/** `stampOf` a file that nobody touched since it was synced. */
function recordedStamp(known: SyncedFileState): string {
  return `${known.size}:${known.mtimeMs}`;
}

function emptySyncState(): SyncStateManifest {
  return { version: 1, files: {} };
}

function retryEntry(relPath: NormalizedRelPath, err: unknown): PendingRetryEntry {
  const cause = rootCause(err);
  return cause instanceof SyncError
    ? { relPath, reason: cause.text, values: cause.values }
    : { relPath, reason: ipcErrorText(cause) };
}

function pendingRetrySummary(pending: PendingRetryEntry[]): string {
  const { reason, values } = pending[0];
  return tn(
    pending.length,
    "{n} file couldn't be synced and will be retried: {files} ({reason})",
    "{n} files couldn't be synced and will be retried: {files} ({reason})",
    {
      files: namesOf(pending.map((p) => p.relPath)),
      reason: values ? tr(reason as Msg, values) : describeIpcError(reason),
    },
  );
}

/** Whether a conflict record read from disk only names files of the project. */
function isUsableRecord(copy: string, conflict: Partial<SyncConflict> | null): boolean {
  const relPath = conflict?.relPath;
  return (
    typeof relPath === "string" &&
    conflict?.sidecarRelPath === copy &&
    parseConflictCopy(copy) !== null &&
    normalizeAll([copy, relPath]).join("\n") === `${copy}\n${relPath}`
  );
}

/**
 * Check a name the server sent. One that the path rule would rewrite is refused:
 * the file would be looked up under the new name later, and not be found.
 */
function checkRemoteName(relPath: string): NormalizedRelPath {
  const rel = normalizeRemoteRelPath(relPath);
  if (rel !== relPath) throw new Error(`Unsafe remote path '${relPath}'`);
  return rel;
}

function sameNameError(rel: string, twin: string): Error {
  return new SyncError(
    msg(
      'This disk cannot hold "{file}" next to "{other}", because the names differ only in letter case or in dots and spaces at the end. Rename one of them on the server.',
    ),
    { file: rel, other: twin },
  );
}

/** Normalize paths, dropping the ones sync must never touch. */
function normalizeAll(relPaths: string[]): NormalizedRelPath[] {
  return relPaths.flatMap((rel) => {
    try {
      return [normalizeRemoteRelPath(rel)];
    } catch {
      return [];
    }
  });
}

async function readDownload(absPath: string): Promise<LocalFile> {
  const file = await readLocalFile(absPath);
  if (!file) throw new SyncError(msg("The downloaded file could not be read back."));
  return file;
}

/** What happened to the two versions, for the toast that announces a conflict. */
function describeOutcome(conflict: SyncConflict): string {
  if (conflict.originalMissing) {
    return t("It was deleted on the server after you edited it here. Your version is kept as a conflict copy.");
  }
  return conflict.sidecarHolds === "local"
    ? t("Both this device and the server changed it. The server's version is in place, and yours is kept beside it.")
    : t("Both this device and the server changed it. Your version stays in place, and the server's is kept beside it.");
}

/**
 * Atomic text write: write to a unique temp sibling then rename over the
 * target. A crash/power-loss mid-write must never leave a torn file — a
 * truncated sync cursor or sync-state manifest silently wedges delta sync
 * (the cursor is an opaque provider token, so a partial value can't be
 * validated on read; atomicity is the only guard). rename over an existing
 * file is atomic on the same filesystem.
 */
async function atomicWriteText(absPath: string, content: string): Promise<void> {
  await mkdirParents(absPath);
  const tmp = `${absPath}.${nanoid(8)}.tmp`;
  await writeTextFile(tmp, content);
  try {
    await rename(tmp, absPath);
  } catch (e) {
    await remove(tmp).catch(() => {});
    throw e;
  }
}

async function safeExists(absPath: string): Promise<boolean> {
  try {
    return await exists(absPath);
  } catch {
    return false;
  }
}
