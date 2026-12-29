/** Absolute path of a project file. Tabs are identified by exactly this string. */
export function joinProjectPath(rootPath: string, relPath: string): string {
  const sep = rootPath.includes("\\") ? "\\" : "/";
  return rootPath.endsWith(sep) ? rootPath + relPath : rootPath + sep + relPath;
}

const normalize = (p: string): string => p.replace(/\\/g, "/");

/** Whether a file operation on this path is refused: it is in git's or
 *  Typeward's own folder. Rust decides; this only keeps the menus honest. */
export const isProtectedPath = (relPath: string): boolean =>
  /^\.(git|typeward)(\/|$)/i.test(normalize(relPath));

/**
 * The part of `filePath` below `rootPath`, or null when it lies outside.
 *
 * Case-insensitive because Windows and default macOS filesystems are, and the
 * OS may hand us another drive-letter case than the one the library recorded.
 */
export function relPathWithin(rootPath: string, filePath: string): string | null {
  const root = normalize(rootPath).replace(/\/+$/, "");
  const file = normalize(filePath);
  if (!file.toLowerCase().startsWith(root.toLowerCase() + "/")) return null;
  return file.slice(root.length + 1);
}
