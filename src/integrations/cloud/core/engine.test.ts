import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-fs", async () => (await import("~/test/memory-fs")).pluginFsMock);
vi.mock("~/integrations/cloud/webdav/ipc", async () => (await import("~/test/memory-dav")).davIpcMock);

import { setLanguage } from "~/i18n";
import { pendingToasts } from "~/lib/toast";
import { notifications } from "~/stores/notifications-store";
import { memoryDav } from "~/test/memory-dav";
import { memoryFs } from "~/test/memory-fs";
import {
  NEWER,
  OLDER,
  PROJECT_ROOT,
  closeProject,
  createEngine,
  local,
  remote,
  resetSync,
  settle,
  startEngine,
  status,
  teardownSync,
} from "~/test/sync-harness";

// Loss and conflict cases live in engine-data-safety.test.ts; this file covers
// the ordinary flow, retries and the state the engine keeps on disk.

beforeEach(resetSync);
afterEach(teardownSync);
afterEach(() => setLanguage("en"));

const STATE_DIR = `${PROJECT_ROOT}/.typeward/integrations/webdav%3Ame@dav.example.com`;
const stateFile = `${STATE_DIR}/sync-state.json`;
const cursorFile = `${STATE_DIR}/cursor`;

const cursor = () => memoryFs.text(cursorFile);
const syncState = () =>
  JSON.parse(memoryFs.text(stateFile) ?? "{}") as {
    files: Record<string, { rev?: string }>;
    pendingRetries?: Record<string, { reason: string }>;
  };

