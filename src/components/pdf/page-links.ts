/** Links and destinations of a PDF, turned into page coordinates. Pure. */
import type { PtRect } from "~/components/pdf/annotation-rects";
import { isExternalLink } from "~/lib/external-link";

/** A place in the document: 1-based page, points from its top-left corner. */
export interface PagePoint {
  page: number;
  x: number;
  y: number;
}

/** What a link or an outline entry points at, as the file has it. */
export type LinkTarget =
  | { kind: "external"; url: string }
  | { kind: "internal"; dest: string | unknown[] };

/** A link with its destination looked up. */
export type FollowableLink = { url: string } | { at: PagePoint };

export type PageLink = FollowableLink & {
  /** One box per line the link text covers, in unscaled page points. */
  rects: PtRect[];
};

type ToPage = (x: number, y: number) => number[];

/** A box given by two opposite corners in PDF space. */
function toRect(toPage: ToPage, x1: number, y1: number, x2: number, y2: number): PtRect {
  const [ax = 0, ay = 0] = toPage(x1, y1);
  const [bx = 0, by = 0] = toPage(x2, y2);
  return {
    left: Math.min(ax, bx),
    top: Math.min(ay, by),
    width: Math.abs(ax - bx),
    height: Math.abs(ay - by),
  };
}

/**
 * Null for anything that is neither a place in this document nor a web or mail
 * address: files, other programs and scripts are not links here at all.
 */
export function linkTarget(raw: { url?: unknown; dest?: unknown }): LinkTarget | null {
  if (typeof raw.url === "string" && raw.url) {
    return isExternalLink(raw.url) ? { kind: "external", url: raw.url } : null;
  }
  if ((typeof raw.dest === "string" && raw.dest) || Array.isArray(raw.dest)) {
    return { kind: "internal", dest: raw.dest };
  }
  return null;
}

/** The link annotations of a page as pdf.js reports them. */
export function pageLinks(
  annotations: readonly unknown[],
  toPage: ToPage,
): { rects: PtRect[]; target: LinkTarget }[] {
  const out: { rects: PtRect[]; target: LinkTarget }[] = [];
  for (const a of annotations as {
    subtype?: string;
    rect?: number[];
    quadPoints?: ArrayLike<number> | null;
    url?: unknown;
    dest?: unknown;
  }[]) {
    if (a.subtype !== "Link") continue;
    const target = linkTarget(a);
    if (!target) continue;
    const rects: PtRect[] = [];
    const q = a.quadPoints;
    if (q && q.length >= 8) {
      // pdf.js orders each quad as top left, top right, bottom left, bottom right.
      for (let i = 0; i + 8 <= q.length; i += 8) {
        rects.push(toRect(toPage, q[i]!, q[i + 1]!, q[i + 6]!, q[i + 7]!));
      }
    } else if (a.rect && a.rect.length === 4) {
      rects.push(toRect(toPage, a.rect[0]!, a.rect[1]!, a.rect[2]!, a.rect[3]!));
    }
    if (rects.length > 0) out.push({ rects, target });
  }
  return out;
}

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

/**
 * The point an explicit destination array names on its page, in PDF space.
 * Null coordinates mean "the page's own edge".
 */
export function destPoint(dest: readonly unknown[]): { x: number | null; y: number | null } {
  const kind = (dest[1] as { name?: string } | undefined)?.name;
  switch (kind) {
    case "XYZ":
      return { x: num(dest[2]), y: num(dest[3]) };
    case "FitH":
    case "FitBH":
      return { x: null, y: num(dest[2]) };
    case "FitV":
    case "FitBV":
      return { x: num(dest[2]), y: null };
    case "FitR":
      return { x: num(dest[2]), y: num(dest[5]) };
    default:
      return { x: null, y: null };
  }
}

/** The link under a point, if any. */
export function linkAt(links: readonly PageLink[], x: number, y: number): PageLink | null {
  // A little slack: a link box is as tight as the letters in it.
  const near = 1.5;
  return (
    links.find((l) =>
      l.rects.some(
        (r) =>
          x >= r.left - near &&
          x <= r.left + r.width + near &&
          y >= r.top - near &&
          y <= r.top + r.height + near,
      ),
    ) ?? null
  );
}

/** One line of the document's outline, in reading order. */
export interface OutlineEntry {
  /** Empty when the file gives it none. */
  title: string;
  /** 0 for a top-level entry. */
  level: number;
  /** Null when the entry leads nowhere. */
  link: FollowableLink | null;
}

interface RawOutlineNode {
  title?: string;
  url?: unknown;
  dest?: unknown;
  items?: RawOutlineNode[];
}

/** Deeper levels than this are drawn at the same indent, and a broken file can
 *  nest without end. */
const MAX_OUTLINE_DEPTH = 32;

export function flattenOutline(
  nodes: readonly RawOutlineNode[] | null,
): { title: string; level: number; target: LinkTarget | null }[] {
  const out: { title: string; level: number; target: LinkTarget | null }[] = [];
  const walk = (list: readonly RawOutlineNode[], level: number) => {
    for (const n of list) {
      const title = (n.title ?? "").replace(/\s+/g, " ").trim();
      out.push({ title, level, target: linkTarget(n) });
      if (n.items?.length && level < MAX_OUTLINE_DEPTH) walk(n.items, level + 1);
    }
  };
  walk(nodes ?? [], 0);
  return out;
}

/**
 * The entry a reader at `pos` is in: the last one that starts at or before it.
 * -1 above the first entry.
 */
export function currentOutlineIndex(
  entries: readonly OutlineEntry[],
  pos: { page: number; y: number },
): number {
  let best = -1;
  for (let i = 0; i < entries.length; i++) {
    const link = entries[i]!.link;
    if (!link || !("at" in link)) continue;
    const { at } = link;
    if (at.page < pos.page || (at.page === pos.page && at.y <= pos.y)) best = i;
  }
  return best;
}
