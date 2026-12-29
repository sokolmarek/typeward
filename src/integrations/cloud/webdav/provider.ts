/**
 * WebDAV CloudFsProvider — path-based, HTTP Basic auth, poll-and-diff delta.
 *
 * WebDAV has no usable change cursor for file storage (RFC 6578 sync-token is
 * a CalDAV/CardDAV feature; Nextcloud/ownCloud/Apache/nginx Files don't expose
 * it). So change detection is poll-and-diff: each `delta()` re-walks the tree
 * with PROPFIND and compares ETags against a snapshot we serialize into the
 * engine cursor. ETag doubles as the `rev` for echo suppression.
 *
 * `rootId` is the chosen project folder's path relative to the account base
 * ("" = the base itself). The provider keeps two path spaces: ids are relative
 * to the account base (what the Rust IPCs take), while `RemoteFile.relPath` is
 * relative to `rootId` (what the sync cache mirrors).
 */

import { writeFile } from "@tauri-apps/plugin-fs";

import { msg, t } from "~/i18n";
import { number } from "~/i18n/format";
import { ipcErrorText } from "~/lib/errors";

import type {
  CloudFsProvider,
  DeltaChange,
  DeltaResult,
  ProviderStatus,
  RemoteFile,
  RemoteFolder,
  UploadPrecondition,
} from "~/integrations/types";

import { isInSkippedDir } from "../core/ignore";
import { RemoteChangedError } from "../core/remote-changed";
import { CLOUD_PROJECTS_FOLDER } from "../core/remote-root";
import { SyncError } from "../core/sync-error";

import {
  type PutCondition,
  type WebdavAccount,
  type WebdavEntry,
  webdavDelete,
  webdavGet,
  webdavMkcol,
  webdavPropfind,
  webdavPut,
  webdavStatusProbe,
} from "./ipc";

/** Per-file revision. Prefers the ETag; falls back to size+mtime for the rare
 * server that omits `getetag`, so the diff still detects content changes. */
function revOf(e: Pick<WebdavEntry, "etag" | "size" | "lastModified">): string {
  return e.etag ?? `s:${e.size ?? 0}:m:${e.lastModified ?? ""}`;
}

/** True for a revision `revOf` made up. The server never issued it, so sending
 * it as `If-Match` would make every later write of the file fail. */
function isSyntheticRev(rev: string): boolean {
  return /^s:\d+:m:/.test(rev);
}

function trimSlashes(s: string): string {
  return s.replace(/^\/+|\/+$/g, "");
}

/** Join a `rootId`-relative path back into an account-base-relative id. */
function joinUnderBase(rootId: string, rel: string): string {
  const r = trimSlashes(rootId);
  const t = rel.replace(/^\/+/, "");
  return r ? `${r}/${t}` : t;
}

/** Strip the `rootId` prefix from a base-relative id to get the cache relPath. */
function stripRoot(idUnderBase: string, rootId: string): string {
  const r = trimSlashes(rootId);
  if (!r) return idUnderBase;
  return idUnderBase.startsWith(`${r}/`) ? idUnderBase.slice(r.length + 1) : idUnderBase;
}

/** Rust surfaces a non-2xx as `WebdavError::Status { status, detail }`, which
 * crosses the bridge as its Display string. Match the code where that string
 * puts it: `detail` is server text and may contain any number. */
function hasStatus(err: unknown, status: number): boolean {
  return ipcErrorText(err).startsWith(`server returned ${status}:`);
}

/**
 * Bounds for the PROPFIND tree walk. Remote content is attacker-controlled in
 * this project's threat model, and a server whose listings cycle (A lists B, B
 * lists A — trivial to serve, and reachable on real servers via loop mounts)
 * would otherwise spin the pull pass forever. Because the engine serializes
 * everything through one promise chain, that also means queued pushes never
 * drain and `SyncEngine.stop()` never resolves, so closing or switching the
 * project hangs.
 */
const MAX_WALK_ENTRIES = 20_000;

function encodeCursor(snap: Record<string, string>): string {
  return JSON.stringify({ v: 1, snap });
}

