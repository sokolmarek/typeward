import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-fs", async () => (await import("~/test/memory-fs")).pluginFsMock);
vi.mock("~/integrations/cloud/webdav/ipc", async () => (await import("~/test/memory-dav")).davIpcMock);

import type { SyncEngine } from "~/integrations/cloud/core/engine";
import { memoryDav } from "~/test/memory-dav";
import { memoryFs } from "~/test/memory-fs";
import {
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

beforeEach(resetSync);
afterEach(teardownSync);

const LOOK = 3_000;

async function synced(files: Record<string, string>): Promise<SyncEngine> {
  for (const [rel, content] of Object.entries(files)) remote.put(rel, content);
  const engine = await startEngine({ rootFile: "main.tex" });
  expect(local.list()).toEqual(Object.keys(files).sort());
  memoryDav.log = [];
  return engine;
}

/** Let the engine look `times` times, and send what it then finds. */
async function looks(engine: SyncEngine, times: number): Promise<void> {
  for (let i = 0; i < times; i++) {
    await vi.advanceTimersByTimeAsync(LOOK);
    await settle(engine, 0);
  }
}

const settled = async (engine: SyncEngine) => {
  await looks(engine, 8);
  await settle(engine);
};

const writes = () => memoryDav.log.filter((r) => /^(PUT|DELETE) /.test(r));
const many = (dir: string, count: number) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, i) => [`${dir}/${String(i).padStart(2, "0")}.png`, `${dir}${i}`]),
  );

