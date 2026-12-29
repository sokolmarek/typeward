import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-fs", async () => (await import("~/test/memory-fs")).pluginFsMock);
vi.mock("~/integrations/cloud/webdav/ipc", async () => (await import("~/test/memory-dav")).davIpcMock);

import { memoryDav } from "~/test/memory-dav";
import { memoryFs, pluginFsMock } from "~/test/memory-fs";
import {
  NEWER,
  OLDER,
  PROJECT_ROOT,
  REMOTE_ROOT,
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

/** Bytes that are not valid UTF-8, so any text round trip destroys them. */
const PNG = Uint8Array.from([137, 80, 78, 71, 255, 216, 0, 254]);
const PNG_2 = Uint8Array.from([137, 80, 78, 71, 1, 2, 3, 254]);

beforeEach(resetSync);
afterEach(teardownSync);

/** The project and the server agree on `files`, and an engine is running. */
async function synced(files: Record<string, string | Uint8Array>) {
  for (const [rel, content] of Object.entries(files)) remote.put(rel, content);
  const engine = await startEngine();
  for (const rel of Object.keys(files)) expect(local.list()).toContain(rel);
  return engine;
}

describe("files added, renamed and deleted on this device", () => {
  it("uploads a renamed file under its new name at the next open, before deleting the old one", async () => {
    const engine = await synced({ "fig/a.png": PNG });
    await closeProject(engine);
    local.delete("fig/a.png");
    local.put("fig/b.png", PNG);

    await startEngine();

    expect(remote.list()).toEqual(["fig/b.png"]);
    expect(remote.bytes("fig/b.png")).toEqual([...PNG]);
    const order = memoryDav.log.filter((r) => /^(PUT|DELETE) /.test(r));
    expect(order).toEqual([
      `PUT ${REMOTE_ROOT}/fig/b.png`,
      `DELETE ${REMOTE_ROOT}/fig/a.png`,
    ]);
  });

  it("uploads files it has never synced, and leaves build output and private state alone", async () => {
    const engine = await synced({ "main.tex": "hello" });
    await closeProject(engine);
    local.put("figures/plot.png", PNG);
    local.put(".latexmkrc", "$pdf_mode = 1;");
    local.put("main.aux", "x");
    local.put("main.synctex.gz", "x");
    local.put("main.pdf", "%PDF compiled");
    local.put("figures/diagram.pdf", "%PDF a figure");
    local.put(".git/config", "[core]");
    local.put("node_modules/x/index.js", "x");
    local.put("main.conflict-2026-05-22T18-30-00-000Z.tex", "other version");

    await startEngine();

    expect(remote.list()).toEqual([
      ".latexmkrc",
      "figures/diagram.pdf",
      "figures/plot.png",
      "main.tex",
    ]);
    expect(remote.bytes("figures/plot.png")).toEqual([...PNG]);
  });

  it("never uploads through a symbolic link", async () => {
    const engine = await synced({ "main.tex": "hello" });
    await closeProject(engine);
    local.put("keys/id_rsa", "secret");
    local.put("linked.txt", "secret");
    memoryFs.symlinks.add(`${PROJECT_ROOT}/keys`);
    memoryFs.symlinks.add(`${PROJECT_ROOT}/linked.txt`);

    await startEngine();

    expect(remote.list()).toEqual(["main.tex"]);
  });

  it("does not delete anything on the server when the project folder cannot be listed completely", async () => {
    const engine = await synced({ "main.tex": "hello", "chapters/one.tex": "one" });
    await closeProject(engine);
    memoryFs.fail = (op, path) =>
      path.startsWith(`${PROJECT_ROOT}/chapters`) && op === "readDir"
        ? new Error("os error 5: access denied")
        : undefined;
    local.delete("chapters/one.tex");

    await startEngine();

    expect(remote.list()).toEqual(["chapters/one.tex", "main.tex"]);
  });
});

describe("file changes made while the project is open", () => {
  it("uploads the new name of a renamed file before it deletes the old one", async () => {
    const engine = await synced({ "fig/a.png": PNG });
    memoryFs.put(`${PROJECT_ROOT}/fig/b.png`, PNG);
    local.delete("fig/a.png");
    let offline = true;
    memoryDav.before = (request) => {
      if (offline && request.startsWith("PUT ")) throw new Error("HTTP 507 full");
    };

    await engine.queueLocalChanges({ removed: ["fig/a.png"], changed: ["fig/b.png"] });
    await settle(engine);
    // The upload failed, so the server must still hold the old name.
    expect(remote.list()).toEqual(["fig/a.png"]);

    offline = false;
    await settle(engine, 20_000);
    expect(remote.list()).toEqual(["fig/b.png"]);
    expect(remote.bytes("fig/b.png")).toEqual([...PNG]);
  });

  it("keeps waiting for the final name when a file is renamed twice", async () => {
    const engine = await synced({ "a.tex": "text" });
    local.delete("a.tex");
    local.put("b.tex", "text");
    await engine.queueLocalChanges({ removed: ["a.tex"], changed: ["b.tex"] });
    local.delete("b.tex");
    local.put("c.tex", "text");
    let offline = true;
    memoryDav.before = (request) => {
      if (offline && request.startsWith("PUT ")) throw new Error("HTTP 507 full");
    };
    await engine.queueLocalChanges({ removed: ["b.tex"], changed: ["c.tex"] });
    await settle(engine);
    expect(remote.list()).toEqual(["a.tex"]);

    offline = false;
    await settle(engine, 20_000);
    expect(remote.list()).toEqual(["c.tex"]);
  });

  it("does not delete the old name when the new file disappeared before its upload", async () => {
    const engine = await synced({ "a.tex": "text" });
    local.delete("a.tex");
    local.put("b.tex", "text");
    await engine.queueLocalChanges({ removed: ["a.tex"], changed: ["b.tex"] });
    // Another program moved it on; only the next start can know where to.
    local.delete("b.tex");

    await settle(engine);

    expect(remote.text("a.tex")).toBe("text");
  });

  it("deletes a file on the server that was renamed and then deleted here", async () => {
    const engine = await synced({ "a.tex": "text" });
    local.delete("a.tex");
    local.put("b.tex", "text");
    await engine.queueLocalChanges({ removed: ["a.tex"], changed: ["b.tex"] });
    local.delete("b.tex");
    await engine.queueLocalChanges({ removed: ["b.tex"] });

    await settle(engine);

    expect(remote.list()).toEqual([]);
  });

  it("moves every file of a renamed folder, including names a scan would skip", async () => {
    const engine = await synced({
      "old/one.tex": "one",
      "old/deep/two.png": PNG,
      "old/kept.log": "synced before",
    });
    for (const [rel, content] of [
      ["one.tex", "one"],
      ["deep/two.png", PNG],
      ["kept.log", "synced before"],
      ["new.log", "build output"],
    ] as const) {
      local.delete(`old/${rel}`);
      local.put(`new/${rel}`, content);
    }

    await engine.queueLocalChanges({ removed: ["old"], changed: ["new"] });
    await settle(engine);

    expect(remote.list()).toEqual(["new/deep/two.png", "new/kept.log", "new/one.tex"]);
  });

  it("survives a rename that only changes letter case on a disk that ignores it", async () => {
    memoryFs.ignoreCase = true;
    const engine = await synced({ "intro.tex": "text" });
    local.delete("intro.tex");
    local.put("Intro.tex", "text");

    await engine.queueLocalChanges({ removed: ["intro.tex"], changed: ["Intro.tex"] });
    await settle(engine);
    await engine.pullNow();

    expect(local.text("Intro.tex")).toBe("text");
    expect(remote.list()).toEqual(["Intro.tex"]);
  });

  it("takes changes that arrive while the engine is still loading its state", async () => {
    const first = await synced({ "a.tex": "text" });
    await closeProject(first);
    local.delete("a.tex");
    local.put("b.tex", "text");
    const engine = createEngine();
    const starting = engine.start();
    engine.queuePush(["b.tex"]);
    const queued = engine.queueLocalChanges({ removed: ["a.tex"], changed: ["b.tex"] });

    await Promise.all([starting, queued]);
    await settle(engine);

    expect(remote.list()).toEqual(["b.tex"]);
  });
});

describe("names that differ only in letter case, on a disk that ignores it", () => {
  beforeEach(() => {
    memoryFs.ignoreCase = true;
  });

  it("takes the newer text of a file that another device renamed and edited", async () => {
    const engine = await synced({ "intro.tex": "v1" });
    remote.delete("intro.tex");
    remote.put("Intro.tex", "v2", NEWER);

    await engine.pullNow();
    await settle(engine);

    expect(local.list()).toEqual(["Intro.tex"]);
    expect(local.text("Intro.tex")).toBe("v2");
    expect(remote.list()).toEqual(["Intro.tex"]);
    expect(remote.text("Intro.tex")).toBe("v2");
    expect(status().conflicts).toEqual([]);
  });

  it("keeps an edit made here to a file that another device renamed and edited", async () => {
    const engine = await synced({ "intro.tex": "v1" });
    local.put("intro.tex", "my edit", OLDER);
    remote.delete("intro.tex");
    remote.put("Intro.tex", "v2", NEWER);

    await engine.pullNow();
    await settle(engine);

    expect(local.text("Intro.tex")).toBe("v2");
    expect(local.copies().map((copy) => local.text(copy))).toEqual(["my edit"]);
    expect(remote.text("Intro.tex")).toBe("v2");
  });

  it.each([true, false])(
    "keeps both texts when the name was changed here and created elsewhere (disk ignores case: %s)",
    async (ignoreCase) => {
      memoryFs.ignoreCase = ignoreCase;
      const engine = await synced({ "intro.tex": "v1" });
      local.delete("intro.tex");
      local.put("Intro.tex", "v1");
      remote.put("Intro.tex", "from the other device");

      await engine.queueLocalChanges({ removed: ["intro.tex"], changed: ["Intro.tex"] });
      await settle(engine);
      await engine.pullNow();

      expect(remote.list()).toEqual(["Intro.tex"]);
      expect(local.text("Intro.tex")).toBe("v1");
      expect(local.copies().map((copy) => local.text(copy))).toEqual(["from the other device"]);
    },
  );

  /** Both files exist on the server, but only one of them fits on this disk. */
  async function expectBothKeptOnServer(engine: Awaited<ReturnType<typeof startEngine>>) {
    for (let i = 0; i < 5; i++) {
      await engine.pullNow().catch(() => {});
      await settle(engine);
    }
    expect(remote.text("Fig.png")).toBe("large");
    expect(remote.text("fig.png")).toBe("small");
    expect(status()).toMatchObject({
      phase: "error",
      message: expect.stringMatching(/fig\.png.*letter case/i),
    });
    remote.delete("fig.png");
    await engine.pullNow();
    expect(local.list()).toEqual(["Fig.png"]);
    expect(local.text("Fig.png")).toBe("large");
    expect(status().phase).toBe("idle");
  }

  it("never replaces one of two such files on the server with the other", async () => {
    remote.put("Fig.png", "large");
    remote.put("fig.png", "small");
    await expectBothKeptOnServer(await startEngine());
  });

  it("does not mix up two such files when a project is created from the server", async () => {
    remote.put("Fig.png", "large");
    remote.put("fig.png", "small");
    await createEngine().seedFromRemote();
    await expectBothKeptOnServer(await startEngine());
  });
});

describe("two devices creating the same file", () => {
  it("keeps the other device's text when both create a file inside one poll window", async () => {
    const engine = await synced({ "main.tex": "hello" });
    remote.put("notes.tex", "from the other device");
    local.put("notes.tex", "from this device", NEWER);

    engine.queuePush(["notes.tex"]);
    await settle(engine);

    expect(local.text("notes.tex")).toBe("from this device");
    expect(remote.text("notes.tex")).toBe("from this device");
    expect(local.copies()).toHaveLength(1);
    expect(local.text(local.copies()[0])).toBe("from the other device");
    expect(status().conflicts).toHaveLength(1);
  });

  it("does not report a conflict when the server already holds the same bytes", async () => {
    // A PUT whose answer got lost: the file is there, but we never heard back.
    const engine = await synced({ "main.tex": "hello" });
    let dropAnswer = true;
    memoryDav.after = (request) => {
      if (dropAnswer && request.startsWith("PUT ")) {
        dropAnswer = false;
        throw new Error("network error: connection reset");
      }
    };
    local.put("notes.tex", "mine");

    engine.queuePush(["notes.tex"]);
    await settle(engine);
    await settle(engine, 20_000);

    expect(remote.text("notes.tex")).toBe("mine");
    expect(local.copies()).toEqual([]);
    expect(status().conflicts).toEqual([]);
    // Known from here on: the next edit is an ordinary conditional upload.
    local.put("notes.tex", "mine, edited");
    engine.queuePush(["notes.tex"]);
    await settle(engine);
    expect(remote.text("notes.tex")).toBe("mine, edited");
  });

  it("keeps an untracked local file when a different remote one arrives with the same timestamp", async () => {
    const when = Date.UTC(2026, 0, 1);
    local.put("notes.tex", "typed here", when);
    remote.put("notes.tex", "typed there", when);

    await startEngine();

    const everything = local.list().map((rel) => local.text(rel));
    expect(everything).toContain("typed here");
    expect(everything).toContain("typed there");
    expect(status().conflicts).toHaveLength(1);
  });
});

describe("a local file without a sync record", () => {
  it("stays in place when a different, newer one exists on the server", async () => {
    local.put("notes.tex", "typed here", OLDER);
    remote.put("notes.tex", "typed there", NEWER);

    await startEngine();

    expect(local.text("notes.tex")).toBe("typed here");
    expect(local.text(local.copies()[0])).toBe("typed there");
    expect(status().conflicts).toMatchObject([
      { relPath: "notes.tex", sidecarHolds: "remote", originalMissing: false },
    ]);
  });

  it("is not a conflict when the server has the same bytes", async () => {
    local.put("fig.png", PNG, OLDER);
    remote.put("fig.png", PNG, NEWER);

    await startEngine();

    expect(local.list()).toEqual(["fig.png"]);
    expect(status().conflicts).toEqual([]);
  });
});

describe("servers without usable ETags", () => {
  it("keeps uploading edits to a server that sends no ETags", async () => {
    memoryDav.etags = "none";
    const engine = await synced({ "main.tex": "v1" });

    for (const content of ["v2 longer", "v3 longer still", "v4"]) {
      local.put("main.tex", content);
      engine.queuePush(["main.tex"]);
      await settle(engine);
      expect(remote.text("main.tex")).toBe(content);
    }
    expect(local.copies()).toEqual([]);
  });

  it("notices another device's edit on a server that sends no ETags", async () => {
    memoryDav.etags = "none";
    const engine = await synced({ "main.tex": "v1" });
    remote.put("main.tex", "their edit", Date.UTC(2026, 3, 1));
    local.put("main.tex", "my edit", NEWER);

    engine.queuePush(["main.tex"]);
    await settle(engine);

    expect(remote.text("main.tex")).toBe("my edit");
    expect(local.text(local.copies()[0])).toBe("their edit");
  });

  it("keeps uploading to a server whose ETags are weak", async () => {
    memoryDav.etags = "weak";
    const engine = await synced({ "main.tex": "v1" });

    local.put("main.tex", "v2");
    engine.queuePush(["main.tex"]);
    await settle(engine);

    expect(remote.text("main.tex")).toBe("v2");
    expect(local.copies()).toEqual([]);
  });
});

describe("files that change while they are transferred", () => {
  it("uploads the newer text at the next open when it was saved during an upload", async () => {
    const engine = await synced({ "main.tex": "v0" });
    local.put("main.tex", "v1");
    memoryDav.after = (request) => {
      if (request.startsWith("PUT ") && local.text("main.tex") === "v1") {
        local.put("main.tex", "v2");
        // The project closes before the follow-up save is pushed.
        void engine.stop();
      }
    };
    engine.queuePush(["main.tex"]);
    await settle(engine);
    expect(remote.text("main.tex")).toBe("v1");
    await closeProject(engine);

    await startEngine();

    expect(remote.text("main.tex")).toBe("v2");
  });

  it("keeps a file that is created here just as one of that name arrives", async () => {
    const engine = await synced({ "main.tex": "base" });
    remote.put("notes.tex", "theirs", NEWER);
    memoryFs.fail = (op, path) => {
      if (op === "mkdir" && !path.includes(".typeward")) {
        memoryFs.fail = null;
        local.put("notes.tex", "mine");
      }
      return undefined;
    };

    await engine.pullNow();
    await settle(engine);

    expect(local.text("notes.tex")).toBe("mine");
    expect(local.list().map((rel) => local.text(rel)!).sort()).toEqual(["base", "mine", "theirs"]);
    expect(status().conflicts).toHaveLength(1);
  });

  it("uploads the newer text right after an upload it was saved during", async () => {
    const engine = await synced({ "main.tex": "v0" });
    local.put("main.tex", "v1");
    memoryDav.after = (request) => {
      // Written by another program, so no save is reported for it.
      if (request.startsWith("PUT ") && local.text("main.tex") === "v1") local.put("main.tex", "v2");
    };

    engine.queuePush(["main.tex"]);
    await settle(engine);

    expect(remote.text("main.tex")).toBe("v2");
  });

  it("keeps an edit saved while the server's version was downloading", async () => {
    const engine = await synced({ "main.tex": "base" });
    remote.put("main.tex", "their edit", NEWER);
    memoryDav.after = (request) => {
      if (request.startsWith("GET ")) local.put("main.tex", "saved mid-download", OLDER);
    };

    await engine.pullNow();

    expect(local.text("main.tex")).toBe("their edit");
    expect(local.copies()).toHaveLength(1);
    expect(local.text(local.copies()[0])).toBe("saved mid-download");
    expect(status().conflicts).toHaveLength(1);
  });

  it("keeps an edit saved while the losing version was being copied aside", async () => {
    const engine = await synced({ "main.tex": "base" });
    local.put("main.tex", "first edit", OLDER);
    remote.put("main.tex", "their edit", NEWER);
    memoryFs.fail = (op, path) => {
      // Saved between writing the copy and putting the server's version in place.
      if (op === "rename" && path.includes("staging") && local.text("main.tex") === "first edit") {
        local.put("main.tex", "second edit", OLDER);
      }
      return undefined;
    };

    await engine.pullNow();

    const kept = [...local.copies(), "main.tex"].map((rel) => local.text(rel));
    expect(kept).toContain("second edit");
    expect(kept).toContain("their edit");
  });

  it("leaves the local file whole when a download fails", async () => {
    const engine = await synced({ "main.tex": "base" });
    remote.put("main.tex", "their edit", NEWER);
    memoryDav.before = (request) => {
      if (request.startsWith("GET ")) throw new Error("network error: timed out");
    };

    await expect(engine.pullNow()).rejects.toThrow("timed out");

    expect(local.text("main.tex")).toBe("base");
  });
});

describe("a write that reached the server although its answer was lost", () => {
  /** The next request of this kind is carried out, but reported as failed. */
  function loseAnswerTo(method: "PUT" | "DELETE") {
    memoryDav.after = (request) => {
      if (!request.startsWith(`${method} `)) return;
      memoryDav.after = null;
      throw new Error("network error: connection reset");
    };
  }

  /** `edit` reaches the server unnoticed, then the file holds `next` here. */
  async function lostUpload(engine: Awaited<ReturnType<typeof startEngine>>, next: string) {
    loseAnswerTo("PUT");
    local.put("main.tex", "edit");
    engine.queuePush(["main.tex"]);
    await settle(engine);
    expect(remote.text("main.tex")).toBe("edit");
    local.put("main.tex", next);
    engine.queuePush(["main.tex"]);
  }

  it("is no conflict with the text typed since", async () => {
    const engine = await synced({ "main.tex": "base" });
    await lostUpload(engine, "edit, continued");
    await engine.pullNow();
    await settle(engine, 20_000);

    expect(remote.text("main.tex")).toBe("edit, continued");
    expect(local.list()).toEqual(["main.tex"]);
    expect(status().conflicts).toEqual([]);
  });

  it("does not bring back an edit that was undone since", async () => {
    const engine = await synced({ "main.tex": "base" });
    await lostUpload(engine, "base");
    await engine.pullNow();
    await settle(engine, 20_000);

    expect(local.text("main.tex")).toBe("base");
    expect(remote.text("main.tex")).toBe("base");
    expect(status().conflicts).toEqual([]);
  });

  it.each(["edit, continued", "base"])("is still known after a restart (%s)", async (next) => {
    const engine = await synced({ "main.tex": "base" });
    await lostUpload(engine, next);
    await closeProject(engine);

    await startEngine();

    expect(local.text("main.tex")).toBe(next);
    expect(remote.text("main.tex")).toBe(next);
    expect(status().conflicts).toEqual([]);
  });

  it("does not bring back the old name of a file that was renamed since", async () => {
    const engine = await synced({ "main.tex": "base" });
    await lostUpload(engine, "edit");
    local.delete("main.tex");
    local.put("thesis.tex", "edit");
    await engine.queueLocalChanges({ removed: ["main.tex"], changed: ["thesis.tex"] });
    await settle(engine, 20_000);

    expect(local.list()).toEqual(["thesis.tex"]);
    expect(remote.list()).toEqual(["thesis.tex"]);
  });

  it("keeps the other device's text and the undone state when both follow", async () => {
    const engine = await synced({ "main.tex": "base" });
    await lostUpload(engine, "base");
    remote.put("main.tex", "their edit", NEWER);
    await engine.pullNow();
    await settle(engine, 20_000);

    const kept = local.list().map((rel) => local.text(rel)!);
    expect(kept.sort()).toEqual(["base", "their edit"]);
    expect(status().conflicts).toHaveLength(1);
  });

  it("does not delete a file that was restored after its deletion", async () => {
    const engine = await synced({ "main.tex": "base", "notes.tex": "notes" });
    loseAnswerTo("DELETE");
    local.delete("notes.tex");
    await engine.queueLocalChanges({ removed: ["notes.tex"] });
    await settle(engine);
    expect(remote.list()).toEqual(["main.tex"]);

    // Back out of the system trash.
    local.put("notes.tex", "notes");
    await engine.pullNow();
    await settle(engine, 20_000);

    expect(local.text("notes.tex")).toBe("notes");
    expect(remote.text("notes.tex")).toBe("notes");
  });
});

describe("conflicts", () => {
  it("reports a conflict when the server's version replaces a local edit", async () => {
    const engine = await synced({ "main.tex": "base" });
    local.put("main.tex", "my edit", OLDER);
    remote.put("main.tex", "their edit", NEWER);

    await engine.pullNow();

    expect(local.text("main.tex")).toBe("their edit");
    expect(local.text(local.copies()[0])).toBe("my edit");
    expect(status().conflicts).toHaveLength(1);
    expect(status().phase).toBe("conflict");
  });

  it("does not add another conflict copy every time a failing download is retried", async () => {
    const engine = await synced({ "main.tex": "base" });
    local.put("main.tex", "my edit", OLDER);
    remote.put("main.tex", "their edit", NEWER);
    let offline = true;
    memoryDav.before = (request) => {
      if (offline && request.startsWith("GET ")) throw new Error("HTTP 500");
    };

    for (let i = 0; i < 6; i++) await engine.pullNow().catch(() => {});
    expect(local.copies()).toEqual([]);
    expect(local.text("main.tex")).toBe("my edit");

    offline = false;
    await engine.pullNow();
    expect(local.text("main.tex")).toBe("their edit");
    expect(local.copies()).toHaveLength(1);
    expect(local.text(local.copies()[0])).toBe("my edit");
  });

  it("leaves no conflict copy behind when the file cannot be replaced", async () => {
    const engine = await synced({ "main.tex": "base" });
    local.put("main.tex", "my edit", OLDER);
    remote.put("main.tex", "their edit", NEWER);
    memoryFs.fail = (op, path) =>
      op === "rename" && path === `${PROJECT_ROOT}/main.tex`
        ? new Error("os error 32: used by another process")
        : undefined;

    await expect(engine.pullNow()).rejects.toThrow("used by another process");

    expect(local.list()).toEqual(["main.tex"]);
    expect(local.text("main.tex")).toBe("my edit");
    expect(status().conflicts).toEqual([]);
  });

  it("keeps the copy and the file when the chosen version was not written completely", async () => {
    const engine = await synced({ "fig.png": PNG });
    local.put("fig.png", PNG_2, OLDER);
    remote.put("fig.png", Uint8Array.from([255, 254, 0]), NEWER);
    await engine.pullNow();
    const [conflict] = status().conflicts;
    // A full disk, or a network drive that dropped the end of the write.
    pluginFsMock.writeFile.mockImplementationOnce((path, data) =>
      memoryFs.writeFile(path, data.slice(0, 3)),
    );

    await expect(
      engine.resolveConflict(conflict.sidecarRelPath, "copy", conflict.originalHash!),
    ).rejects.toThrow("incomplete");

    expect(local.bytes("fig.png")).toEqual([255, 254, 0]);
    expect(local.bytes(conflict.sidecarRelPath)).toEqual([...PNG_2]);
    expect(status().conflicts).toEqual([conflict]);
  });

  it("does not upload a conflict copy that is edited and saved here", async () => {
    const engine = await synced({ "main.tex": "base" });
    local.put("main.tex", "my edit", OLDER);
    remote.put("main.tex", "their edit", NEWER);
    await engine.pullNow();
    const [copy] = local.copies();

    local.put(copy, "my edit, continued");
    engine.queuePush([copy]);
    await settle(engine);

    expect(remote.list()).toEqual(["main.tex"]);
  });

  it("uploads the winning local version at the next open when its push was lost", async () => {
    const engine = await synced({ "main.tex": "base" });
    local.put("main.tex", "my edit", NEWER);
    remote.put("main.tex", "their edit", OLDER);
    await engine.pullNow();
    expect(remote.text("main.tex")).toBe("their edit");
    // Closed before the push debounce ran out.
    await closeProject(engine);

    await startEngine();

    expect(remote.text("main.tex")).toBe("my edit");
    expect(local.text(local.copies()[0])).toBe("their edit");
  });

  it("does not treat a file the server only re-stamped as a conflict", async () => {
    const engine = await synced({ "main.tex": "base" });
    remote.put("main.tex", "base", NEWER);
    local.put("main.tex", "my edit", OLDER);

    await engine.pullNow();
    engine.queuePush(["main.tex"]);
    await settle(engine);

    expect(local.text("main.tex")).toBe("my edit");
    expect(remote.text("main.tex")).toBe("my edit");
    expect(local.copies()).toEqual([]);
  });

  it("stops calling the file yours once a later conflict put the server's version there", async () => {
    const engine = await synced({ "main.tex": "base" });
    local.put("main.tex", "mine 1", NEWER);
    remote.put("main.tex", "theirs 1", OLDER);
    await engine.pullNow();
    await settle(engine);
    expect(status().conflicts).toMatchObject([{ sidecarHolds: "remote" }]);

    local.put("main.tex", "mine 2", OLDER);
    remote.put("main.tex", "theirs 2", NEWER);
    await engine.pullNow();

    expect(local.text("main.tex")).toBe("theirs 2");
    const holds = status().conflicts.map((c) => [local.text(c.sidecarRelPath), c.sidecarHolds]);
    expect(holds).toEqual([
      ["theirs 1", "unknown"],
      ["mine 2", "local"],
    ]);
  });

  it("shows unresolved conflicts again after the project is reopened", async () => {
    const engine = await synced({ "fig.png": PNG });
    local.put("fig.png", PNG_2, OLDER);
    remote.put("fig.png", Uint8Array.from([255, 254, 0]), NEWER);
    await engine.pullNow();
    const before = status().conflicts;
    expect(before).toHaveLength(1);
    await closeProject(engine);
    expect(status().conflicts).toEqual([]);

    await startEngine();

    expect(status().conflicts).toEqual(before);
  });

  it("ignores a stored conflict record that points outside the project", async () => {
    const engine = await synced({ "main.tex": "x" });
    await closeProject(engine);
    const state = memoryFs.allPaths().find((p) => p.endsWith("sync-state.json"))!;
    const copy = "main.conflict-2026-05-22T18-30-00-000Z.tex";
    local.put(copy, "copy");
    const parsed = JSON.parse(memoryFs.text(state)!);
    const record = { relPath: "main.tex", sidecarHolds: "local", originalMissing: false };
    parsed.conflicts = {
      [copy]: { ...record, sidecarRelPath: "../../elsewhere.tex" },
      "a.conflict-2026-05-22T18-30-00-000Z.tex": null,
    };
    memoryFs.put(state, JSON.stringify(parsed));

    await startEngine();

    expect(status().conflicts).toMatchObject([
      { relPath: "main.tex", sidecarRelPath: copy, sidecarHolds: "unknown" },
    ]);
  });

  it("lists conflict copies that were left on disk without a record", async () => {
    const engine = await synced({ "main.tex": "current" });
    await closeProject(engine);
    local.put("main.conflict-2026-05-22T18-30-00-000Z.tex", "older version");

    await startEngine();

    expect(status().conflicts).toHaveLength(1);
  });
});

describe("remote deletions", () => {
  it("notices when a file uploaded since the last pull was deleted by another device", async () => {
    const engine = await synced({ "main.tex": "hello" });
    local.put("notes.tex", "notes");
    engine.queuePush(["notes.tex"]);
    await settle(engine);
    expect(remote.list()).toEqual(["main.tex", "notes.tex"]);
    remote.delete("notes.tex");

    await engine.pullNow();

    expect(local.list()).toEqual(["main.tex"]);
  });

  it("keeps a file that the server has but leaves out of its listings", async () => {
    memoryDav.unlisted.add(`${REMOTE_ROOT}/.latexmkrc`);
    const engine = await synced({ "main.tex": "hello" });
    local.put(".latexmkrc", "$pdf_mode = 1;");
    engine.queuePush([".latexmkrc"]);
    await settle(engine);

    await engine.pullNow();

    expect(local.text(".latexmkrc")).toBe("$pdf_mode = 1;");
    expect(status().phase).toBe("idle");
  });

  it("keeps a file that the server listed before and still has", async () => {
    const engine = await synced({ "main.tex": "hello", "notes.tex": "notes" });
    memoryDav.unlisted.add(`${REMOTE_ROOT}/notes.tex`);

    await engine.pullNow();
    expect(local.text("notes.tex")).toBe("notes");

    remote.delete("notes.tex");
    await engine.pullNow();
    expect(local.list()).toEqual(["main.tex"]);
  });

  it.each([" draft.tex", "fig/plot.png "])("keeps %j, whose name has a space at the edge", async (name) => {
    const engine = await synced({ "main.tex": "hello", [name]: "text" });

    await engine.pullNow();
    expect(local.text(name)).toBe("text");

    local.put(name, "edited");
    engine.queuePush([name]);
    await settle(engine);
    expect(remote.text(name)).toBe("edited");
    expect(remote.list()).toHaveLength(2);
    expect(local.copies()).toEqual([]);
  });

  it("keeps a file that an older version saved under a trimmed name", async () => {
    const engine = await synced({ " draft.tex": "text" });
    await closeProject(engine);
    const state = memoryFs.allPaths().find((p) => p.endsWith("sync-state.json"))!;
    const { files } = JSON.parse(memoryFs.text(state)!);
    const record = { ...files[" draft.tex"], relPath: "draft.tex" };
    memoryFs.put(state, JSON.stringify({ version: 1, files: { "draft.tex": record } }));
    local.delete(" draft.tex");
    local.put("draft.tex", "text");

    const reopened = await startEngine();
    await reopened.pullNow();

    expect(local.text("draft.tex")).toBe("text");
  });

  it("does not mistake a backslash in a server name for a folder", async () => {
    remote.put("fig\\plot.tex", "from a Linux machine");
    const engine = await synced({ "main.tex": "hello" });
    expect(local.list()).toEqual(["main.tex"]);

    await engine.pullNow();

    expect(local.list()).toEqual(["main.tex"]);
    expect(remote.list()).toEqual(["fig\\plot.tex", "main.tex"]);
  });

  it("never deletes a local file it has no sync record for", async () => {
    remote.put("main.tex", "x");
    remote.put("other.tex", "y");
    const engine = await startEngine();
    // Deleted here and on the server, then written again here.
    local.delete("main.tex");
    await closeProject(engine);
    const second = await startEngine();
    expect(remote.list()).toEqual(["other.tex"]);
    local.put("main.tex", "written again");

    await second.pullNow();

    expect(local.text("main.tex")).toBe("written again");
  });

  it("brings back a file that was deleted here but edited on another device", async () => {
    const engine = await synced({ "main.tex": "base" });
    await closeProject(engine);
    local.delete("main.tex");
    remote.put("main.tex", "their newer edit", NEWER);

    await startEngine();

    expect(remote.text("main.tex")).toBe("their newer edit");
    expect(local.text("main.tex")).toBe("their newer edit");
  });
});
