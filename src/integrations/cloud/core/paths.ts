/**
 * Cache directory layout for cloud-backed projects.
 *
 * Each cloud-backed project lives at:
 *   <projectsRoot>/.remote-cache/<providerId>/<projectId>/
 *
 * Inside that cache root, the project is a normal Typeward project — same
 * `.typeward/` sidecar, same file watcher, same compile pipeline. The
 * cloud sync engine only manages the cache contents; everything else
 * works because the cache *is* a project directory.
 *
 * Provider-specific state (cursor, id↔path map) lives under
 * `<cache>/.typeward/integrations/<providerStateSegment(providerId)>/`.
 */

/**
 * A remote-relative path that has passed `normalizeRemoteRelPath` — the single
 * producer. Branding it makes the funnel visible to the compiler: engine data
 * structures that key on remote paths (the sync-state manifest, the pending
 * push set, the echo-suppression map) require this type, so a raw provider
 * string (a WebDAV href) cannot be inserted without first passing the
 * traversal / `.typeward` / absolute-path rejection. Runtime value is a plain
 * string; the brand exists only at compile time.
 */
export type NormalizedRelPath = string & { readonly __normalizedRemoteRelPath: unique symbol };

export const REMOTE_CACHE_DIR = ".remote-cache";

/**
 * A provider id is an identifier, not a filename: the WebDAV one is
 * `webdav:<username>@<host>`, and Windows rejects a path component containing
 * `< > : " / \ | ? *`, a control character, or a trailing dot or space
 * (os error 123). Spelling one into a directory name made every WebDAV project
 * fail to open there, at the first cursor write.
 *
 * Percent-encode the offending characters rather than stripping or replacing
 * them, so the mapping stays reversible and two account ids can never collapse
 * onto one state directory (which would silently merge their sync baselines).
 * `%` is in the escaped set and is substituted in the same pass, so an id that
 * already contains a percent sign round-trips too.
 */
