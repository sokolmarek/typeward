import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// WebDAV transport (PROPFIND / GET / PUT / DELETE / status) lives in Rust behind
// ./ipc; the fs plugin only writes downloaded bytes. Stub both so the
// poll-and-diff delta, revOf fallback, and two-path-space bridge run headlessly.
vi.mock("@tauri-apps/plugin-fs", () => ({
  writeFile: vi.fn(async () => {}),
}));

vi.mock("./ipc", () => ({
  webdavPropfind: vi.fn(),
  webdavGet: vi.fn(),
  webdavPut: vi.fn(),
  webdavMkcol: vi.fn(),
  webdavDelete: vi.fn(),
  webdavStatusProbe: vi.fn(),
}));

import { writeFile } from "@tauri-apps/plugin-fs";

import {
  webdavDelete,
  webdavGet,
  webdavMkcol,
  webdavPropfind,
  webdavPut,
  webdavStatusProbe,
  type WebdavAccount,
  type WebdavEntry,
} from "./ipc";
import { createWebdavProvider } from "./provider";
import { normalizeRemoteRelPath } from "../core/paths";
import { RemoteChangedError } from "../core/remote-changed";
import { setLanguage } from "~/i18n";
import { davIpcMock, memoryDav } from "~/test/memory-dav";

const ACCOUNT: WebdavAccount = {
  accountId: "acc-1",
  baseUrl: "https://dav.example.com/remote.php/dav/files/user/",
  username: "user",
  allowPrivateHost: false,
};

function dir(relPath: string): WebdavEntry {
  return { relPath, isDir: true };
}

function file(
  relPath: string,
  extra: Partial<Pick<WebdavEntry, "etag" | "size" | "lastModified">> = {},
): WebdavEntry {
  return { relPath, isDir: false, etag: extra.etag, size: extra.size, lastModified: extra.lastModified };
}

/** Build a PROPFIND mock that resolves each directory to its listed entries.
 * `webdavPropfind(account, dir, depth)` — key on the dir argument. The server
 * has nothing at the `gone` paths. */
function propfindFrom(tree: Record<string, WebdavEntry[]>, gone: string[] = []) {
  vi.mocked(webdavPropfind).mockImplementation(async (_acc, relPath: string) => {
    if (gone.includes(relPath)) throw "server returned 404: Not Found";
    return { entries: tree[relPath] ?? [] };
  });
}

afterEach(async () => {
  vi.clearAllMocks();
  await setLanguage("en");
});

describe("createWebdavProvider status", () => {
  it("is ready when the probe succeeds", async () => {
    vi.mocked(webdavStatusProbe).mockResolvedValueOnce(true);
    expect(await createWebdavProvider(ACCOUNT).status()).toBe("ready");
  });

  it("is error when the probe fails or rejects", async () => {
    vi.mocked(webdavStatusProbe).mockResolvedValueOnce(false);
    expect(await createWebdavProvider(ACCOUNT).status()).toBe("error");
    vi.mocked(webdavStatusProbe).mockRejectedValueOnce(new Error("net"));
    expect(await createWebdavProvider(ACCOUNT).status()).toBe("error");
  });
});

describe("createWebdavProvider listRoots", () => {
  it("lists only the directories inside the shared Typeward folder", async () => {
    propfindFrom({
      Typeward: [
        dir("Typeward/Paper"),
        dir("Typeward/Notes"),
        file("Typeward/readme.md", { etag: "e" }),
      ],
      "": [dir("Unrelated")],
    });
    const roots = await createWebdavProvider(ACCOUNT).listRoots();
    expect(roots).toEqual([
      { id: "Typeward/Paper", name: "Paper" },
      { id: "Typeward/Notes", name: "Notes" },
    ]);
  });

  it("reads a missing Typeward folder as empty, not an error", async () => {
    vi.mocked(webdavPropfind).mockRejectedValueOnce("server returned 404: Not Found");
    await expect(createWebdavProvider(ACCOUNT).listRoots()).resolves.toEqual([]);
  });

  it("recognizes the answer whatever the language of the interface is", async () => {
    await setLanguage("cs");
    vi.mocked(webdavPropfind).mockRejectedValueOnce("server returned 404: Not Found");
    await expect(createWebdavProvider(ACCOUNT).listRoots()).resolves.toEqual([]);
  });

  it("still surfaces a non-404 listing failure", async () => {
    vi.mocked(webdavPropfind).mockRejectedValueOnce(new Error("server returned 401: see error 404 in the log"));
    await expect(createWebdavProvider(ACCOUNT).listRoots()).rejects.toThrow("401");
  });
});

