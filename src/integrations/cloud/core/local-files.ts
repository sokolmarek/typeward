/** Byte-level access to the local copy of a synced project. */

import {
  exists,
  mkdir,
  readDir,
  readFile,
  remove,
  rename,
  stat,
  writeFile,
} from "@tauri-apps/plugin-fs";

import { sha256Hex } from "~/lib/hash";

import { msg } from "~/i18n";

import { isSkippedDir } from "./ignore";
import { cachePathForRemoteRel, normalizeRemoteRelPath } from "./paths";
import { SyncError } from "./sync-error";

export interface LocalFile {
  bytes: Uint8Array;
  /**
   * SHA-256 of `bytes`. A cryptographic digest, because remote content is
   * attacker-controlled and must not be able to collide with a local edit.
   */
  hash: string;
  mtimeMs: number;
}

/** Read a file together with the hash of exactly these bytes; null when absent. */
export async function readLocalFile(absPath: string): Promise<LocalFile | null> {
  if (!(await exists(absPath))) return null;
  // The date first. Written in between, the new bytes have the old date and the
  // file is looked at again; the other way round the change would look known.
  const metadata = await stat(absPath);
  const bytes = await readFile(absPath);
  return {
    bytes,
    hash: await sha256Hex(bytes),
    mtimeMs: metadata.mtime ? metadata.mtime.getTime() : 0,
  };
}

/**
 * Put `file` at `absPath` in one step: write a staging file, read it back, then
 * rename. A full disk or a crash leaves the old content in place, and returning
 * means the bytes are really there, so a caller may delete their source.
 */
export async function writeVerified(
  absPath: string,
  file: Pick<LocalFile, "bytes" | "hash">,
  stagingPath: string,
): Promise<void> {
  await mkdirParents(stagingPath);
  await mkdirParents(absPath);
  await writeFile(stagingPath, file.bytes);
  try {
    if ((await sha256Hex(await readFile(stagingPath))) !== file.hash) {
      throw new SyncError(msg('Writing "{path}" failed: the file on disk is incomplete.'), {
        path: absPath,
      });
    }
    await rename(stagingPath, absPath);
  } catch (e) {
    await remove(stagingPath).catch(() => {});
    throw e;
  }
}

export async function mkdirParents(absPath: string): Promise<void> {
  const lastSep = Math.max(absPath.lastIndexOf("/"), absPath.lastIndexOf("\\"));
  if (lastSep <= 0) return;
  try {
    await mkdir(absPath.slice(0, lastSep), { recursive: true });
  } catch {
    // Racing another change is benign; a real failure surfaces on the write.
  }
}

/** A name the shared path rule would reject or rewrite cannot be synced. */
function isSyncableName(relPath: string): boolean {
  try {
    return normalizeRemoteRelPath(relPath) === relPath;
  } catch {
    return false;
  }
}

// Same ceilings as the source zip export's walk and the remote listing.
const MAX_DEPTH = 64;
const MAX_FILES = 20_000;

export interface LocalListing {
  relPaths: string[];
  /**
   * False when a folder could not be read or a limit was hit. A path missing
   * from such a listing may still exist, so nothing may be deleted on its word.
   */
  complete: boolean;
}

/**
 * Every file under `startRel` (the whole project by default), skipping VCS and
 * Typeward state folders. Symbolic links are never followed: they could pull a
 * file from outside the project into the upload.
 */
export async function listLocalFiles(cacheRoot: string, startRel = ""): Promise<LocalListing> {
  const listing: LocalListing = { relPaths: [], complete: true };
  const walk = async (dirRel: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) {
      listing.complete = false;
      return;
    }
    let entries;
    try {
      entries = await readDir(dirRel ? cachePathForRemoteRel(cacheRoot, dirRel) : cacheRoot);
    } catch {
      listing.complete = false;
      return;
    }
    for (const entry of entries) {
      if (listing.relPaths.length >= MAX_FILES) {
        listing.complete = false;
        return;
      }
      const rel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
      if (entry.isSymlink || !isSyncableName(rel)) continue;
      if (entry.isDirectory) {
        if (!isSkippedDir(entry.name)) await walk(rel, depth + 1);
      } else {
        listing.relPaths.push(rel);
      }
    }
  };
  await walk(startRel, 0);
  return listing;
}
