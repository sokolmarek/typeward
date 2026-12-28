import { describeIpcError, isNotFoundError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { notifyError, notifyInfo } from "~/lib/toast";
import { createSignal } from "solid-js";
import type { Comment, CommentAuthor, CommentThread } from "~/lib/reviews/types";
import {
  addReply,
  anchorClock,
  reopenThread,
  resolveThread,
  statusClock,
} from "~/lib/reviews/types";
import type { ReviewShard, ThreadPatch } from "~/lib/reviews/shard";
import { buildShard, mergeShards, parseShard } from "~/lib/reviews/shard";
import { hasLocalIdentity, isLocalAuthor, localAuthor } from "~/lib/reviews/identity";
import { project } from "~/stores/editor-store";
import { pushNotification } from "~/stores/notifications-store";
import * as ipc from "~/ipc";
import { recordError } from "~/lib/telemetry";

// Review comments persist to `<project>/.typeward/reviews/<authorId>.json`, one
// shard per install (see `lib/reviews/shard.ts` for why sharding, and for the
// merge rules). This is primary user-authored data, but it lives in the
// non-portable `.typeward/` tree, so it does NOT travel with a copy of the
// project made through Typeward's own cloud sync or git integration, both of
// which exclude `.typeward/`. It DOES travel when the project folder itself is
// synced by a desktop client (OneDrive, Dropbox, Syncthing), which is the case
// sharding exists to serve. See finding #35: a durable relocation is deferred;
// documented here so the trade-off is explicit.
const SIDECAR_DIR = ".typeward/reviews";
const SAVE_DEBOUNCE_MS = 1_500;
/** Quiet gap before a watcher-reported shard change is merged in. */
const RELOAD_DEBOUNCE_MS = 400;
/** Notification rows pushed in one reload, so a bulk sync can't flood the drawer. */
const MAX_ARRIVAL_NOTIFICATIONS = 5;

function shardRelPath(authorId: string): string {
  return `${SIDECAR_DIR}/${authorId}.json`;
}

const [allThreads, setAllThreads] = createSignal<CommentThread[]>([]);
const [showResolved, setShowResolved] = createSignal(false);

/**
 * Why comments in this project cannot be saved: our own file could not be read
 * (`unreadable`), is not a comment file (`damaged`), or the settings that say
 * who we are have not loaded (`no-identity`). Null while they can be, and while
 * they are still loading, because a comment written then is kept.
 */
export type ReviewsReadOnly = "unreadable" | "damaged" | "no-identity";
const [reviewsReadOnly, setReviewsReadOnly] = createSignal<ReviewsReadOnly | null>(null);

/** The path of this install's comment file, for messages about it. */
export const localShardPath = (): string => shardRelPath(localAuthor().id);

// Replies being typed, by thread id. They live here because a panel drops its
// cards whenever its tab is left, and an unfinished sentence must survive that.
const [replyDrafts, setReplyDrafts] = createSignal<Record<string, string>>({});
export const replyDraft = (threadId: string): string => replyDrafts()[threadId] ?? "";
export const setReplyDraft = (threadId: string, text: string): void => {
  setReplyDrafts((prev) => ({ ...prev, [threadId]: text }));
};

// "Open the review panel (optionally targeting a thread)" intent — mirrors the
// requestNewProject/requestSaveTemplate pattern in palette-store. The shell
// observes this, switches to the Review tab, hands the threadId to
// `focusedThreadId`, and clears the intent. The `generation` makes repeated
// clicks on the SAME thread re-fire (new object identity each call).
export interface ReviewPanelIntent {
  threadId?: string;
  // Which sidebar tab to open — comment threads land in "review", TODO-kind
  // threads (e.g. from a PDF selection) in "todo".
  panel: "review" | "todo";
  generation: number;
}
const [reviewPanelIntent, setReviewPanelIntent] =
  createSignal<ReviewPanelIntent | null>(null);
let _reviewIntentGen = 0;

/** Ask the shell to open the review/TODO panel, optionally scrolled to a thread. */
export function requestReviewPanelIntent(
  threadId?: string,
  panel: "review" | "todo" = "review",
): void {
  setReviewPanelIntent({ threadId, panel, generation: ++_reviewIntentGen });
}

/**
 * Compose intent for a new editor-anchored comment/TODO. The add-comment
 * commands raise this instead of creating a thread outright — an empty
 * thread appearing silently in the panel reads as "nothing happened", and
 * the PDF selection path already composes first. The ReviewComposePopover
 * mounted in the editor shell observes and clears it.
 */
export interface ReviewComposeIntent {
  kind: "comment" | "todo";
  /** Selection span + snapshot at the moment the command fired. */
  from: number;
  to: number;
  anchorText: string;
}
const [composeIntent, setComposeIntent] =
  createSignal<ReviewComposeIntent | null>(null);
export const reviewComposeIntent = composeIntent;
export const requestReviewCompose = (intent: ReviewComposeIntent): void => {
  setComposeIntent(intent);
};
export const clearReviewCompose = (): void => {
  setComposeIntent(null);
};

/**
 * Open a thread in the correct panel, routing TODO-kind threads to the TODO
 * tab. Shared by gutter clicks and PDF band clicks, which only know a threadId.
 */
export function requestThreadPanel(threadId: string): void {
  const thread = allThreads().find((t) => t.id === threadId);
  const panel = (thread?.kind ?? "comment") === "todo" ? "todo" : "review";
  requestReviewPanelIntent(threadId, panel);
}

// The thread the ReviewPanel should scroll to + expand. Set by the shell from
// the intent; consumed and cleared by the panel.
const [focusedThreadId, setFocusedThreadId] = createSignal<string | null>(null);
export function clearFocusedThread(): void {
  setFocusedThreadId(null);
}

let _saveTimer: ReturnType<typeof setTimeout> | null = null;
// Root captured when the save was scheduled — the debounce can outlive a
// project switch, and writing to whatever project() points at by then would
// drop one project's threads into another's sidecar.
let _pendingRoot: string | null = null;
// Refuse to persist until a clean load has established what's on disk. A read
// or parse failure that got laundered into an empty writable state would let
// the next save overwrite (and destroy) real threads that merely failed to
// load. Set true on reset, flipped false only by a successful/not-found load.
let _readOnly = true;
// Whether a load has established this project's shards. Separate from
// `_readOnly` because the two answer different questions: a profile with no id
// yet can still read and merge everyone else's comments, it just has no shard
// name of its own to write to.
let _loaded = false;
// This install's edits to threads it does not own (resolve, re-anchor, delete).
// Seeded from our own shard at load and carried into every save; see
// `lib/reviews/shard.ts` for how they resolve against the owner's copy.
let _myPatches: Record<string, ThreadPatch> = {};
// Our shard as it was on disk at load. Only its `replies` are consulted, to
// carry forward comments we wrote on threads whose owner's shard is currently
// unreadable or not yet synced — otherwise rebuilding the shard from a merged
// view that is missing those threads would silently drop our own replies.
let _myShardAtLoad: ReviewShard | null = null;
// Threads added while nothing could be saved: before the first load was done, or
// after it failed. A load adds them to what it finds instead of replacing them.
const _unfiled = new Set<string>();
let _reloadTimer: ReturnType<typeof setTimeout> | null = null;
// One save-failure toast per project — a repeatedly failing debounce must not
// spam the user, but the failure must not be silent either.
let _writeErrorToastedRoot: string | null = null;
// Bumped whenever the store starts a new lifecycle (reset, or a load that
// established a project's threads), which lets a re-merge that is still reading
// detect that it has gone stale.
let _lifecycleGen = 0;

function threadsForFile(relPath: string): CommentThread[] {
  return allThreads().filter((t) => t.fileRelPath === relPath);
}

function openCommentThreadCount(): number {
  return allThreads().filter(
    (t) => t.status === "open" && (t.kind ?? "comment") !== "todo",
  ).length;
}

function openTodoThreads(): CommentThread[] {
  return allThreads().filter(
    (t) => t.status === "open" && (t.kind ?? "comment") === "todo",
  );
}

function openTodoThreadCount(): number {
  return openTodoThreads().length;
}

/**
 * Record what this install did to a thread it does not own, so the change
 * survives in our own shard rather than in the owner's file. A thread we own
 * needs nothing: its fields are the record.
 *
 * Status and anchor are noted apart, each with its own clock. A note about one
 * must not repeat the other as if we had just decided that as well.
 */
function noteStatus(thread: CommentThread): void {
  if (isLocalAuthor(thread.authorId)) return;
  const anchor = _myPatches[thread.id]?.anchor;
  _myPatches[thread.id] = {
    at: statusClock(thread),
    status: thread.status,
    ...(anchor && { anchor }),
  };
}

function noteAnchor(thread: CommentThread): void {
  if (isLocalAuthor(thread.authorId)) return;
  const at = anchorClock(thread);
  const previous = _myPatches[thread.id];
  _myPatches[thread.id] = {
    ...(previous?.status ? { at: previous.at, status: previous.status } : { at }),
    anchor: {
      at,
      fileRelPath: thread.fileRelPath,
      fromOffset: thread.fromOffset,
      toOffset: thread.toOffset,
      anchorText: thread.anchorText,
    },
  };
}

/** Apply `fn` to one thread and note what changed when it is someone else's. */
function mutateThread(
  threadId: string,
  fn: (thread: CommentThread) => CommentThread,
  note: (thread: CommentThread) => void,
): void {
  const touched: CommentThread[] = [];
  setAllThreads((prev) =>
    prev.map((t) => {
      if (t.id !== threadId) return t;
      const updated = fn(t);
      touched.push(updated);
      return updated;
    }),
  );
  touched.forEach(note);
  scheduleSave();
}

function addThread(thread: CommentThread): void {
  if (_readOnly) _unfiled.add(thread.id);
  setAllThreads((prev) => [...prev, thread]);
  scheduleSave();
  if (reviewsReadOnly() !== null) {
    notifyError(
      "This comment is not saved yet",
      "Comments in this project cannot be saved right now. The Review panel says why.",
    );
  }
}

function addReplyToThread(threadId: string, author: CommentAuthor, body: string): void {
  // No patch: a reply is appended data, and `buildShard` files ours under the
  // thread's id whether or not we own the thread.
  setAllThreads((prev) =>
    prev.map((t) => (t.id === threadId ? addReply(t, author, body) : t)),
  );
  scheduleSave();
}

function resolveThreadById(threadId: string): void {
  mutateThread(threadId, resolveThread, noteStatus);
}

function reopenThreadById(threadId: string): void {
  mutateThread(threadId, reopenThread, noteStatus);
}

/** Delete a thread. Returns what puts it back, for as long as its project is open. */
function removeThread(threadId: string): () => void {
  const thread = allThreads().find((t) => t.id === threadId);
  if (thread === undefined) return () => {};
  const rootPath = project()?.rootPath;
  const previousPatch = _myPatches[threadId];
  setAllThreads((prev) => prev.filter((t) => t.id !== threadId));
  if (isLocalAuthor(thread.authorId)) {
    delete _myPatches[threadId];
  } else {
    // A tombstone, because the thread lives in its owner's shard and we cannot
    // remove it from there. It has to outlive the thread or the next merge
    // brings it straight back.
    _myPatches[threadId] = { at: new Date().toISOString(), deleted: true };
  }
  scheduleSave();
  return () => {
    if (project()?.rootPath !== rootPath) return;
    if (allThreads().some((t) => t.id === threadId)) return;
    // The tombstone has to go too, or the next merge deletes the thread again.
    if (previousPatch) _myPatches[threadId] = previousPatch;
    else delete _myPatches[threadId];
    setAllThreads((prev) => [...prev, thread]);
    scheduleSave();
  };
}

/**
 * Re-point an orphaned thread at a fresh range (the current editor selection).
 * The store is the single source of truth for anchors, so updating it here is
 * enough — the CM bridge re-derives decorations from the store.
 */
function reanchorThreadById(
  threadId: string,
  fromOffset: number,
  toOffset: number,
  anchorText: string,
): void {
  mutateThread(
    threadId,
    (t) => ({
      ...t,
      fromOffset,
      toOffset,
      anchorText: anchorText.slice(0, 80),
      anchorAt: new Date().toISOString(),
    }),
    noteAnchor,
  );
}

/**
 * Repoint every thread anchored to `oldRel` at `newRel` after a file rename, so
 * comments/TODOs stay attached to the renamed file. Offsets are unchanged — the
 * rename moved the exact bytes.
 */
function remapThreadFile(oldRel: string, newRel: string): void {
  remapThreads(
    (t) => t.fileRelPath === oldRel,
    () => newRel,
  );
}

/**
 * Directory-prefix sibling of {@link remapThreadFile}: repoint every thread
 * under a moved/renamed directory. Offsets are unchanged — the move relocated
 * the exact bytes.
 */
function remapThreadDir(oldDirRel: string, newDirRel: string): void {
  const prefix = `${oldDirRel}/`;
  remapThreads(
    (t) => t.fileRelPath.startsWith(prefix),
    (t) => newDirRel + t.fileRelPath.slice(oldDirRel.length),
  );
}

function remapThreads(
  matches: (thread: CommentThread) => boolean,
  nextPath: (thread: CommentThread) => string,
): void {
  const now = new Date().toISOString();
  const touched: CommentThread[] = [];
  setAllThreads((prev) =>
    prev.map((t) => {
      if (!matches(t)) return t;
      const updated = { ...t, fileRelPath: nextPath(t), anchorAt: now };
      touched.push(updated);
      return updated;
    }),
  );
  if (touched.length === 0) return;
  touched.forEach(noteAnchor);
  scheduleSave();
}

/**
 * Take over where the editor says the comments of a file are now. It reports
 * every comment after every edit, so the ones that stayed put are left alone.
 */
function updateThreadOffsets(
  fileRelPath: string,
  updates: Array<{ id: string; fromOffset: number; toOffset: number; anchorText: string }>,
): void {
  const map = new Map(updates.map((u) => [u.id, u]));
  const now = new Date().toISOString();
  const touched: CommentThread[] = [];
  const next = allThreads().map((t) => {
    const u = t.fileRelPath === fileRelPath ? map.get(t.id) : undefined;
    if (
      !u ||
      (u.fromOffset === t.fromOffset &&
        u.toOffset === t.toOffset &&
        u.anchorText === t.anchorText)
    ) {
      return t;
    }
    const updated = {
      ...t,
      fromOffset: u.fromOffset,
      toOffset: u.toOffset,
      anchorText: u.anchorText,
      anchorAt: now,
    };
    touched.push(updated);
    return updated;
  });
  if (touched.length === 0) return;
  setAllThreads(next);
  touched.forEach(noteAnchor);
  scheduleSave();
}

interface ReadShards {
  /** Every shard that parsed, including ours. */
  shards: ReviewShard[];
  /** Our own shard, if it was present and parsed. */
  mine: ReviewShard | null;
  /** Our shard exists but could not be read or parsed: writing would destroy it. */
  mineFailed: "unreadable" | "damaged" | null;
}

async function readShards(
  rootPath: string,
  localId: string,
  skipLocal: boolean,
): Promise<ReadShards | null> {
  let ids: string[];
  try {
    ids = await ipc.listReviewShards(rootPath);
  } catch (e) {
    recordError("reviews-load", `listing ${SIDECAR_DIR} failed`, e);
    return null;
  }

  const shards: ReviewShard[] = [];
  let mine: ReviewShard | null = null;
  let mineFailed: ReadShards["mineFailed"] = null;
  for (const id of ids) {
    const isMine = id === localId;
    if (isMine && skipLocal) continue;
    let raw: string;
    try {
      raw = await ipc.readProjectTextFile(rootPath, shardRelPath(id));
    } catch (e) {
      // A shard that vanished between listing and reading is not an error: a
      // sync client rewrites files in place all the time.
      if (isNotFoundError(e)) continue;
      recordError("reviews-load", `reading shard ${id} failed`, e);
      if (isMine) mineFailed = "unreadable";
      continue;
    }
    const shard = parseShard(raw, id);
    if (shard === null) {
      // Corrupt shard. Ours must not be overwritten (someone can still repair
      // it by hand); a collaborator's is simply left out of the merge.
      recordError("reviews-load", `shard ${id} is not a review shard`);
      if (isMine) mineFailed = "damaged";
      continue;
    }
    shards.push(shard);
    if (isMine) mine = shard;
  }
  return { shards, mine, mineFailed };
}

async function loadThreads(isCurrent: () => boolean = () => true): Promise<void> {
  const proj = project();
  if (!proj) return;
  const author = localAuthor();
  const read = await readShards(proj.rootPath, author.id, false);
  if (!isCurrent()) return;
  if (read === null || read.mineFailed !== null) {
    // Stay read-only so the next save can't overwrite our own threads, which
    // are present on disk but failed to load.
    setReviewsReadOnly(read?.mineFailed ?? "unreadable");
    return;
  }
  _lifecycleGen++;
  const added = unfiledThreads().map((t) => signedBy(t, author));
  setAllThreads([...mergeShards(read.shards), ...added]);
  _myPatches = { ...(read.mine?.patches ?? {}) };
  _myShardAtLoad = read.mine;
  _loaded = true;
  // Without an identity there is no shard name to write to. The panel still
  // renders everything it found; it just cannot add to it until Rust's startup
  // seeding has reached the renderer.
  _readOnly = !hasLocalIdentity();
  setReviewsReadOnly(_readOnly ? "no-identity" : null);
  if (_readOnly) return;
  _unfiled.clear();
  if (added.length > 0) scheduleSave();
}

const unfiledThreads = (): CommentThread[] =>
  allThreads().filter((t) => _unfiled.has(t.id));

/** Fill in who wrote a thread that was started before we knew who we are. */
function signedBy(thread: CommentThread, author: CommentAuthor): CommentThread {
  if (thread.authorId) return thread;
  return {
    ...thread,
    authorId: author.id,
    comments: thread.comments.map((c) =>
      c.authorId ? c : { ...c, authorId: author.id, author: author.name },
    ),
  };
}

/** Try again after a load that left the comments read-only. */
async function retryLoadThreads(): Promise<void> {
  if (reviewsReadOnly() === null) return;
  const rootPath = project()?.rootPath;
  const gen = _lifecycleGen;
  await loadThreads(() => gen === _lifecycleGen && project()?.rootPath === rootPath);
}

/**
 * Debounced entry point for the watcher. A sync client landing several shards
 * at once, and our own saves (which the watcher also sees), would otherwise
 * each drive a full re-read.
 */
function noteReviewShardsChanged(): void {
  if (_reloadTimer) clearTimeout(_reloadTimer);
  _reloadTimer = setTimeout(() => {
    _reloadTimer = null;
    void reloadThreadsFromDisk().catch((e: unknown) =>
      recordError("reviews-load", "reading the comments again failed", e),
    );
  }, RELOAD_DEBOUNCE_MS);
}

/**
 * Re-merge after the shards changed on disk, and announce anything new that
 * someone else wrote. Driven by the file watcher, which is how a comment made
 * in a folder-synced project reaches the other people looking at it.
 *
 * Our own shard is rebuilt from memory rather than re-read: memory is at least
 * as new as the file we just wrote, so our own save's watcher event resolves to
 * a no-op instead of a race.
 */
async function reloadThreadsFromDisk(): Promise<void> {
  const proj = project();
  if (!proj) return;
  // The change may be the file becoming readable again.
  if (!_loaded) return retryLoadThreads();
  const rootPath = proj.rootPath;
  const author = localAuthor();
  const gen = _lifecycleGen;
  const read = await readShards(rootPath, author.id, true);
  if (read === null) return;
  // A project switch (or a reset) during the read invalidates everything the
  // merge below would be built on.
  if (gen !== _lifecycleGen || project()?.rootPath !== rootPath) return;

  const before = allThreads();
  // Without an identity we own nothing and have written nothing, so there is no
  // local shard to fold in — and an empty-id one would merge as a real author.
  const merged =
    author.id === ""
      ? [...mergeShards(read.shards), ...unfiledThreads()]
      : mergeShards([...read.shards, currentLocalShard(author)]);
  announceArrivals(before, merged);
  setAllThreads(merged);
}

/** New threads and replies written by someone else since the last merge. */
function announceArrivals(before: CommentThread[], after: CommentThread[]): void {
  const known = new Map(before.map((t) => [t.id, t]));
  const arrivals: Array<{ thread: CommentThread; comment: Comment }> = [];

  for (const thread of after) {
    const previous = known.get(thread.id);
    if (previous === undefined) {
      const root = thread.comments[0];
      if (root !== undefined && !isLocalAuthor(root.authorId)) {
        arrivals.push({ thread, comment: root });
      }
      continue;
    }
    const seen = new Set(previous.comments.map((c) => c.id));
    for (const comment of thread.comments) {
      if (seen.has(comment.id) || isLocalAuthor(comment.authorId)) continue;
      arrivals.push({ thread, comment });
    }
  }
  if (arrivals.length === 0) return;

  for (const { thread, comment } of arrivals.slice(0, MAX_ARRIVAL_NOTIFICATIONS)) {
    pushNotification({
      kind: "info",
      title: `${comment.author} commented on ${thread.fileRelPath}`,
      body: comment.body.slice(0, 200),
      // One row per thread: a back-and-forth refreshes it instead of stacking.
      key: `review:${thread.id}`,
    });
  }
  const names = [...new Set(arrivals.map((a) => a.comment.author))];
  notifyInfo(
    arrivals.length === 1 ? "New review comment" : `${arrivals.length} new review comments`,
    `From ${names.join(", ")}`,
  );
}

/**
 * Our shard as it should be on disk right now: derived from the merged view,
 * plus any replies we wrote on threads that view is currently missing (an
 * owner's shard that failed to read, or has not synced down yet).
 */
function currentLocalShard(author: CommentAuthor): ReviewShard {
  const shard = buildShard(author, allThreads(), _myPatches);
  if (_myShardAtLoad !== null) {
    const visible = new Set(allThreads().map((t) => t.id));
    for (const [threadId, comments] of Object.entries(_myShardAtLoad.replies)) {
      if (!visible.has(threadId)) shard.replies[threadId] = comments;
    }
  }
  return shard;
}

function scheduleSave(): void {
  if (_readOnly) return;
  if (_saveTimer) clearTimeout(_saveTimer);
  _pendingRoot = project()?.rootPath ?? null;
  _saveTimer = setTimeout(() => {
    _saveTimer = null;
    const root = _pendingRoot;
    _pendingRoot = null;
    // A project switch flushes pending saves explicitly; if the timer still
    // fires across one (missed flush), refuse rather than cross-write.
    if (root && root === project()?.rootPath) inBackground(writeThreads(root));
  }, SAVE_DEBOUNCE_MS);
}

/**
 * Write any pending debounced save immediately, to the project that was
 * active when it was scheduled. Call before resetting on a project switch; the
 * reset does not have to wait for it, because the payload and the target are
 * taken before the first await.
 */
async function flushPendingReviewSave(): Promise<void> {
  if (!_saveTimer) return;
  clearTimeout(_saveTimer);
  _saveTimer = null;
  const root = _pendingRoot;
  _pendingRoot = null;
  if (root) await writeThreads(root);
}

/** Clear in-memory threads on project switch/close (cancels pending saves). */
function resetThreads(): void {
  _lifecycleGen++;
  if (_saveTimer) {
    clearTimeout(_saveTimer);
    _saveTimer = null;
  }
  _pendingRoot = null;
  if (_reloadTimer) {
    clearTimeout(_reloadTimer);
    _reloadTimer = null;
  }
  _writeErrorToastedRoot = null;
  // Block saves until loadThreads establishes what's on disk for the next
  // project — otherwise a mutation in the load gap could overwrite it.
  _readOnly = true;
  _loaded = false;
  _myPatches = {};
  _myShardAtLoad = null;
  _unfiled.clear();
  setReviewsReadOnly(null);
  setReplyDrafts({});
  setAllThreads([]);
  // Requests about a thread or a text range of the project being left.
  setReviewPanelIntent(null);
  clearReviewCompose();
  clearFocusedThread();
}

async function writeThreads(rootPath: string): Promise<void> {
  if (_readOnly) return;
  const author = localAuthor();
  if (author.id === "") return;
  const relPath = shardRelPath(author.id);
  const data = JSON.stringify(currentLocalShard(author), null, 2);
  try {
    await ipc.writeProjectTextFile(rootPath, relPath, data);
    if (_writeErrorToastedRoot === rootPath) _writeErrorToastedRoot = null;
  } catch (e) {
    // Review comments are primary user data with no other persistence — a
    // silent drop is data loss. Surface it (once per project) and keep the
    // save "dirty" by re-arming the debounce so it retries.
    recordError("reviews-save", `writing ${relPath} failed`, e);
    if (_writeErrorToastedRoot !== rootPath) {
      _writeErrorToastedRoot = rootPath;
      notifyError("Couldn't save review comments", describeIpcError(e));
    }
    if (rootPath === project()?.rootPath) scheduleSave();
  }
}

function _resetForTests(): void {
  resetThreads();
  setShowResolved(false);
}

export {
  allThreads,
  showResolved,
  setShowResolved,
  reviewPanelIntent,
  setReviewPanelIntent,
  focusedThreadId,
  setFocusedThreadId,
  threadsForFile,
  openCommentThreadCount,
  openTodoThreads,
  openTodoThreadCount,
  addThread,
  addReplyToThread,
  resolveThreadById,
  reopenThreadById,
  removeThread,
  reanchorThreadById,
  remapThreadDir,
  remapThreadFile,
  updateThreadOffsets,
  loadThreads,
  retryLoadThreads,
  reviewsReadOnly,
  noteReviewShardsChanged,
  reloadThreadsFromDisk,
  flushPendingReviewSave,
  resetThreads,
  _resetForTests,
};
