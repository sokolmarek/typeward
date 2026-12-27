/** Absolute path of a project file. Tabs are identified by exactly this string. */
export function joinProjectPath(rootPath: string, relPath: string): string {
  const sep = rootPath.includes("\\") ? "\\" : "/";
  return rootPath.endsWith(sep) ? rootPath + relPath : rootPath + sep + relPath;
}

const normalize = (p: string): string => p.replace(/\\/g, "/");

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
