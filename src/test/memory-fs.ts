import { vi } from "vitest";

/**
 * In-memory stand-in for `@tauri-apps/plugin-fs` that stores bytes, so a test
 * can assert on what ended up on disk instead of on which calls were made.
 *
 * ```ts
 * vi.mock("@tauri-apps/plugin-fs", async () =>
 *   (await import("~/test/memory-fs")).pluginFsMock);
 * ```
 *
 * It keeps the behaviours sync code has to survive: a write into a missing
 * directory fails, a rename replaces its target, `readTextFile` decodes
 * lossily, and `ignoreCase` makes names behave as on Windows and macOS.
 */

interface MemoryFile {
  path: string;
  bytes: Uint8Array<ArrayBuffer>;
  mtimeMs: number;
}

function normalize(path: string | URL): string {
  const p = String(path).replace(/\\/g, "/").replace(/\/+/g, "/");
  return p.length > 1 ? p.replace(/\/$/, "") : p;
}

function parentOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/")) || "/";
}

function toBytes(content: string | Uint8Array): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(
    typeof content === "string" ? new TextEncoder().encode(content) : content,
  );
}

class MemoryFs {
  private files = new Map<string, MemoryFile>();
  private dirs = new Map<string, string>();
  readonly symlinks = new Set<string>();
  ignoreCase = false;
  /** mtime given to files written through the fs API; advances per write. */
  now = 1_000_000;
  /** Return an error to make the matching operation fail. */
  fail: ((op: string, path: string) => Error | undefined) | null = null;

  reset(): void {
    this.files.clear();
    this.dirs.clear();
    this.symlinks.clear();
    this.ignoreCase = false;
    this.now = 1_000_000;
    this.fail = null;
  }

  /** Create or replace a file, parents included, the way another program would. */
  put(path: string, content: string | Uint8Array, mtimeMs = (this.now += 1_000)): void {
    const p = normalize(path);
    this.makeDirs(parentOf(p));
    this.set(p, toBytes(content), mtimeMs);
  }

  delete(path: string): void {
    this.files.delete(this.key(normalize(path)));
  }

  has(path: string): boolean {
    return this.files.has(this.key(normalize(path)));
  }

  bytes(path: string): number[] | null {
    const f = this.files.get(this.key(normalize(path)));
    return f ? [...f.bytes] : null;
  }

  text(path: string): string | null {
    const f = this.files.get(this.key(normalize(path)));
    return f ? new TextDecoder().decode(f.bytes) : null;
  }

  /** Paths under `root`, relative to it, without Typeward's own state. */
  list(root: string): string[] {
    const prefix = `${normalize(root)}/`;
    return [...this.files.values()]
      .map((f) => f.path)
      .filter((p) => p.startsWith(prefix) && !p.includes("/.typeward/"))
      .map((p) => p.slice(prefix.length))
      .sort();
  }

  allPaths(): string[] {
    return [...this.files.values()].map((f) => f.path).sort();
  }

  // ---- plugin-fs surface --------------------------------------------------

  exists = async (path: string | URL): Promise<boolean> => {
    const p = normalize(path);
    this.check("exists", p);
    return this.files.has(this.key(p)) || this.isDir(p);
  };

  mkdir = async (path: string | URL, opts?: { recursive?: boolean }): Promise<void> => {
    const p = normalize(path);
    this.check("mkdir", p);
    if (!opts?.recursive && !this.isDir(parentOf(p))) throw new Error(`os error 3: ${p}`);
    this.makeDirs(p);
  };

  readFile = async (path: string | URL): Promise<Uint8Array<ArrayBuffer>> => {
    const p = normalize(path);
    this.check("readFile", p);
    const f = this.files.get(this.key(p));
    if (!f) throw new Error(`os error 2: ${p}`);
    return Uint8Array.from(f.bytes);
  };

  readTextFile = async (path: string | URL): Promise<string> => {
    const p = normalize(path);
    this.check("readTextFile", p);
    return new TextDecoder().decode(await this.readFile(p));
  };

  writeFile = async (path: string | URL, data: Uint8Array): Promise<void> => {
    const p = normalize(path);
    this.check("writeFile", p);
    if (!this.isDir(parentOf(p))) throw new Error(`os error 3: ${p}`);
    this.set(p, toBytes(data), (this.now += 1_000));
  };

  writeTextFile = async (path: string | URL, data: string): Promise<void> => {
    await this.writeFile(path, new TextEncoder().encode(data));
  };