describe("files another program changes while the project is open", () => {
  it("uploads a changed and a new file", async () => {
    const engine = await synced({ "main.tex": "one", "refs.bib": "old" });
    local.put("refs.bib", "from Zotero");
    local.put("fig/plot.png", "plot");
    engine.noteDiskChanges(["refs.bib", "fig", "fig/plot.png"]);
    await settled(engine);

    expect(remote.text("refs.bib")).toBe("from Zotero");
    expect(remote.text("fig/plot.png")).toBe("plot");
    expect(status().phase).toBe("idle");
  });

  it("does not call the project synced while a change waits to be sent", async () => {
    const engine = await synced({ "main.tex": "one", "a.tex": "a" });
    local.put("a.tex", "changed");
    engine.noteDiskChanges(["a.tex"]);
    await looks(engine, 1);
    expect(status().phase).toBe("pushing");
    // The regular poll must not hide it again.
    await engine.pullNow();
    expect(status().phase).toBe("pushing");
    await settled(engine);
    expect(status().phase).toBe("idle");

    // Changed back before anything was sent.
    local.put("a.tex", "changed twice");
    engine.noteDiskChanges(["a.tex"]);
    await looks(engine, 1);
    local.delete("new.tex");
    local.put("a.tex", "changed");
    await settled(engine);
    expect(status().phase).toBe("idle");
    expect(writes()).toEqual(["PUT Typeward/thesis/a.tex"]);
  });

  it("finds the files of a folder that arrived as a whole", async () => {
    const engine = await synced({ "main.tex": "one" });
    local.put("data/a/one.csv", "1");
    local.put("data/two.csv", "2");
    engine.noteDiskChanges(["data"]);
    await settled(engine);

    expect(remote.list()).toEqual(["data/a/one.csv", "data/two.csv", "main.tex"]);
  });

  it("does not upload a file that is still being written", async () => {
    const engine = await synced({ "main.tex": "one" });
    for (const content of ["a", "a,b", "a,b,c", "a,b,c,d"]) {
      local.put("data.csv", content);
      engine.noteDiskChanges(["data.csv"]);
      await looks(engine, 1);
      expect(remote.list()).toEqual(["main.tex"]);
    }
    await settled(engine);

    expect(writes()).toEqual(["PUT Typeward/thesis/data.csv"]);
    expect(remote.text("data.csv")).toBe("a,b,c,d");
  });

  it("waits longer before it takes an emptied file for the result", async () => {
    const engine = await synced({ "main.tex": "one", "table.tex": "numbers" });
    local.put("table.tex", "");
    engine.noteDiskChanges(["table.tex"]);
    await looks(engine, 4);
    expect(writes()).toEqual([]);
    local.put("table.tex", "new numbers");
    engine.noteDiskChanges(["table.tex"]);
    await settled(engine);

    expect(writes()).toEqual(["PUT Typeward/thesis/table.tex"]);
    expect(remote.text("table.tex")).toBe("new numbers");
  });

  it("waits for a file that another program keeps locked", async () => {
    const engine = await synced({ "main.tex": "one" });
    local.put("data.xlsx", "half");
    memoryFs.fail = (op, path) =>
      op === "readFile" && path.endsWith("data.xlsx") ? new Error("os error 32") : undefined;
    engine.noteDiskChanges(["data.xlsx"]);
    await settled(engine);
    expect(status().phase).toBe("pushing");
    expect(remote.list()).toEqual(["main.tex"]);

    memoryFs.fail = null;
    await settled(engine);
    expect(remote.text("data.xlsx")).toBe("half");
  });

  it("sends nothing for its own downloads and uploads, or for a file only touched", async () => {
    const engine = await synced({ "main.tex": "one", "refs.bib": "old" });
    remote.put("refs.bib", "from the other device");
    await engine.pullNow();
    engine.noteDiskChanges(["refs.bib"]);
    local.put("main.tex", "saved here");
    engine.queuePush(["main.tex"]);
    engine.noteDiskChanges(["main.tex"]);
    await settled(engine);
    engine.noteDiskChanges(["main.tex"]);
    local.put("refs.bib", "from the other device");
    engine.noteDiskChanges(["refs.bib"]);
    await settled(engine);

    expect(writes()).toEqual(["PUT Typeward/thesis/main.tex"]);
  });

  it("leaves build output, private folders and conflict copies on this device", async () => {
    // One device uploaded its PDF long ago. It must not follow every build here.
    const engine = await synced({ "main.tex": "one", "main.pdf": "%PDF old" });
    const paths = [
      "main.pdf",
      "main.synctex.gz",
      "main.aux",
      ".git/index",
      ".typeward/build/x",
      "node_modules/a.js",
    ];
    for (const rel of paths) local.put(rel, "changed");
    engine.noteDiskChanges(paths);
    await settled(engine);

    expect(writes()).toEqual([]);
  });

  it("does not follow links out of the project", async () => {
    const engine = await synced({ "main.tex": "one" });
    local.put("letter.tex", "from another project");
    local.put("shared/letter.tex", "from another project");
    memoryFs.symlinks.add(`${PROJECT_ROOT}/letter.tex`);
    memoryFs.symlinks.add(`${PROJECT_ROOT}/shared`);
    engine.noteDiskChanges(["letter.tex", "shared", "shared/letter.tex"]);
    await settled(engine);

    expect(remote.list()).toEqual(["main.tex"]);
  });

  it("uploads the other files when one cannot be looked at", async () => {
    const engine = await synced({ "main.tex": "one", "a.tex": "a", "b.tex": "b" });
    // Gone between two questions about it, as the temporary files of an editor.
    memoryFs.fail = (op, path) =>
      op === "stat" && path.endsWith("~lock.tex") ? new Error("os error 2") : undefined;
    local.put("~lock.tex", "");
    local.put("a.tex", "a changed");
    local.put("b.tex", "b changed");
    engine.noteDiskChanges(["a.tex", "~lock.tex", "b.tex"]);
    await settled(engine);

    expect(remote.text("a.tex")).toBe("a changed");
    expect(remote.text("b.tex")).toBe("b changed");
  });

  it("notices a second change that lands while it reads the first", async () => {
    const engine = await synced({ "main.tex": "one", "a.tex": "old" });
    local.put("a.tex", "old");
    let read = false;
    memoryFs.fail = (op, path) => {
      if (!path.endsWith("/a.tex")) return undefined;
      if (op === "readFile") read = true;
      // Same length, and the bytes were read already.
      if (op === "stat" && read) {
        read = false;
        local.put("a.tex", "new");
      }
      return undefined;
    };
    engine.noteDiskChanges(["a.tex"]);
    await looks(engine, 2);
    memoryFs.fail = null;
    engine.noteDiskChanges(["a.tex"]);
    await settled(engine);

    expect(remote.text("a.tex")).toBe(local.text("a.tex"));
  });

  it("compares everything when the watcher lost track", async () => {
    const engine = await synced({ "main.tex": "one", "a.tex": "a", "b.tex": "b" });
    local.put("a.tex", "a changed");
    local.put("new.tex", "new");
    local.delete("b.tex");
    engine.noteDiskChanges(undefined);
    await settled(engine);

    expect(remote.list()).toEqual(["a.tex", "main.tex", "new.tex"]);
    expect(remote.text("a.tex")).toBe("a changed");
  });

  it("lists a conflict no longer once its copy was deleted", async () => {
    const engine = await synced({ "main.tex": "one" });
    local.put("main.tex", "mine");
    remote.put("main.tex", "theirs");
    engine.queuePush(["main.tex"]);
    await settle(engine);
    const [copy] = local.copies();
    expect(status().conflicts).toHaveLength(1);

    local.delete(copy);
    engine.noteDiskChanges([copy]);
    await settled(engine);

    expect(status().conflicts).toEqual([]);
  });
});

