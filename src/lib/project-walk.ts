/** What a file takes in from others, as it is written there. */
interface Parsed {
  includes: string[];
}

/** `path` seen from `dir`, both inside the project, or null when it leaves it. */
function resolve(dir: string, path: string): string | null {
  const parts = path.startsWith("/") || !dir ? [] : dir.split("/");
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (part === "..") {
      if (parts.pop() === undefined) return null;
    } else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}
const dirOf = (relPath: string): string => relPath.slice(0, Math.max(0, relPath.lastIndexOf("/")));

/**
 * Reads a document that is split over several files, from its main file on.
 * Files are read once, until `filesChanged`, and parsed again only when their
 * text differs.
 */
export class ProjectWalk<T extends Parsed> {
  private readonly known = new Map<string, { text: string; parsed: T }>();
  private readonly onDisk = new Map<string, Promise<string | null>>();

  /**
   * `read` gives null for a file that is not there, and `parse` for one that is
   * of no interest, which is then not read at all.
   */
  constructor(
    private readonly read: (relPath: string) => Promise<string | null>,
    private readonly parse: (relPath: string) => ((text: string) => T) | null,
  ) {}

  filesChanged(): void {
    this.onDisk.clear();
  }

  /** `relPath` with the text it has now. */
  file(relPath: string, text: string): T | null {
    const known = this.known.get(relPath);
    if (known?.text === text) return known.parsed;
    const parsed = this.parse(relPath)?.(text) ?? null;
    if (parsed) this.known.set(relPath, { text, parsed });
    return parsed;
  }

  /**
   * Every file of the document once, or null without a main file. `openText`
   * gives the text of a file that is open, saved or not.
   */
  async from(
    mainFile: string,
    openText: (relPath: string) => string | undefined = () => undefined,
  ): Promise<T[] | null> {
    const seen = new Set<string>();
    const found: T[] = [];
    const visit = async (candidates: Iterable<string | null>): Promise<void> => {
      for (const relPath of candidates) {
        if (relPath === null || !this.parse(relPath)) continue;
        if (seen.has(relPath)) return;
        const text = openText(relPath) ?? (await this.fromDisk(relPath));
        if (text === null) continue;
        seen.add(relPath);
        const parsed = this.file(relPath, text)!;
        found.push(parsed);
        for (const target of parsed.includes) await visit(places(relPath, target));
        return;
      }
    };
    const places = (from: string, target: string): Set<string | null> => {
      if (/\.typ$/i.test(from)) return new Set([resolve(dirOf(from), target)]);
      // LaTeX looks from the folder it runs in, and packages for split
      // documents also from that of the file. The ending is optional.
      const names = /\.(?:tex|sty|cls)$/i.test(target) ? [target] : [`${target}.tex`, target];
      return new Set(
        [dirOf(mainFile), dirOf(from)].flatMap((dir) => names.map((n) => resolve(dir, n))),
      );
    };
    await visit([mainFile]);
    return found.length > 0 ? found : null;
  }

  private fromDisk(relPath: string): Promise<string | null> {
    let text = this.onDisk.get(relPath);
    if (!text) this.onDisk.set(relPath, (text = this.read(relPath)));
    return text;
  }
}