  remove = async (path: string | URL, opts?: { recursive?: boolean }): Promise<void> => {
    const p = normalize(path);
    this.check("remove", p);
    if (this.files.delete(this.key(p))) return;
    if (!this.isDir(p)) throw new Error(`os error 2: ${p}`);
    const inside = this.under(p);
    if (inside.length > 0 && !opts?.recursive) throw new Error(`os error 145: ${p}`);
    for (const f of inside) this.files.delete(this.key(f.path));
    for (const [k, d] of [...this.dirs]) {
      if (d === p || d.startsWith(`${p}/`)) this.dirs.delete(k);
    }
  };

  rename = async (from: string | URL, to: string | URL): Promise<void> => {
    const src = normalize(from);
    const dst = normalize(to);
    this.check("rename", src);
    this.check("rename", dst);
    if (!this.isDir(parentOf(dst))) throw new Error(`os error 3: ${dst}`);
    const file = this.files.get(this.key(src));
    if (file) {
      this.files.delete(this.key(src));
      this.files.set(this.key(dst), { ...file, path: dst });
      return;
    }
    if (!this.isDir(src)) throw new Error(`os error 2: ${src}`);
    for (const f of this.under(src)) {
      const moved = dst + f.path.slice(src.length);
      this.files.delete(this.key(f.path));
      this.files.set(this.key(moved), { ...f, path: moved });
    }
    for (const [k, d] of [...this.dirs]) {
      if (d === src || d.startsWith(`${src}/`)) {
        this.dirs.delete(k);
        const moved = dst + d.slice(src.length);
        this.dirs.set(this.key(moved), moved);
      }
    }
  };

  stat = async (path: string | URL) => {
    const p = normalize(path);
    this.check("stat", p);
    const f = this.files.get(this.key(p));
    if (!f && !this.isDir(p)) throw new Error(`os error 2: ${p}`);
    return {
      isFile: !!f,
      isDirectory: !f,
      isSymlink: false,
      size: f?.bytes.byteLength ?? 0,
      mtime: f ? new Date(f.mtimeMs) : new Date(0),
    };
  };

  readDir = async (path: string | URL) => {
    const p = normalize(path);
    this.check("readDir", p);
    if (!this.isDir(p)) throw new Error(`os error 3: ${p}`);
    const prefix = this.key(p === "/" ? "/" : `${p}/`);
    const seen = new Map<string, { name: string; isDirectory: boolean }>();
    const add = (full: string, isDirectory: boolean) => {
      if (!this.key(full).startsWith(prefix)) return;
      const rest = full.slice(prefix.length);
      if (rest && !rest.includes("/")) seen.set(rest, { name: rest, isDirectory });
    };
    for (const d of this.dirs.values()) add(d, true);
    for (const f of this.files.values()) add(f.path, false);
    return [...seen.values()].map(({ name, isDirectory }) => {
      const isSymlink = this.symlinks.has(`${p}/${name}`);
      return {
        name,
        isDirectory: isDirectory && !isSymlink,
        isFile: !isDirectory && !isSymlink,
        isSymlink,
      };
    });
  };

  private key(path: string): string {
    return this.ignoreCase ? path.toLowerCase() : path;
  }

  private set(path: string, bytes: Uint8Array<ArrayBuffer>, mtimeMs: number): void {
    // Writing through another spelling keeps the name the file already has.
    const existing = this.files.get(this.key(path));
    this.files.set(this.key(path), { path: existing?.path ?? path, bytes, mtimeMs });
  }

  private isDir(path: string): boolean {
    return path === "/" || this.dirs.has(this.key(path));
  }

  private makeDirs(path: string): void {
    for (let d = path; d !== "/" && d !== ""; d = parentOf(d)) {
      if (!this.dirs.has(this.key(d))) this.dirs.set(this.key(d), d);
    }
  }

  private under(dir: string): MemoryFile[] {
    const prefix = this.key(`${dir}/`);
    return [...this.files.values()].filter((f) => this.key(f.path).startsWith(prefix));
  }

  private check(op: string, path: string): void {
    const err = this.fail?.(op, path);
    if (err) throw err;
  }
}

export const memoryFs = new MemoryFs();

export const pluginFsMock = {
  exists: vi.fn(memoryFs.exists),
  mkdir: vi.fn(memoryFs.mkdir),
  readDir: vi.fn(memoryFs.readDir),
  readFile: vi.fn(memoryFs.readFile),
  readTextFile: vi.fn(memoryFs.readTextFile),
  remove: vi.fn(memoryFs.remove),
  rename: vi.fn(memoryFs.rename),
  stat: vi.fn(memoryFs.stat),
  writeFile: vi.fn(memoryFs.writeFile),
  writeTextFile: vi.fn(memoryFs.writeTextFile),
};