describe("a folder that the server spells differently", () => {
  // The disk has one folder for both spellings, and the watcher names it the way
  // the disk does.
  async function respelled(): Promise<SyncEngine> {
    memoryFs.ignoreCase = true;
    local.put("chapters/notes.txt", "x");
    remote.put("main.tex", "one");
    remote.put("Chapters/intro.tex", "old");
    remote.put("Chapters/end.tex", "end");
    const engine = await startEngine({ rootFile: "main.tex" });
    memoryDav.log = [];
    return engine;
  }

  it("uploads a change under the name the server has", async () => {
    const engine = await respelled();
    local.put("chapters/intro.tex", "changed");
    engine.noteDiskChanges(["chapters/intro.tex"]);
    await settled(engine);

    expect(writes()).toEqual(["PUT Typeward/thesis/Chapters/intro.tex"]);
    expect(remote.text("Chapters/intro.tex")).toBe("changed");
  });

  it("deletes what is gone from it", async () => {
    const engine = await respelled();
    local.delete("chapters/intro.tex");
    engine.noteDiskChanges(["chapters/intro.tex"]);
    await settled(engine);
    local.delete("chapters/end.tex");
    engine.noteDiskChanges(["chapters"]);
    await settled(engine);

    expect(remote.list()).toEqual(["chapters/notes.txt", "main.tex"]);
  });
});

describe("files another program deletes or renames while the project is open", () => {
  it("deletes a few files on the server", async () => {
    const engine = await synced({ "main.tex": "one", "a.tex": "a", "b.tex": "b" });
    local.delete("a.tex");
    engine.noteDiskChanges(["a.tex"]);
    await settled(engine);

    expect(remote.list()).toEqual(["b.tex", "main.tex"]);
  });

  it("uploads the new name of a file before it deletes the old one", async () => {
    const engine = await synced({ "main.tex": "one", "a.tex": "a" });
    local.delete("a.tex");
    local.put("chapters/b.tex", "a");
    // The new name can be reported much later, or not at all.
    engine.noteDiskChanges(["a.tex"]);
    await settled(engine);

    expect(writes()).toEqual([
      "PUT Typeward/thesis/chapters/b.tex",
      "DELETE Typeward/thesis/a.tex",
    ]);
  });

  it("deletes a file whose last save had not been sent yet", async () => {
    const engine = await synced({ "main.tex": "one", "a.tex": "a" });
    memoryDav.before = () => {
      throw new Error("error sending request for url");
    };
    local.put("a.tex", "saved while offline");
    engine.queuePush(["a.tex"]);
    await settle(engine);
    local.delete("a.tex");
    engine.noteDiskChanges(["a.tex"]);
    await settled(engine);

    memoryDav.before = null;
    await engine.syncNow();
    await settled(engine);
    expect(remote.list()).toEqual(["main.tex"]);
  });

  it("does not take a file that is being replaced for a deleted one", async () => {
    const engine = await synced({ "main.tex": "one", "a.tex": "a" });
    local.delete("a.tex");
    engine.noteDiskChanges(["a.tex"]);
    await looks(engine, 1);
    local.put("a.tex", "a, saved by another editor");
    engine.noteDiskChanges(["a.tex"]);
    await settled(engine);

    expect(writes()).toEqual(["PUT Typeward/thesis/a.tex"]);
  });

  it("moves a large folder without asking", async () => {
    const engine = await synced({ "main.tex": "one", ...many("fig", 30) });
    for (const [rel, content] of Object.entries(many("fig", 30))) {
      local.delete(rel);
      local.put(rel.replace("fig/", "figures/"), content);
    }
    engine.noteDiskChanges(["fig", "figures"]);
    await settled(engine);

    expect(status().heldDeletions).toEqual([]);
    expect(remote.list()).toHaveLength(31);
    expect(remote.list().filter((rel) => rel.startsWith("fig/"))).toEqual([]);
  });
});