export function providerStateSegment(providerId: string): string {
  const escape = (c: string) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`;
  return providerId
    .replace(/[%<>:"/\\|?*\u0000-\u001f]/g, escape)
    .replace(/[. ]$/, escape);
}

export function providerCacheRoot(projectsRoot: string, providerId: string): string {
  return joinPath(projectsRoot, REMOTE_CACHE_DIR, providerStateSegment(providerId));
}

export function projectCacheRoot(
  projectsRoot: string,
  providerId: string,
  projectId: string,
): string {
  return joinPath(providerCacheRoot(projectsRoot, providerId), projectId);
}

export function cursorPath(
  projectsRoot: string,
  providerId: string,
  projectId: string,
): string {
  return providerStatePath(
    projectCacheRoot(projectsRoot, providerId, projectId),
    providerId,
    "cursor",
  );
}

export function cursorPathForCacheRoot(cacheRoot: string, providerId: string): string {
  return providerStatePath(cacheRoot, providerId, "cursor");
}

export function idMapPath(
  projectsRoot: string,
  providerId: string,
  projectId: string,
): string {
  return providerStatePath(
    projectCacheRoot(projectsRoot, providerId, projectId),
    providerId,
    "idmap.json",
  );
}

export function idMapPathForCacheRoot(cacheRoot: string, providerId: string): string {
  return providerStatePath(cacheRoot, providerId, "idmap.json");
}

export function syncStatePathForCacheRoot(cacheRoot: string, providerId: string): string {
  return providerStatePath(cacheRoot, providerId, "sync-state.json");
}

/** What makes a folder a project. When it is gone, the rest probably is too. */
export function projectFilePath(cacheRoot: string): string {
  return joinPath(cacheRoot, ".typeward", "project.json");
}

export function providerStateDir(cacheRoot: string, providerId: string): string {
  return joinPath(cacheRoot, ".typeward", "integrations", providerStateSegment(providerId));
}

/**
 * Where bytes land before they are renamed into the project, so a transfer that
 * dies halfway never leaves a torn file at a real path. Inside `.typeward`, so
 * neither the watcher nor sync itself ever sees it.
 */
export function stagingDir(cacheRoot: string, providerId: string): string {
  return joinPath(providerStateDir(cacheRoot, providerId), "staging");
}

export function stagingPath(cacheRoot: string, providerId: string, name: string): string {
  return joinPath(stagingDir(cacheRoot, providerId), name);
}

/**
 * Where the state directory sat before provider ids were escaped. The raw id is
 * a legal directory name on macOS and Linux, so installs that synced there
 * already hold their cursor and manifest under it; the engine adopts one before
 * reading its baseline. Equal to `providerStateDir` for an id that needs no
 * escaping, which is every id but WebDAV's.
 */
export function legacyProviderStateDir(cacheRoot: string, providerId: string): string {
  return joinPath(cacheRoot, ".typeward", "integrations", providerId);
}

/** Windows drops dots and spaces at the end of a name, so `a. ` opens `a`. */
function withoutTail(segment: string): string {
  return segment.replace(/[. ]+$/, "");
}

/**
 * One spelling per name for disks that ignore letter case (Windows, macOS),
 * store accents decomposed (HFS+) or drop the end of a name (Windows). Two paths
 * with the same key are one file there, and two files on Linux.
 */
export function pathKey(relPath: string): string {
  return relPath.normalize("NFC").toLowerCase().split("/").map(withoutTail).join("/");
}

function providerStatePath(cacheRoot: string, providerId: string, fileName: string): string {
  return joinPath(providerStateDir(cacheRoot, providerId), fileName);
}

/** Characters HFS+ ignores in a name, so `.g\u200cit` opens `.git` there. */
const IGNORED_IN_NAMES = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g;

/**
 * True when a name opens Typeward's state folder or a git folder, on any system.
 * Content from a server must reach neither: one holds the sync state, the other
 * can hold hooks, which git runs as programs. Keep in step with
 * `is_protected_name` in `src-tauri/src/project.rs`.
 */
export function isProtectedName(name: string): boolean {
  // Windows drops dots and spaces at the end, and `:` starts a stream name.
  const base = withoutTail(name.replace(IGNORED_IN_NAMES, "").split(":")[0]).toLowerCase();
  if (base === ".git" || base === ".typeward") return true;
  // Short names NTFS gives them: six letters and a number, or two letters and a
  // hash once four names in the folder share the first form.
  return /^(git|typewa|(gi|ty)[0-9a-f]{4})~\d+$/.test(base);
}

/**
 * Check a relative path and bring it to forward slashes. Nothing else changes:
 * ` a.tex` and `a.tex` are two files, and treating one as the other would look
 * up the wrong one on the server.
 */
export function normalizeRemoteRelPath(relPath: string): NormalizedRelPath {
  const normalized = relPath.replace(/\\/g, "/");
  if (
    !normalized ||
    normalized.includes("\0") ||
    normalized.startsWith("/") ||
    normalized.startsWith("//") ||
    /^[a-z]:/i.test(normalized)
  ) {
    throw new Error(`Unsafe remote path '${relPath}'`);
  }

  // Judged by what Windows makes of each name: `.typeward.` opens `.typeward`.
  const names = normalized.split("/").map(withoutTail);
  if (names.some((name) => !name)) {
    throw new Error(`Unsafe remote path '${relPath}'`);
  }
  // At any depth: a nested folder can be a project or a repository of its own.
  if (normalized.split("/").some(isProtectedName)) {
    throw new Error(`Remote path '${relPath}' targets internal state`);
  }
  return normalized as NormalizedRelPath;
}

export function cachePathForRemoteRel(cacheRoot: string, relPath: string): string {
  return joinPath(cacheRoot, normalizeRemoteRelPath(relPath));
}

/**
 * Cross-platform path join — keeps the code paths working on both Win
 * (`\`) and unix. Strips redundant separators and leading slashes from
 * the right-hand segments so callers can pass relative paths without
 * worrying about an accidental absolute.
 */
function joinPath(...segments: string[]): string {
  if (segments.length === 0) return "";
  const sep = segments[0].includes("\\") ? "\\" : "/";
  const cleaned = segments
    .filter((s) => s != null && s !== "")
    .map((s, i) => (i === 0 ? s.replace(/[\\/]+$/, "") : s.replace(/^[\\/]+|[\\/]+$/g, "")));
  return cleaned.join(sep);
}