describe("createWebdavProvider ensureFolder", () => {
  it("MKCOLs the folder without its surrounding slashes", async () => {
    vi.mocked(webdavMkcol).mockResolvedValueOnce(undefined);
    await createWebdavProvider(ACCOUNT).ensureFolder("/Typeward/My Thesis/");
    expect(webdavMkcol).toHaveBeenCalledWith(ACCOUNT, "Typeward/My Thesis");
  });
});

describe("createWebdavProvider enumerateFiles", () => {
  it("BFS-walks the subtree and strips the rootId prefix from relPaths", async () => {
    propfindFrom({
      "projects/paper": [
        file("projects/paper/main.tex", { etag: "e1", size: 10, lastModified: "t1" }),
        dir("projects/paper/sections"),
      ],
      "projects/paper/sections": [
        file("projects/paper/sections/intro.tex", { etag: "e2", size: 5, lastModified: "t2" }),
      ],
    });

    const { files, cursor } = await createWebdavProvider(ACCOUNT).enumerateFiles("projects/paper");

    // ids stay base-relative (what the Rust IPCs take); relPath is root-relative.
    expect(files).toEqual([
      { id: "projects/paper/main.tex", relPath: "main.tex", rev: "e1", size: 10, modifiedAt: "t1" },
      {
        id: "projects/paper/sections/intro.tex",
        relPath: "sections/intro.tex",
        rev: "e2",
        size: 5,
        modifiedAt: "t2",
      },
    ]);

    // The cursor is a serialized snapshot keyed by base-relative id.
    expect(JSON.parse(cursor)).toEqual({
      v: 1,
      snap: {
        "projects/paper/main.tex": "e1",
        "projects/paper/sections/intro.tex": "e2",
      },
    });
  });

  it("falls back to size+mtime for the rev when the server omits getetag", async () => {
    propfindFrom({ "": [file("a.tex", { size: 7, lastModified: "2026-01-01" })] });
    const { files } = await createWebdavProvider(ACCOUNT).enumerateFiles("");
    expect(files[0].rev).toBe("s:7:m:2026-01-01");
  });
});

describe("createWebdavProvider delta (poll-and-diff)", () => {
  it("derives added/modified/removed across two polls", async () => {
    const provider = createWebdavProvider(ACCOUNT);

    // Poll 1: initial snapshot, everything is "added".
    propfindFrom({
      "": [file("keep.tex", { etag: "k1" }), file("drop.tex", { etag: "d1" }), dir("sub")],
      sub: [file("sub/edit.tex", { etag: "s1" })],
    });
    const first = await provider.delta("", undefined);
    expect(first.changes.map((c) => c.kind).sort()).toEqual(["added", "added", "added"]);

    // Poll 2: keep unchanged, drop removed, edit changed, brand-new added.
    const tree = {
      "": [file("keep.tex", { etag: "k1" }), file("new.tex", { etag: "n1" }), dir("sub")],
      sub: [file("sub/edit.tex", { etag: "s2" })],
    };
    propfindFrom(tree, ["drop.tex"]);
    const second = await provider.delta("", first.nextCursor);

    const byKind = (k: string) => second.changes.filter((c) => c.kind === k);
    expect(byKind("added")).toEqual([
      { kind: "added", file: expect.objectContaining({ relPath: "new.tex", rev: "n1" }) },
    ]);
    expect(byKind("modified")).toEqual([
      { kind: "modified", file: expect.objectContaining({ relPath: "sub/edit.tex", rev: "s2" }) },
    ]);
    expect(byKind("removed")).toEqual([{ kind: "removed", relPath: "drop.tex" }]);

    // keep.tex (unchanged etag) produces no change.
    expect(second.changes.some((c) => "file" in c && c.file.relPath === "keep.tex")).toBe(false);
  });

  it("does not look into folders that never sync, nor report them as removed", async () => {
    const listed = (path: string) => [file(`${path}/x`, { etag: "x" })];
    propfindFrom({
      docs: [file("docs/a.tex", { etag: "a" }), dir("docs/.git"), dir("docs/node_modules")],
      "docs/.git": listed("docs/.git"),
      "docs/node_modules": listed("docs/node_modules"),
    });
    // An older version synced them, and the files are still here.
    const before = JSON.stringify({ v: 1, snap: { "docs/a.tex": "a", "docs/.git/x": "x" } });
    const tracked = [{ id: "docs/node_modules/x", relPath: "node_modules/x" }];

    const { changes, nextCursor } = await createWebdavProvider(ACCOUNT).delta(
      "docs",
      before,
      tracked,
    );

    expect(changes).toEqual([]);
    expect(JSON.parse(nextCursor).snap).toEqual({ "docs/a.tex": "a" });
  });

  it("detects an etag-less content change via the size+mtime rev fallback", async () => {
    const provider = createWebdavProvider(ACCOUNT);
    propfindFrom({ "": [file("a.tex", { size: 5, lastModified: "t1" })] });
    const first = await provider.delta("", undefined);
    expect(first.changes).toHaveLength(1);

    propfindFrom({ "": [file("a.tex", { size: 9, lastModified: "t2" })] });
    const second = await provider.delta("", first.nextCursor);
    expect(second.changes).toEqual([
      { kind: "modified", file: expect.objectContaining({ relPath: "a.tex", rev: "s:9:m:t2" }) },
    ]);
  });

  it("strips the rootId prefix from delta relPaths for a non-empty root", async () => {
    propfindFrom({ docs: [file("docs/paper.tex", { etag: "e1" })] });
    const first = await createWebdavProvider(ACCOUNT).delta("docs", undefined);
    expect(first.changes).toEqual([
      { kind: "added", file: expect.objectContaining({ id: "docs/paper.tex", relPath: "paper.tex" }) },
    ]);
  });
});

