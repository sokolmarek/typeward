import type * as DavIpc from "~/integrations/cloud/webdav/ipc";

/**
 * In-memory WebDAV server behind the `webdav_*` IPC wrappers, so sync tests run
 * the real provider and the real engine against stored bytes and revisions.
 *
 * ```ts
 * vi.mock("~/integrations/cloud/webdav/ipc", async () =>
 *   (await import("~/test/memory-dav")).davIpcMock);
 * ```
 */

interface RemoteEntry {
  bytes: Uint8Array;
  etag: string;
  modifiedMs: number;
}

function toBytes(content: string | Uint8Array): Uint8Array {
  return Uint8Array.from(
    typeof content === "string" ? new TextEncoder().encode(content) : content,
  );
}

/** The Display string a `WebdavError::Status` crosses the bridge as. */
export function davStatus(status: number, detail = ""): string {
  return `server returned ${status}: ${detail}`;
}

class MemoryDav {
  private files = new Map<string, RemoteEntry>();
  private revision = 0;
  /**
   * `strong`: every file has a strong ETag. `weak`: ETags are listed, but a
   * strong `If-Match` comparison never succeeds. `none`: no ETags at all, so
   * any `If-Match` fails, as RFC 9110 asks.
   */
  etags: "strong" | "weak" | "none" = "strong";
  /** Files the server serves but leaves out of folder listings. */
  unlisted = new Set<string>();
  /** Requests in order, for example `PUT a.tex`. */
  log: string[] = [];
  /** The condition each PUT carried, by path, most recent last. */
  conditions: Array<{ relPath: string; ifMatch?: string; ifNoneMatch?: boolean }> = [];
  /** Runs before a request is served; throw to fail it. */
  before: ((request: string) => void | Promise<void>) | null = null;
  /** Runs after a request was served and before the client sees the answer. */
  after: ((request: string) => void | Promise<void>) | null = null;

  reset(): void {
    this.files.clear();
    this.revision = 0;
    this.etags = "strong";
    this.unlisted.clear();
    this.log = [];
    this.conditions = [];
    this.before = null;
    this.after = null;
  }

  /** Store a file the way another device would. */
  put(relPath: string, content: string | Uint8Array, modifiedMs = Date.UTC(2026, 0, 1)): void {
    this.files.set(relPath, {
      bytes: toBytes(content),
      etag: `etag-${++this.revision}`,
      modifiedMs,
    });
  }

  delete(relPath: string): void {
    this.files.delete(relPath);
  }

  text(relPath: string): string | null {
    const f = this.files.get(relPath);
    return f ? new TextDecoder().decode(f.bytes) : null;
  }

  bytes(relPath: string): number[] | null {
    const f = this.files.get(relPath);
    return f ? [...f.bytes] : null;
  }

  list(): string[] {
    return [...this.files.keys()].sort();
  }

  requests(method: string): string[] {
    return this.log.filter((r) => r.startsWith(`${method} `)).map((r) => r.slice(method.length + 1));
  }

  // ---- webdav ipc surface -------------------------------------------------

  webdavPropfind: typeof DavIpc.webdavPropfind = (_account, relPath, depth) =>
    this.serve(`PROPFIND${depth} ${relPath}`, () => {
      if (depth === 0) {
        const file = this.files.get(relPath);
        if (!file) throw davStatus(404, "Not Found");
        return { entries: [this.entry(relPath, file)] };
      }
      const prefix = relPath ? `${relPath}/` : "";
      const dirs = new Set<string>();
      const entries: DavIpc.WebdavEntry[] = [];
      for (const [path, file] of this.files) {
        if (!path.startsWith(prefix) || this.unlisted.has(path)) continue;
        const rest = path.slice(prefix.length);
        const slash = rest.indexOf("/");
        if (slash < 0) entries.push(this.entry(path, file));
        else dirs.add(prefix + rest.slice(0, slash));
      }
      return {
        entries: [...[...dirs].map((d) => ({ relPath: d, isDir: true })), ...entries],
      };
    });

  webdavGet: typeof DavIpc.webdavGet = (_account, relPath) =>
    this.serve(`GET ${relPath}`, () => {
      const file = this.files.get(relPath);
      if (!file) throw davStatus(404, "Not Found");
      return { etag: this.etagOf(file), body: Uint8Array.from(file.bytes) };
    });

  webdavPut: typeof DavIpc.webdavPut = (_account, relPath, body, condition = {}) =>
    this.serve(`PUT ${relPath}`, () => {
      this.conditions.push({ relPath, ...condition });
      const current = this.files.get(relPath);
      if (condition.ifNoneMatch && current) throw davStatus(412, "Precondition Failed");
      if (condition.ifMatch !== undefined && !this.matches(current, condition.ifMatch)) {
        throw davStatus(412, "Precondition Failed");
      }
      this.put(relPath, body, Date.UTC(2026, 5, 1) + this.revision * 1_000);
      return { etag: this.etagOf(this.files.get(relPath)!) };
    });

  webdavDelete: typeof DavIpc.webdavDelete = (_account, relPath, ifMatch) =>
    this.serve(`DELETE ${relPath}`, () => {
      const current = this.files.get(relPath);
      if (current && ifMatch !== undefined && !this.matches(current, ifMatch)) {
        throw davStatus(412, "Precondition Failed");
      }
      this.files.delete(relPath);
    });

  webdavMkcol: typeof DavIpc.webdavMkcol = (_account, relPath) =>
    this.serve(`MKCOL ${relPath}`, () => undefined);

  private matches(current: RemoteEntry | undefined, ifMatch: string): boolean {
    return !!current && this.etags === "strong" && current.etag === ifMatch;
  }

  private etagOf(file: RemoteEntry): string | undefined {
    return this.etags === "none" ? undefined : file.etag;
  }

  private entry(relPath: string, file: RemoteEntry): DavIpc.WebdavEntry {
    return {
      relPath,
      isDir: false,
      etag: this.etagOf(file),
      size: file.bytes.byteLength,
      lastModified: new Date(file.modifiedMs).toUTCString(),
    };
  }

  private async serve<T>(request: string, answer: () => T): Promise<T> {
    this.log.push(request);
    await this.before?.(request);
    const result = answer();
    await this.after?.(request);
    return result;
  }
}

export const memoryDav = new MemoryDav();

export const davIpcMock: Omit<
  typeof DavIpc,
  "webdavValidateHost" | "webdavStatusProbe" | "webdavEnrollProbe"
> = {
  webdavPropfind: memoryDav.webdavPropfind,
  webdavGet: memoryDav.webdavGet,
  webdavPut: memoryDav.webdavPut,
  webdavDelete: memoryDav.webdavDelete,
  webdavMkcol: memoryDav.webdavMkcol,
};
