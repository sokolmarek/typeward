import { nanoid } from "nanoid";

/**
 * Who wrote a comment. `id` is the author's per-install id (settings
 * `profile.localId`); `name` is their display name, denormalized into every
 * comment on purpose. A collaborator's shard is the only record of who they
 * are, so a name resolved at read time would render as blank the moment the
 * shard is merged on a machine that has never met them.
 */
export interface CommentAuthor {
  id: string;
  name: string;
}

export interface CommentThread {
  id: string;
  fileRelPath: string;
  fromOffset: number;
  toOffset: number;
  anchorText: string;
  status: "open" | "resolved";
  comments: Comment[];
  createdAt: string;
  /**
   * Review comment vs a TODO (e.g. created from a PDF selection). Absent is
   * treated as "comment" everywhere, so this is additive for old sidecars.
   */
  kind?: "comment" | "todo";
  /**
   * The install that created the thread, and therefore the shard that owns it.
   * Absent in threads written before comments carried identity; the shard merge
   * fills it in from the file the thread was read out of.
   */
  authorId?: string;
  /**
   * Clock for the status, bumped when somebody resolves or reopens the thread.
   * Two people editing one project through a folder-sync client resolve it
   * last-write-wins, and this is the value they compare. Absent means "never
   * changed since `createdAt`".
   */
  updatedAt?: string;
  /**
   * Clock for the anchor. It is separate because typing anywhere in the file
   * moves the anchor: one shared clock let that undo a resolve made elsewhere.
   * Absent in threads from older versions, which bumped `updatedAt` for both.
   */
  anchorAt?: string;
}

export interface Comment {
  id: string;
  /** Display name as of the moment it was written. */
  author: string;
  /**
   * The install that wrote it. Absent in pre-identity comments, which the shard
   * merge attributes to the owner of the shard they were found in.
   */
  authorId?: string;
  body: string;
  createdAt: string;
}

export function createThread(
  fileRelPath: string,
  fromOffset: number,
  toOffset: number,
  anchorText: string,
  author: CommentAuthor,
  body: string,
  kind: "comment" | "todo" = "comment",
): CommentThread {
  const now = new Date().toISOString();
  return {
    id: nanoid(),
    fileRelPath,
    fromOffset,
    toOffset,
    anchorText: anchorText.slice(0, 80),
    status: "open",
    comments: [
      { id: nanoid(), author: author.name, authorId: author.id, body, createdAt: now },
    ],
    createdAt: now,
    kind,
    authorId: author.id,
    updatedAt: now,
    anchorAt: now,
  };
}

export function addReply(
  thread: CommentThread,
  author: CommentAuthor,
  body: string,
): CommentThread {
  return {
    ...thread,
    comments: [
      ...thread.comments,
      {
        id: nanoid(),
        author: author.name,
        authorId: author.id,
        body,
        createdAt: new Date().toISOString(),
      },
    ],
  };
}

export function resolveThread(thread: CommentThread): CommentThread {
  return withStatus(thread, "resolved");
}

export function reopenThread(thread: CommentThread): CommentThread {
  return withStatus(thread, "open");
}

function withStatus(thread: CommentThread, status: CommentThread["status"]): CommentThread {
  return {
    ...thread,
    status,
    updatedAt: new Date().toISOString(),
    // Pinned, or a thread without one would read as moved just now too.
    anchorAt: anchorClock(thread),
  };
}

/** The clock a merge compares when it resolves the status across shards. */
export function statusClock(thread: CommentThread): string {
  return thread.updatedAt ?? thread.createdAt;
}

/** The clock a merge compares when it resolves the anchor across shards. */
export function anchorClock(thread: CommentThread): string {
  return thread.anchorAt ?? statusClock(thread);
}