describe("createWebdavProvider download/upload round-trip", () => {
  it("downloads via the base-relative id and writes to the destination", async () => {
    const bytes = new TextEncoder().encode("BODY");
    vi.mocked(webdavGet).mockResolvedValueOnce({ etag: "e", body: bytes });

    await createWebdavProvider(ACCOUNT).downloadFile(
      { id: "projects/paper/main.tex", relPath: "main.tex", rev: "e" },
      "/cache/main.tex",
    );

    expect(webdavGet).toHaveBeenCalledWith(ACCOUNT, "projects/paper/main.tex");
    expect(writeFile).toHaveBeenCalledWith("/cache/main.tex", bytes);
  });

  it("joins the relPath back under the rootId and returns the base-relative id", async () => {
    const bytes = new TextEncoder().encode("hello");
    vi.mocked(webdavPut).mockResolvedValueOnce({ etag: "up-etag" });

    const meta = await createWebdavProvider(ACCOUNT).uploadFile(
      "projects/paper",
      "sections/intro.tex",
      bytes,
      { kind: "create" },
    );

    // joinUnderBase: rootId + relPath -> base-relative id used by the Rust IPC.
    // A first upload may only create the file, never replace one.
    expect(webdavPut).toHaveBeenCalledWith(ACCOUNT, "projects/paper/sections/intro.tex", bytes, {
      ifNoneMatch: true,
    });
    expect(meta).toEqual({
      id: "projects/paper/sections/intro.tex",
      relPath: "sections/intro.tex",
      rev: "up-etag",
      size: bytes.length,
    });
  });
});