describe("pushing local saves", () => {
  it("uploads queued saves after the debounce, not before", async () => {
    const engine = await startEngine();
    local.put("sections/intro.tex", "hello");

    engine.queuePush(["sections/intro.tex"]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(remote.list()).toEqual([]);

    await settle(engine);
    expect(remote.text("sections/intro.tex")).toBe("hello");
  });

  it("never pushes internal .typeward state", async () => {
    const engine = await startEngine();
    local.put(".typeward/snapshots/intro.tex.snap", "x");

    engine.queuePush([".typeward/snapshots/intro.tex.snap"]);
    await settle(engine);

    expect(remote.list()).toEqual([]);
  });

  it("does not download its own upload again", async () => {
    const engine = await startEngine();
    local.put("intro.tex", "hello");
    engine.queuePush(["intro.tex"]);
    await settle(engine);

    await engine.pullNow();

    expect(remote.requests("GET")).toEqual([]);
    expect(status()).toMatchObject({ phase: "idle", conflicts: [] });
  });

  it("uploads the rest of a batch when one file fails, and retries only that one", async () => {
    const engine = await startEngine();
    for (const rel of ["a.tex", "b.tex", "c.tex"]) local.put(rel, rel);
    let failing = true;
    memoryDav.before = (request) => {
      if (failing && request.endsWith("/b.tex")) throw new Error("upload failed");
    };

    engine.queuePush(["a.tex", "b.tex", "c.tex"]);
    await settle(engine);
    expect(remote.list()).toEqual(["a.tex", "c.tex"]);
    expect(status()).toMatchObject({
      phase: "error",
      message: 'Couldn\'t upload "b.tex" (upload failed). Typeward tries again by itself.',
    });

    failing = false;
    await settle(engine, 20_000);
    expect(remote.requests("PUT")).toEqual(["a.tex", "b.tex", "c.tex", "b.tex"]);
    expect(status().phase).toBe("idle");
  });

  it("retries a failed remote deletion without blocking other files", async () => {
    remote.put("gone.tex", "x");
    const engine = await startEngine();
    local.delete("gone.tex");
    local.put("kept.tex", "y");
    let failing = true;
    memoryDav.before = (request) => {
      if (failing && request.startsWith("DELETE ")) throw new Error("delete failed");
    };

    await engine.queueLocalChanges({ removed: ["gone.tex"] });
    engine.queuePush(["kept.tex"]);
    await settle(engine);
    expect(remote.list()).toEqual(["gone.tex", "kept.tex"]);

    failing = false;
    await settle(engine, 20_000);
    expect(remote.list()).toEqual(["kept.tex"]);
  });

  it("uploads and deletes nothing after it was stopped", async () => {
    remote.put("a.tex", "x");
    const engine = await startEngine();
    await engine.stop();
    local.put("a.tex", "later");

    engine.queuePush(["a.tex"]);
    await engine.queueLocalChanges({ removed: ["a.tex"] });
    await settle(engine);

    expect(remote.text("a.tex")).toBe("x");
  });
});

describe("pulling remote changes", () => {
  it("applies additions, edits and deletions, and names the files it touched", async () => {
    remote.put("a.tex", "a");
    remote.put("b.tex", "b");
    let pulled: string[] = [];
    const engine = await startEngine({
      onPulled: (rootPath, relPath) => {
        expect(rootPath).toBe(PROJECT_ROOT);
        // Whoever hears about a file reads it, so it has to be in place.
        expect(local.text(relPath)).toBe(remote.text(relPath));
        pulled.push(relPath);
      },
    });
    expect(pulled.sort()).toEqual(["a.tex", "b.tex"]);
    pulled = [];

    remote.put("a.tex", "a2");
    remote.delete("b.tex");
    remote.put("figures/c.png", Uint8Array.from([137, 80, 255, 0]));
    await engine.pullNow();

    expect(local.text("a.tex")).toBe("a2");
    expect(local.list()).toEqual(["a.tex", "figures/c.png"]);
    expect(local.bytes("figures/c.png")).toEqual([137, 80, 255, 0]);
    expect(pulled.sort()).toEqual(["a.tex", "b.tex", "figures/c.png"]);

    // Nothing changed, so nobody needs to look at the disk.
    await engine.pullNow();
    expect(pulled).toHaveLength(3);
  });

  it("names the files that arrived before a pass failed", async () => {
    const pulled: string[] = [];
    const engine = await startEngine({ onPulled: (_root, relPath) => pulled.push(relPath) });
    remote.put("a.tex", "a");
    remote.put("b.tex", "b");
    memoryDav.before = (request) => {
      if (request.startsWith("GET ") && request.endsWith("/b.tex")) throw new Error("HTTP 500");
    };

    await expect(engine.pullNow()).rejects.toThrow("HTTP 500");

    expect(pulled).toEqual(["a.tex"]);
  });

  it("does not advance the cursor when applying a change fails", async () => {
    const engine = await startEngine();
    const before = cursor();
    remote.put("a.tex", "a");
    let failing = true;
    memoryDav.before = (request) => {
      if (failing && request.startsWith("GET ")) throw new Error("network down");
    };

    await expect(engine.pullNow()).rejects.toThrow("network down");
    expect(cursor()).toBe(before);

    failing = false;
    await engine.pullNow();
    expect(local.text("a.tex")).toBe("a");
    expect(cursor()).toContain("a.tex");
  });

  it("skips an unsafe remote entry and still takes the others", async () => {
    remote.put(".typeward/project.json", "evil");
    remote.put("../evil.tex", "evil");
    remote.put("a.tex", "a");

    await startEngine();

    expect(local.text("a.tex")).toBe("a");
    expect(memoryFs.text(`${PROJECT_ROOT}/.typeward/project.json`)).toBe("{}");
    expect(memoryFs.allPaths().filter((p) => p.includes("evil"))).toEqual([]);
    expect(status().phase).toBe("idle");
  });

  it("leaves no staging files behind", async () => {
    remote.put("a.tex", "a");
    const engine = await startEngine();
    memoryFs.put(`${STATE_DIR}/staging/left-over`, "half a file");
    await closeProject(engine);

    await startEngine();

    expect(memoryFs.allPaths().filter((p) => p.includes("/staging/"))).toEqual([]);
  });
});

describe("what the status says about a pass that failed", () => {
  const OFFLINE = "error sending request for url (https://dav.example.com/)";
  const failWhen = (test: (request: string) => boolean, answer: string) => {
    memoryDav.before = (request) => {
      if (test(request)) throw answer;
    };
  };

  it("keeps a failed download visible after an upload that worked", async () => {
    const engine = await startEngine();
    remote.put("fig/plot.png", "theirs");
    failWhen((r) => r.startsWith("GET "), "server returned 500: Internal Server Error");
    await engine.syncNow();
    const failure = {
      phase: "error",
      message:
        'Couldn\'t download "fig/plot.png" (server returned 500: Internal Server Error). Typeward tries again by itself.',
    };
    expect(status()).toMatchObject(failure);

    local.put("main.tex", "mine");
    engine.queuePush(["main.tex"]);
    await settle(engine);
    expect(remote.text("main.tex")).toBe("mine");
    expect(status()).toMatchObject(failure);

    memoryDav.before = null;
    await engine.syncNow();
    expect(local.text("fig/plot.png")).toBe("theirs");
    expect(status()).toMatchObject({ phase: "idle", message: undefined });
  });

  it("keeps a failed upload visible after a download that worked, and does not hurry it", async () => {
    const engine = await startEngine();
    failWhen((r) => r.startsWith("PUT "), "server returned 507: Insufficient Storage");
    local.put("main.tex", "mine");
    engine.queuePush(["main.tex"]);
    await settle(engine);
    remote.put("other.tex", "theirs");
    await engine.pullNow();
    await settle(engine);

    expect(local.text("other.tex")).toBe("theirs");
    expect(status()).toMatchObject({
      phase: "error",
      message: expect.stringContaining('Couldn\'t upload "main.tex"'),
    });
    expect(remote.requests("PUT")).toHaveLength(1);
  });

  it("sends what waited for the connection as soon as a pull gets through", async () => {
    const engine = await startEngine();
    failWhen(() => true, OFFLINE);
    local.put("main.tex", "mine");
    engine.queuePush(["main.tex"]);
    // Long enough for the pause between two attempts to grow to minutes.
    for (let i = 0; i < 6; i++) await settle(engine, 60_000);
    expect(status().phase).toBe("offline");

    memoryDav.before = null;
    await engine.pullNow();
    expect(status().phase).toBe("offline");
    await settle(engine);
    expect(remote.text("main.tex")).toBe("mine");
    expect(status().phase).toBe("idle");
  });

  it("says that the project folder on the server could not be read", async () => {
    failWhen((r) => r.startsWith("PROPFIND"), "server returned 403: Forbidden");
    await startEngine();
    expect(status().message).toBe(
      "Couldn't read the project folder on the server (server returned 403: Forbidden). Typeward tries again by itself.",
    );
  });

  it("is not misled by a file name that sounds like a lost connection", async () => {
    const engine = await startEngine();
    failWhen((r) => r.startsWith("PUT "), "server returned 500: Internal Server Error");
    local.put("timeout.tex", "mine");
    engine.queuePush(["timeout.tex"]);
    await settle(engine);
    expect(status().phase).toBe("error");
  });
});

describe("syncing on request", () => {
  it("fetches and sends without waiting for the timers", async () => {
    const engine = await startEngine();
    remote.put("theirs.tex", "theirs");
    local.put("mine.tex", "nobody announced this file");

    await engine.syncNow();

    expect(local.text("theirs.tex")).toBe("theirs");
    expect(remote.text("mine.tex")).toBe("nobody announced this file");
    expect(status().phase).toBe("idle");
  });

  it("retries an upload that would wait for minutes", async () => {
    const engine = await startEngine();
    memoryDav.before = (request) => {
      if (request.startsWith("PUT ")) throw "server returned 507: Insufficient Storage";
    };
    local.put("main.tex", "mine");
    engine.queuePush(["main.tex"]);
    for (let i = 0; i < 6; i++) await settle(engine, 60_000);

    memoryDav.before = null;
    await engine.syncNow();
    expect(remote.text("main.tex")).toBe("mine");
  });

  it("polls once per interval afterwards", async () => {
    const engine = await startEngine({ pollIntervalMs: 60_000 });
    await engine.syncNow();
    await engine.syncNow();
    memoryDav.log = [];
    for (let i = 0; i < 6; i++) await settle(engine, 5_000);
    expect(memoryDav.requests("PROPFIND1")).toHaveLength(1);
  });

  it("starts an engine whose records could not be read before", async () => {
    remote.put("main.tex", "text");
    const engine = await startEngine();
    await closeProject(engine);
    memoryFs.fail = (op, path) =>
      op === "readTextFile" && path === stateFile ? new Error("os error 32") : undefined;
    const second = await startEngine();
    expect(status()).toMatchObject({
      phase: "error",
      message: expect.stringContaining("Select Sync now to try again."),
    });

    memoryFs.fail = null;
    remote.put("a.tex", "theirs");
    await second.syncNow();
    expect(local.text("a.tex")).toBe("theirs");
    expect(status().phase).toBe("idle");
  });
});

describe("closing the project during a pass", () => {
  it("writes no further file into the folder", async () => {
    const engine = await startEngine();
    for (const rel of ["a.tex", "b.tex", "c.tex"]) remote.put(rel, rel);
    let stopped: Promise<void> | undefined;
    memoryDav.after = (request) => {
      if (request.startsWith("GET ")) stopped ??= engine.stop();
    };
    await engine.pullNow();
    await stopped;
    expect(local.list()).toEqual(["a.tex"]);

    // Nothing was skipped for good.
    memoryDav.after = null;
    await startEngine();
    expect(local.list()).toEqual(["a.tex", "b.tex", "c.tex"]);
  });
});

describe("remote entries that cannot be applied", () => {
  function refuseAux() {
    memoryFs.fail = (op, path) =>
      op === "rename" && path.endsWith("/aux.tex")
        ? new Error("cannot create aux.tex")
        : undefined;
  }

  it("moves past them after repeated failures, keeps them visible, and applies them later", async () => {
    remote.put("aux.tex", "poison");
    remote.put("fine.tex", "fine");
    refuseAux();
    // The first pull at start is failed attempt 1.
    const engine = await startEngine();
    await expect(engine.pullNow()).rejects.toThrow("cannot create aux.tex");
    await expect(engine.pullNow()).rejects.toThrow("cannot create aux.tex");
    expect(cursor()).toBeNull();

    await engine.pullNow();
    expect(local.list()).toEqual(["fine.tex"]);
    expect(cursor()).toContain("fine.tex");
    expect(syncState().pendingRetries?.["aux.tex"].reason).toBe("cannot create aux.tex");
    expect(status()).toMatchObject({
      phase: "error",
      message: expect.stringMatching(/1 file.*aux\.tex/),
    });

    // Still failing on the next poll: must not turn into "Synced".
    await engine.pullNow();
    expect(status().phase).toBe("error");

    memoryFs.fail = null;
    await engine.pullNow();
    expect(local.text("aux.tex")).toBe("poison");
    expect(syncState().pendingRetries).toEqual({});
    expect(status().phase).toBe("idle");
  });

  it("keeps the reason in English on disk, and shows it in the language of the interface", async () => {
    await setLanguage("cs");
    memoryDav.before = (request) => {
      if (request.startsWith("GET ")) throw "server returned 500: Internal Server Error";
    };
    remote.put("a.tex", "theirs");
    const engine = await startEngine();
    await expect(engine.pullNow()).rejects.toThrow();
    await expect(engine.pullNow()).rejects.toThrow();
    await engine.pullNow();

    expect(syncState().pendingRetries?.["a.tex"].reason).toBe(
      "server returned 500: Internal Server Error",
    );
    expect(status().message).toContain("Server odpověděl 500: Internal Server Error");
  });

  it("applies what the server holds by the time the retry works, not the old change", async () => {
    remote.put("aux.tex", "poison");
    refuseAux();
    const engine = await startEngine();
    for (let i = 0; i < 3; i++) await engine.pullNow().catch(() => {});
    expect(syncState().pendingRetries).toHaveProperty(["aux.tex"]);

    remote.delete("aux.tex");
    memoryFs.fail = null;
    await engine.pullNow();

    expect(local.list()).toEqual([]);
    expect(syncState().pendingRetries).toEqual({});
  });
});

describe("conflict list", () => {
  it("withdraws its toast and its notification once everything is resolved", async () => {
    remote.put("intro.tex", "base");
    const engine = await startEngine();
    local.put("intro.tex", "mine", OLDER);
    remote.put("intro.tex", "theirs", NEWER);
    await engine.pullNow();
    const toast = pendingToasts().at(-1)!;
    expect(toast.title).toBe('Sync conflict in "intro.tex"');
    expect(toast.until!()).toBe(false);
    const listed = () => notifications().filter((n) => n.title === toast.title);
    expect(listed()).toHaveLength(1);

    const [conflict] = status().conflicts;
    await engine.resolveConflict(conflict.sidecarRelPath, "original", conflict.originalHash!);

    expect(toast.until!()).toBe(true);
    expect(listed()).toEqual([]);
  });

  it("withdraws a toast that names a conflict which is resolved", async () => {
    for (const rel of ["a.tex", "b.tex", "c.tex"]) remote.put(rel, "base");
    const engine = await startEngine();
    for (const rel of ["a.tex", "b.tex", "c.tex"]) {
      local.put(rel, "mine", OLDER);
      remote.put(rel, "theirs", NEWER);
    }
    await engine.pullNow();
    const toast = pendingToasts().at(-1)!;
    expect(toast.title).toBe('Sync conflict in "a.tex"');
    expect(toast.description).toContain("2 more files have a conflict too.");
    expect(toast.until!()).toBe(false);

    const [first] = status().conflicts;
    await engine.resolveConflict(first.sidecarRelPath, "original", first.originalHash!);

    expect(status().conflicts).toHaveLength(2);
    expect(toast.until!()).toBe(true);
  });

  it("keeps unresolved conflicts across clean pulls", async () => {
    remote.put("intro.tex", "base");
    const engine = await startEngine();
    local.put("intro.tex", "mine", OLDER);
    remote.put("intro.tex", "theirs", NEWER);

    const first = await engine.pullNow();
    expect(first.conflicts.map((c) => c.relPath)).toEqual(["intro.tex"]);

    const second = await engine.pullNow();
    expect(second.conflicts).toEqual([]);
    expect(status().conflicts).toEqual(first.conflicts);
    expect(status().phase).toBe("conflict");
  });

  it("does not make a second copy when a page is replayed, and still uploads the winner", async () => {
    remote.put("intro.tex", "base");
    const engine = await startEngine();
    local.put("intro.tex", "mine", NEWER);
    remote.put("intro.tex", "theirs", OLDER);
    remote.put("other.tex", "x");
    let failing = true;
    memoryDav.before = (request) => {
      if (failing && request.startsWith("GET ") && request.endsWith("/other.tex")) {
        throw new Error("HTTP 500");
      }
    };
    // The page fails after the conflict was handled, so it is replayed whole.
    await expect(engine.pullNow()).rejects.toThrow("HTTP 500");
    failing = false;
    await engine.pullNow();
    expect(local.copies()).toHaveLength(1);

    await settle(engine);
    expect(remote.text("intro.tex")).toBe("mine");
    expect(status().conflicts).toHaveLength(1);
  });
});

describe("loading the sync baseline", () => {
  async function restartWith(prepare: () => void) {
    remote.put("a.tex", "a");
    const first = await startEngine();
    await closeProject(first);
    prepare();
    return startEngine();
  }

  async function expectNotRunning(engine: Awaited<ReturnType<typeof startEngine>>) {
    expect(status().phase).toBe("error");
    local.put("a.tex", "edited");
    engine.queuePush(["a.tex"]);
    await settle(engine);
    expect(remote.text("a.tex")).toBe("a");
  }

  it.each(["sync-state.json", "cursor"])("does not start when %s cannot be read", async (name) => {
    const engine = await restartWith(() => {
      memoryFs.fail = (op, path) =>
        op === "readTextFile" && path.endsWith(name) ? new Error("EIO: transient") : undefined;
    });
    await expectNotRunning(engine);
  });

  it("does not start on a corrupt sync state", async () => {
    const engine = await restartWith(() => memoryFs.put(stateFile, "{ not json"));
    await expectNotRunning(engine);
  });

  it("reads a sync state written before conflicts were stored in it", async () => {
    const engine = await restartWith(() => {
      const { files } = syncState();
      memoryFs.put(
        stateFile,
        JSON.stringify({
          version: 1,
          files,
          pendingRetries: {
            "b.tex": { relPath: "b.tex", reason: "x", file: { id: "b", relPath: "b.tex" } },
          },
        }),
      );
    });

    expect(status()).toMatchObject({ phase: "idle", conflicts: [] });
    local.put("a.tex", "edited");
    engine.queuePush(["a.tex"]);
    await settle(engine);
    expect(remote.text("a.tex")).toBe("edited");
  });
});

describe("provider state directory", () => {
  // The provider id carries a colon, which is illegal in a Win32 path
  // component: spelling it into a directory name failed every cloud project
  // open there with os error 123 at the first cursor write.
  it("writes state to a path Win32 accepts", async () => {
    remote.put("a.tex", "a");
    await createEngine().seedFromRemote();

    const written = memoryFs.allPaths().filter((p) => p.includes("/integrations/"));
    expect(written.sort()).toEqual([cursorFile, stateFile].sort());
    for (const path of written) expect(path).not.toContain(":");
  });

  // macOS and Linux accept the raw id, so installs that already synced there
  // hold their cursor and manifest under it. Reading past them would look like
  // a first run and force a destructive whole-project re-sync.
  it("adopts a state directory left under the unescaped id, once", async () => {
    remote.put("a.tex", "a");
    const first = await startEngine();
    await closeProject(first);
    const legacyDir = `${PROJECT_ROOT}/.typeward/integrations/webdav:me@dav.example.com`;
    await memoryFs.rename(STATE_DIR, legacyDir);

    await startEngine();

    expect(memoryFs.has(cursorFile)).toBe(true);
    expect(memoryFs.allPaths().some((p) => p.startsWith(legacyDir))).toBe(false);
    expect(remote.requests("GET")).toEqual(["a.tex"]);
  });

  it("leaves an old directory alone once the escaped one exists", async () => {
    const legacy = `${PROJECT_ROOT}/.typeward/integrations/webdav:me@dav.example.com/cursor`;
    memoryFs.put(legacy, "old");
    memoryFs.put(cursorFile, "");

    await startEngine();

    expect(memoryFs.text(legacy)).toBe("old");
  });
});
