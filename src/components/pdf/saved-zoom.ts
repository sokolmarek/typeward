import type { ZoomMode } from "~/components/pdf/zoom";

/**
 * The preview zoom of each project. Webview local storage, like the open tabs:
 * the right zoom depends on this machine's screen, so it must not travel with
 * the project folder.
 */
const KEY = "typeward.pdf-zoom";
const MAX_PROJECTS = 40;

const isZoom = (v: unknown): v is ZoomMode =>
  v === "fit-width" ||
  v === "fit-page" ||
  (typeof v === "number" && Number.isFinite(v) && v >= 25 && v <= 400);

/** The folder a compiled PDF belongs to; builds land in its `.typeward`. */
export function projectOfPdf(path: string): string {
  const unified = path.replace(/\\/g, "/");
  const at = unified.lastIndexOf("/.typeward/");
  return at > 0 ? unified.slice(0, at) : unified;
}

/** Most recently changed first. */
function readAll(): [string, ZoomMode][] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (e): e is [string, ZoomMode] =>
        Array.isArray(e) && typeof e[0] === "string" && isZoom(e[1]),
    );
  } catch {
    return [];
  }
}

export function readSavedZoom(pdfPath: string): ZoomMode | null {
  const project = projectOfPdf(pdfPath);
  return readAll().find(([p]) => p === project)?.[1] ?? null;
}

export function writeSavedZoom(pdfPath: string, zoom: ZoomMode): void {
  const project = projectOfPdf(pdfPath);
  const others = readAll().filter(([p]) => p !== project);
  const entries: [string, ZoomMode][] = [[project, zoom], ...others];
  try {
    localStorage.setItem(KEY, JSON.stringify(entries.slice(0, MAX_PROJECTS)));
  } catch {
    /* Storage is full or blocked: the next open uses the default zoom. */
  }
}