/** The provider against an in-memory server that really checks conditions. */
describe("createWebdavProvider conditional writes", () => {
  const ROOT = "projects/paper";
  const NEW = new TextEncoder().encode("new");

  beforeEach(() => {
    memoryDav.reset();
    vi.mocked(webdavPropfind).mockImplementation(davIpcMock.webdavPropfind);
    vi.mocked(webdavPut).mockImplementation(davIpcMock.webdavPut);
    vi.mocked(webdavDelete).mockImplementation(davIpcMock.webdavDelete);
  });

  async function revOnServer(provider: ReturnType<typeof createWebdavProvider>) {
    return (await provider.statFile(ROOT, "main.tex"))!.rev!;
  }

  it("refuses to create a file that exists by now", async () => {
    memoryDav.put(`${ROOT}/main.tex`, "theirs");
    await expect(
      createWebdavProvider(ACCOUNT).uploadFile(ROOT, "main.tex", NEW, { kind: "create" }),
    ).rejects.toBeInstanceOf(RemoteChangedError);
    expect(memoryDav.text(`${ROOT}/main.tex`)).toBe("theirs");
  });

  for (const etags of ["strong", "weak", "none"] as const) {
    describe(`with ${etags} ETags`, () => {
      beforeEach(() => {
        memoryDav.etags = etags;
        memoryDav.put(`${ROOT}/main.tex`, "old");
      });

      it("uploads over the revision it knows and returns the new one", async () => {
        const provider = createWebdavProvider(ACCOUNT);
        const rev = await revOnServer(provider);
        const uploaded = await provider.uploadFile(ROOT, "main.tex", NEW, {
          kind: "unchanged",
          rev,
        });
        expect(memoryDav.text(`${ROOT}/main.tex`)).toBe("new");
        expect(uploaded.rev).toBe(await revOnServer(provider));
      });

      it("refuses to overwrite or delete a revision it does not know", async () => {
        const provider = createWebdavProvider(ACCOUNT);
        const rev = await revOnServer(provider);
        memoryDav.put(`${ROOT}/main.tex`, "their edit", Date.UTC(2030, 0, 1));

        await expect(
          provider.uploadFile(ROOT, "main.tex", NEW, { kind: "unchanged", rev }),
        ).rejects.toBeInstanceOf(RemoteChangedError);
        await expect(
          provider.deleteRemoteFile(ROOT, { id: `${ROOT}/main.tex`, relPath: "main.tex", rev }),
        ).rejects.toBeInstanceOf(RemoteChangedError);
        expect(memoryDav.text(`${ROOT}/main.tex`)).toBe("their edit");
      });

      it("deletes the revision it knows", async () => {
        const provider = createWebdavProvider(ACCOUNT);
        const rev = await revOnServer(provider);
        await provider.deleteRemoteFile(ROOT, {
          id: `${ROOT}/main.tex`,
          relPath: "main.tex",
          rev,
        });
        expect(memoryDav.list()).toEqual([]);
      });
    });
  }

  it("never sends a made-up revision as If-Match", async () => {
    memoryDav.etags = "none";
    memoryDav.put(`${ROOT}/main.tex`, "old");
    const provider = createWebdavProvider(ACCOUNT);
    const rev = await revOnServer(provider);
    expect(rev).toMatch(/^s:3:m:/);
    await provider.uploadFile(ROOT, "main.tex", NEW, { kind: "unchanged", rev });
    expect(vi.mocked(webdavPut).mock.calls[0][3]).toBeUndefined();
  });

  it("reports a missing file as null and a failing lookup as an error", async () => {
    const provider = createWebdavProvider(ACCOUNT);
    await expect(provider.statFile(ROOT, "nope.tex")).resolves.toBeNull();
    vi.mocked(webdavPropfind).mockRejectedValueOnce("server returned 500: 404 is not the status");
    await expect(provider.statFile(ROOT, "nope.tex")).rejects.toBeTruthy();
  });
});

describe("an answer that does not mention the file it was asked about", () => {
  // Seen behind proxies that rewrite the paths in a listing. "Removed" would
  // delete the local file, so it takes a 404 to say so.
  it("is an error, not a missing file", async () => {
    propfindFrom({});
    const provider = createWebdavProvider(ACCOUNT);
    await expect(provider.statFile("paper", "main.tex")).rejects.toThrow('"main.tex"');
    await expect(
      provider.delta("paper", undefined, [{ id: "paper/main.tex", relPath: "main.tex" }]),
    ).rejects.toThrow('"main.tex"');
  });

  it("still reads a folder at that path as the file being gone", async () => {
    propfindFrom({ "paper/main.tex": [dir("paper/main.tex")] });
    await expect(createWebdavProvider(ACCOUNT).statFile("paper", "main.tex")).resolves.toBeNull();
  });
});

describe("provider output at the engine normalization boundary", () => {
  it("a remote file inside .typeward is rejected by normalizeRemoteRelPath", async () => {
    propfindFrom({ "": [dir(".typeward"), file(".typeward/cursor", { etag: "e" })] });
    const { files } = await createWebdavProvider(ACCOUNT).enumerateFiles("");
    expect(files[0].relPath).toBe(".typeward/cursor");
    expect(() => normalizeRemoteRelPath(files[0].relPath)).toThrow(/internal state/);
  });
});