function decodeCursor(cursor: string | undefined): Record<string, string> {
  if (!cursor) return {};
  try {
    const parsed = JSON.parse(cursor) as { v?: number; snap?: Record<string, string> };
    return parsed.snap ?? {};
  } catch {
    return {};
  }
}

export function createWebdavProvider(account: WebdavAccount): CloudFsProvider {
  // BFS over the subtree under `rootId` (base-relative; "" = base root),
  // invoking `onFile` for each file. Directories are enqueued, not emitted.
  // Folders sync never uploads are not listed either: a `.git` or `node_modules`
  // that another tool put there would cost thousands of requests per poll.
  const walk = async (rootId: string, onFile: (e: WebdavEntry) => void): Promise<void> => {
    const start = trimSlashes(rootId);
    const queue: string[] = [start];
    // Directories already listed. A cycling listing would otherwise re-enqueue
    // forever; a merely huge tree is caught by the entry cap below.
    const visited = new Set<string>([start]);
    let seen = 0;
    while (queue.length > 0) {
      const dir = queue.shift() as string;
      const { entries } = await webdavPropfind(account, dir, 1);
      for (const entry of entries) {
        if (++seen > MAX_WALK_ENTRIES) {
          throw new Error(
            t(
              "Remote folder listing exceeded {count} entries. Pick a narrower project folder, or check the server for a directory loop.",
              { count: number(MAX_WALK_ENTRIES) },
            ),
          );
        }
        if (entry.isDir) {
          if (visited.has(entry.relPath) || isInSkippedDir(stripRoot(entry.relPath, start))) {
            continue;
          }
          visited.add(entry.relPath);
          queue.push(entry.relPath);
        } else {
          onFile(entry);
        }
      }
    }
  };

  const toRemoteFile = (e: WebdavEntry, rootId: string): RemoteFile => ({
    id: e.relPath,
    relPath: stripRoot(e.relPath, rootId),
    rev: revOf(e),
    size: e.size,
    modifiedAt: e.lastModified,
  });

  const stat = async (rootId: string, relPath: string): Promise<RemoteFile | null> => {
    const id = joinUnderBase(rootId, relPath);
    let entries;
    try {
      ({ entries } = await webdavPropfind(account, id, 0));
    } catch (err) {
      if (hasStatus(err, 404)) return null;
      throw err;
    }
    // Null deletes the local file, so an answer about something else, for example
    // from a proxy that rewrites paths, must not count as "there is no such file".
    if (entries.length === 0) {
      throw new SyncError(msg('The server\'s answer does not say whether "{file}" exists.'), {
        file: relPath,
      });
    }
    const entry = entries.find((e) => !e.isDir);
    return entry ? toRemoteFile({ ...entry, relPath: id }, rootId) : null;
  };

  /**
   * The revision of a file we just uploaded, for a server that does not report
   * one. A different size means someone else has written since, so their
   * revision must not be recorded as ours; unknown makes the engine compare.
   */
  const revAfterUpload = async (
    rootId: string,
    relPath: string,
    size: number,
  ): Promise<string | undefined> => {
    const file = await stat(rootId, relPath).catch(() => null);
    return file && (file.size === undefined || file.size === size) ? file.rev : undefined;
  };

  /**
   * Run a write that may only go through while the file is still at `rev`.
   *
   * A strong ETag lets the server decide, atomically. Without one (no ETag at
   * all, or a weak one, which never matches `If-Match`) the revision is compared
   * right before an unconditional write. That leaves a short window, but the
   * alternatives are never writing again or not checking.
   */
  const writeIfUnchanged = async <T>(
    rootId: string,
    relPath: string,
    rev: string,
    write: (ifMatch?: string) => Promise<T>,
  ): Promise<T> => {
    if (!isSyntheticRev(rev)) {
      try {
        return await write(rev);
      } catch (err) {
        if (!hasStatus(err, 412)) throw err;
      }
    }
    if ((await stat(rootId, relPath))?.rev !== rev) throw new RemoteChangedError(relPath);
    return write();
  };

  return {
    id: `webdav:${account.accountId}`,
    category: "cloud",
    displayName: `WebDAV (${account.username})`,

    async status(): Promise<ProviderStatus> {
      try {
        return (await webdavStatusProbe(account)) ? "ready" : "error";
      } catch {
        return "error";
      }
    },

    async listRoots(): Promise<RemoteFolder[]> {
      // Scoped to the shared projects folder rather than the account root. That
      // folder is created on demand at the first project create, so "not there
      // yet" has to read as an empty list, not an error.
      let entries;
      try {
        ({ entries } = await webdavPropfind(account, CLOUD_PROJECTS_FOLDER, 1));
      } catch (err) {
        if (hasStatus(err, 404)) return [];
        throw err;
      }
      return entries
        .filter((e) => e.isDir)
        .map((e) => ({ id: e.relPath, name: e.relPath.split("/").pop() ?? e.relPath }));
    },

    async ensureFolder(id: string): Promise<void> {
      await webdavMkcol(account, trimSlashes(id));
    },

    async enumerateFiles(rootId: string): Promise<{ files: RemoteFile[]; cursor: string }> {
      const files: RemoteFile[] = [];
      const snap: Record<string, string> = {};
      await walk(rootId, (e) => {
        snap[e.relPath] = revOf(e);
        files.push(toRemoteFile(e, rootId));
      });
      return { files, cursor: encodeCursor(snap) };
    },

    async delta(
      rootId: string,
      cursor: string | undefined,
      tracked: readonly Pick<RemoteFile, "id" | "relPath">[] = [],
    ): Promise<DeltaResult> {
      const prev = decodeCursor(cursor);
      const curr: Record<string, string> = {};
      const changes: DeltaChange[] = [];

      await walk(rootId, (e) => {
        const rev = revOf(e);
        curr[e.relPath] = rev;
        if (prev[e.relPath] !== rev) {
          changes.push({
            kind: prev[e.relPath] === undefined ? "added" : "modified",
            file: toRemoteFile(e, rootId),
          });
        }
      });

      const expected = new Map(tracked.map(({ id, relPath }) => [id, relPath]));
      for (const id of Object.keys(prev)) expected.set(id, stripRoot(id, rootId));
      for (const [id, relPath] of expected) {
        // Not listed is not the same as gone.
        if (id in curr || isInSkippedDir(relPath)) continue;
        // Asked for by name, because a server can leave files out of a listing,
        // and "removed" deletes the local file.
        if (!(await stat(rootId, relPath))) changes.push({ kind: "removed", relPath });
      }

      return { changes, nextCursor: encodeCursor(curr), hasMore: false };
    },

    async downloadFile(file: RemoteFile, destAbsPath: string): Promise<void> {
      const res = await webdavGet(account, file.id);
      await writeFile(destAbsPath, res.body);
    },

    statFile: stat,

    async uploadFile(
      rootId: string,
      relPath: string,
      bytes: Uint8Array,
      precondition: UploadPrecondition,
    ): Promise<RemoteFile> {
      const id = joinUnderBase(rootId, relPath);
      const put = (condition?: PutCondition) => webdavPut(account, id, bytes, condition);
      const { etag } =
        precondition.kind === "unchanged"
          ? await writeIfUnchanged(rootId, relPath, precondition.rev, (ifMatch) =>
              put(ifMatch === undefined ? undefined : { ifMatch }),
            )
          : await put({ ifNoneMatch: true }).catch((err: unknown) => {
              throw hasStatus(err, 412) ? new RemoteChangedError(relPath) : err;
            });
      return {
        id,
        relPath,
        rev: etag ?? (await revAfterUpload(rootId, relPath, bytes.length)),
        size: bytes.length,
      };
    },

    async deleteRemoteFile(rootId: string, file: RemoteFile): Promise<void> {
      if (file.rev === undefined) return webdavDelete(account, file.id);
      await writeIfUnchanged(rootId, file.relPath, file.rev, (ifMatch) =>
        webdavDelete(account, file.id, ifMatch),
      );
    },
  };
}