describe("many files gone at once", () => {
  it("does not ask when a copy of each was uploaded before", async () => {
    const before = many("fig", 12);
    const engine = await synced({ "main.tex": "one", ...before });
    for (const [rel, content] of Object.entries(before)) {
      local.put(rel.replace("fig/", "img/"), content);
    }
    engine.noteDiskChanges(["img"]);
    await settled(engine);
    for (const rel of Object.keys(before)) local.delete(rel);
    engine.noteDiskChanges(["fig"]);
    await settled(engine);

    expect(status().heldDeletions).toEqual([]);
    expect(remote.list()).toHaveLength(13);
  });

  it("asks when the copies have been changed since", async () => {
    const before = many("fig", 12);
    const copies = Object.keys(before).map((rel) => rel.replace("fig/", "img/"));
    const engine = await synced({
      "main.tex": "one",
      ...before,
      ...Object.fromEntries(copies.map((rel, i) => [rel, `fig${i}`])),
    });
    for (const rel of copies) local.put(rel, "edited");
    for (const rel of Object.keys(before)) local.delete(rel);
    engine.noteDiskChanges(undefined);
    await settled(engine);

    expect(status().heldDeletions).toEqual(Object.keys(before));
  });

  it("asks once, also about files whose deletion was already waiting", async () => {
    const engine = await synced({ "main.tex": "one", "a.tex": "a" });
    memoryDav.before = () => {
      throw new Error("error sending request for url");
    };
    local.delete("a.tex");
    engine.noteDiskChanges(["a.tex"]);
    await settled(engine);
    local.delete("main.tex");
    engine.noteDiskChanges(["main.tex"]);
    await settled(engine);
    expect(status().heldDeletions.sort()).toEqual(["a.tex", "main.tex"]);

    memoryDav.before = null;
    await engine.answerHeldDeletions("delete");
    await engine.syncNow();
    expect(status().heldDeletions).toEqual([]);
    expect(remote.list()).toEqual([]);
  });

  const figures = many("fig", 12);

  async function emptied(): Promise<SyncEngine> {
    const engine = await synced({ "main.tex": "one", ...figures });
    for (const rel of Object.keys(figures)) local.delete(rel);
    engine.noteDiskChanges(["fig"]);
    await settled(engine);
    return engine;
  }

  it("keeps them on the server until the user has decided", async () => {
    const engine = await emptied();
    expect(status().heldDeletions).toEqual(Object.keys(figures));
    expect(writes()).toEqual([]);

    // A file deleted meanwhile must not make the question go away.
    local.put("notes.tex", "x");
    engine.noteDiskChanges(["notes.tex"]);
    await settled(engine);
    local.delete("notes.tex");
    engine.noteDiskChanges(["notes.tex"]);
    await settled(engine);
    expect(status().heldDeletions).toEqual(expect.arrayContaining(Object.keys(figures)));
    expect(remote.list()).toEqual(expect.arrayContaining(Object.keys(figures)));
  });

  it("still asks about a file that cannot be looked at for a moment", async () => {
    const engine = await emptied();
    memoryFs.fail = (op, path) =>
      op === "exists" && path.endsWith("fig/03.png") ? new Error("os error 5") : undefined;
    local.put("notes.tex", "x");
    engine.noteDiskChanges(["notes.tex"]);
    await settled(engine);
    memoryFs.fail = null;
    expect(status().heldDeletions).toEqual(Object.keys(figures));
  });

  it("asks again when the project is opened again", async () => {
    await closeProject(await emptied());
    await startEngine({ rootFile: "main.tex" });
    expect(status().heldDeletions).toEqual(Object.keys(figures));
    expect(writes()).toEqual([]);
  });

  it("deletes them on the server when told to", async () => {
    const engine = await emptied();
    await engine.answerHeldDeletions("delete");
    await engine.syncNow();
    expect(remote.list()).toEqual(["main.tex"]);
    expect(status().heldDeletions).toEqual([]);
    expect(status().phase).toBe("idle");
  });

  it("gets them back when told to", async () => {
    const engine = await emptied();
    remote.put("fig/00.png", "changed meanwhile");
    remote.delete("fig/01.png");
    await engine.answerHeldDeletions("restore");
    await engine.syncNow();

    expect(local.text("fig/00.png")).toBe("changed meanwhile");
    expect(local.bytes("fig/01.png")).toBeNull();
    expect(local.text("fig/11.png")).toBe("fig11");
    expect(remote.list()).toHaveLength(12);
    expect(status().heldDeletions).toEqual([]);
    expect(status().phase).toBe("idle");
  });

  it("gets them back later when the server is out of reach", async () => {
    const engine = await emptied();
    memoryDav.before = () => {
      throw new Error("error sending request for url");
    };
    await engine.answerHeldDeletions("restore");
    await engine.syncNow();
    expect(status().phase).toBe("offline");

    memoryDav.before = null;
    await closeProject(engine);
    await startEngine({ rootFile: "main.tex" });
    expect(local.list()).toHaveLength(13);
    expect(remote.list()).toHaveLength(13);
  });

  it("stops asking when the files come back by themselves", async () => {
    const engine = await emptied();
    for (const [rel, content] of Object.entries(figures)) local.put(rel, content);
    engine.noteDiskChanges(["fig"]);
    await settled(engine);

    expect(status().heldDeletions).toEqual([]);
    expect(writes()).toEqual([]);
  });

  it("also asks when every file of a small project is gone", async () => {
    const engine = await synced({ "main.tex": "one", "a.tex": "a" });
    await closeProject(engine);
    local.delete("main.tex");
    local.delete("a.tex");
    await startEngine();
    expect(status().heldDeletions).toEqual(["main.tex", "a.tex"]);
    expect(remote.list()).toEqual(["a.tex", "main.tex"]);
  });

  it("asks when the other files go while it is still comparing", async () => {
    const engine = await synced({ "main.tex": "one", "a.tex": "a", "b.tex": "b" });
    local.delete("a.tex");
    memoryFs.fail = (op, path) => {
      if (op === "readFile" && path.endsWith("/b.tex")) {
        local.delete("main.tex");
        local.delete("b.tex");
      }
      return undefined;
    };
    await engine.syncNow();

    expect(remote.list()).toEqual(["a.tex", "b.tex", "main.tex"]);
    expect(status().heldDeletions.sort()).toEqual(["a.tex", "b.tex", "main.tex"]);
  });

  it("takes back the deletions it has not sent yet when more files go", async () => {
    const engine = await synced({ "main.tex": "one", ...figures });
    await closeProject(engine);
    const names = Object.keys(figures);
    for (const rel of names.slice(0, 5)) local.delete(rel);
    const again = createEngine({ rootFile: "main.tex" });
    await again.start();
    await settle(again, 0);
    expect(status().heldDeletions).toEqual([]);

    for (const rel of names.slice(5)) local.delete(rel);
    await again.syncNow();
    expect(remote.list()).toHaveLength(13);
    expect(status().heldDeletions).toEqual(names);
  });

  it("does not ask about files deleted in the app", async () => {
    const engine = await synced({ "main.tex": "one", ...figures });
    for (const rel of Object.keys(figures)) local.delete(rel);
    void engine.queueLocalChanges({ removed: ["fig"] });
    await engine.syncNow();
    expect(remote.list()).toEqual(["main.tex"]);
    expect(status().heldDeletions).toEqual([]);
  });

  it("deletes nothing when the whole project folder went away", async () => {
    const engine = await synced({ "main.tex": "one", "a.tex": "a", "b.tex": "b" });
    await closeProject(engine);
    // The drive is pulled out after the folder was listed.
    memoryFs.fail = (op, path) => {
      if (op === "readFile" && path.endsWith("/a.tex")) {
        memoryFs.delete(`${PROJECT_ROOT}/.typeward/project.json`);
        local.delete("b.tex");
      }
      return undefined;
    };
    await startEngine();

    expect(remote.list()).toEqual(["a.tex", "b.tex", "main.tex"]);
    expect(status().heldDeletions).toEqual([]);
  });
});
