import { createEffect, createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Project } from "~/adapters/types";
import {
  createProjectSession,
  type ProjectSession,
  type ProjectSessionDeps,
  type UnsavedOutcome,
} from "./project-session";

const projectAt = (rootPath: string, extra: Partial<Project> = {}): Project => ({
  rootPath,
  rootFile: "main.tex",
  format: "latex",
  name: rootPath.slice(1),
  ...extra,
});

interface Tab {
  owner: string;
  text: string;
  dirty: boolean;
}

/** A promise the test settles by hand, to stop the sequence at a chosen step. */
function gate() {
  let open!: () => void;
  const wait = new Promise<void>((r) => {
    open = r;
  });
  return { wait, open };
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/**
 * A small working model of the app around the session. State lives in real
 * signals and an observer effect records every (project, tabs) pair the UI
 * could have rendered, so a test can assert on what was visible and not only on
 * the order of calls.
 */
function world() {
  const [project, setProject] = createSignal<Project | null>(null);
  const [tabs, setTabs] = createSignal<Tab[]>([]);
  const log: string[] = [];
  const disk = new Map<string, string>();
  const observed: { project: string | null; tabs: string[] }[] = [];
  /** Who currently has a watcher and a language server. */
  let background: string | null = null;
  let compiling: string | null = null;
  const projects = new Map<string, () => Promise<Project>>();
  /** Steps a test wants to hold open. */
  const holds = new Map<string, ReturnType<typeof gate>>();
  let answer: UnsavedOutcome | null = null;

  const step = async (name: string) => {
    log.push(name);
    await holds.get(name)?.wait;
  };

  const deps: ProjectSessionDeps = {
    readProject: async (path) => {
      await step(`read ${path}`);
      const read = projects.get(path);
      if (!read) throw new Error(`no project at ${path}`);
      return read();
    },
    currentProject: project,
    setProject: (p) => {
      log.push(`set ${p?.rootPath ?? "none"}`);
      setProject(p);
    },
    hasUnsavedText: () => tabs().some((t) => t.dirty),
    saveUnsavedText: async (p) => {
      await step(`save ${p.rootPath}`);
      for (const t of tabs()) if (t.dirty) disk.set(t.owner, t.text);
      setTabs((prev) => prev.map((t) => ({ ...t, dirty: false })));
    },
    settleUnsavedText: async (p) => {
      await step(`settle ${p.rootPath}`);
      if (answer) return answer;
      for (const t of tabs()) if (t.dirty) disk.set(t.owner, t.text);
      setTabs((prev) => prev.map((t) => ({ ...t, dirty: false })));
      return "saved";
    },
    discardUnsavedText: (p) => {
      log.push(`discard ${p.rootPath}`);
      setTabs((prev) => prev.map((t) => ({ ...t, dirty: false })));
    },
    flushSideData: () => step("flush side data"),
    stopCompile: async () => {
      await step("stop compile");
      compiling = null;
    },
    stopBackground: async () => {
      log.push(`stop background ${background}`);
      background = null;
      await holds.get("background gone")?.wait;
      log.push("background gone");
    },
    resetWorkspace: () => {
      log.push("reset");
      setTabs([]);
    },
    start: (p, isCurrent) => {
      log.push(`start ${p.rootPath}`);
      void (async () => {
        await holds.get(`load ${p.rootPath}`)?.wait;
        if (!isCurrent()) return;
        background = p.rootPath;
        setTabs([{ owner: p.rootPath, text: "", dirty: false }]);
      })();
    },
    resume: (p) => {
      log.push(`resume ${p.rootPath}`);
      setProject(p);
    },
  };

  const dispose = createRoot((d) => {
    createEffect(() => {
      observed.push({
        project: project()?.rootPath ?? null,
        tabs: tabs().map((t) => t.owner),
      });
    });
    return d;
  });

  return {
    deps,
    dispose,
    log,
    disk,
    observed,
    project,
    tabs,
    type: (text: string) =>
      setTabs((prev) => prev.map((t) => ({ ...t, text, dirty: true }))),
    compile: () => {
      compiling = project()?.rootPath ?? null;
    },
    has: (p: Project) => projects.set(p.rootPath, async () => p),
    hold: (name: string) => {
      const g = gate();
      holds.set(name, g);
      return () => {
        holds.delete(name);
        g.open();
      };
    },
    answerWith: (o: UnsavedOutcome) => {
      answer = o;
    },
    background: () => background,
    compiling: () => compiling,
  };
}

let w: ReturnType<typeof world>;
let session: ProjectSession;

beforeEach(async () => {
  w = world();
  w.has(projectAt("/A"));
  w.has(projectAt("/B"));
  session = createProjectSession(w.deps);
  await session.open("/A");
  await settle();
  w.log.length = 0;
});

afterEach(() => {
  // Whatever a test did, no render may ever pair one project with another's tabs.
  for (const o of w.observed) {
    for (const owner of o.tabs) expect(owner).toBe(o.project);
  }
  w.dispose();
});

const expectOnly = (root: string) => {
  expect(w.project()?.rootPath).toBe(root);
  expect(w.tabs().map((t) => t.owner)).toEqual([root]);
  expect(w.background()).toBe(root);
};

describe("switching projects", () => {
  it("flushes and stops the old project, clears it, then sets and starts the new one", async () => {
    w.compile();
    w.observed.length = 0;
    const outcome = await session.open("/B");
    await settle();

    expect(outcome).toMatchObject({ status: "open", project: { rootPath: "/B" } });
    // The old project is never on screen with its tabs already gone.
    expect(w.observed).toEqual([
      { project: "/A", tabs: ["/A"] },
      { project: "/B", tabs: [] },
      { project: "/B", tabs: ["/B"] },
    ]);
    expect(w.log.filter((l) => l !== "background gone")).toEqual([
      "read /B",
      "settle /A",
      "flush side data",
      "stop compile",
      "stop background /A",
      "reset",
      "set /B",
      "start /B",
    ]);
    expectOnly("/B");
    expect(w.compiling()).toBeNull();
  });

  it("does not wait for a slow language server to shut down", async () => {
    w.hold("background gone");
    await session.open("/B");
    await settle();
    expectOnly("/B");
  });

  it("saves the old project's text before leaving it", async () => {
    w.type("half a chapter");
    await session.open("/B");
    expect(w.disk.get("/A")).toBe("half a chapter");
  });

  it("also saves text typed while the switch was waiting", async () => {
    w.type("first");
    const release = w.hold("flush side data");
    const opened = session.open("/B");
    await settle();
    w.type("first and second");
    release();
    await opened;
    expect(w.disk.get("/A")).toBe("first and second");
    await settle();
    expectOnly("/B");
  });

  it("leaves everything as it was when the user chooses to stay", async () => {
    w.type("not saved");
    w.answerWith("stay");
    const outcome = await session.open("/B");
    await settle();

    expect(outcome).toMatchObject({ status: "kept", project: { rootPath: "/A" } });
    expectOnly("/A");
    expect(w.tabs()[0]).toMatchObject({ text: "not saved", dirty: true });
  });

  it("goes on without saving when the user discards", async () => {
    w.type("throwaway");
    w.answerWith("discarded");
    await session.open("/B");
    await settle();
    expect(w.disk.has("/A")).toBe(false);
    // Given up only once nothing can bring the user back to it any more.
    expect(w.log.indexOf("discard /A")).toBe(w.log.indexOf("stop compile") + 1);
    expectOnly("/B");
  });
});

describe("opening the project that is already open", () => {
  it("keeps its tabs, unsaved text and background work", async () => {
    w.type("not saved");
    const renamed = projectAt("/A", { name: "Thesis" });
    w.has(renamed);
    const outcome = await session.open("/A");
    await settle();

    expect(outcome.status).toBe("open");
    expect(w.log).toEqual(["read /A", "resume /A"]);
    expect(w.tabs()[0]).toMatchObject({ text: "not saved", dirty: true });
    expect(w.project()?.name).toBe("Thesis");
    expectOnly("/A");
  });
});

describe("a project that cannot be opened", () => {
  it("reports the reason and leaves the open project alone", async () => {
    w.type("not saved");
    const outcome = await session.open("/Gone");
    await settle();

    expect(outcome.status).toBe("failed");
    expect(String((outcome as { error: unknown }).error)).toContain("/Gone");
    expectOnly("/A");
    expect(w.tabs()[0].dirty).toBe(true);
  });

  it("refuses one that is in the trash", async () => {
    w.has(projectAt("/B", { trashedAt: 1 }));
    expect((await session.open("/B")).status).toBe("trashed");
    expectOnly("/A");
  });

  it("can open another project after a failure", async () => {
    await session.open("/Gone");
    await session.open("/B");
    await settle();
    expectOnly("/B");
  });
});

describe("changing your mind halfway", () => {
  for (const stage of ["read /B", "settle /A", "flush side data", "stop compile"]) {
    it(`A to B to A ends in A when the second click lands during "${stage}"`, async () => {
      w.type("not saved");
      const release = w.hold(stage);
      const toB = session.open("/B");
      await settle();
      const back = session.open("/A");
      await settle();
      release();

      expect((await toB).status).toBe("superseded");
      expect((await back).status).toBe("open");
      await settle();
      // Nothing after the step it was caught in, such as killing A's build.
      expect(w.log.slice(w.log.indexOf(stage) + 1)).toEqual(["read /A", "resume /A"]);
      expectOnly("/A");
      expect(w.tabs()[0].text).toBe("not saved");
      expect(w.log).not.toContain("set /B");
    });
  }

  it("A to B to A ends in A when B had already taken over", async () => {
    const release = w.hold("load /B");
    await session.open("/B");
    await session.open("/A");
    // B's files and processes arrive after A is back.
    release();
    await settle();
    expectOnly("/A");
  });

  it("only the last of several quick choices is opened", async () => {
    w.has(projectAt("/C"));
    const results = await Promise.all([
      session.open("/B"),
      session.open("/A"),
      session.open("/C"),
    ]);
    await settle();
    expect(results.map((r) => r.status)).toEqual(["superseded", "superseded", "open"]);
    expect(w.log).not.toContain("set /B");
    expectOnly("/C");
  });

  it("a failure that arrives late does not disturb the newer choice", async () => {
    const release = w.hold("read /Gone");
    const gone = session.open("/Gone");
    await session.open("/B");
    release();
    expect((await gone).status).toBe("superseded");
    await settle();
    expectOnly("/B");
  });
});

describe("closing the project", () => {
  it("saves first and resolves once its processes are gone", async () => {
    w.type("last words");
    const release = w.hold("background gone");
    let done = false;
    const closing = session.close().then((closed) => {
      done = true;
      return closed;
    });
    await settle();
    expect(w.project()).toBeNull();
    expect(done).toBe(false);
    release();

    expect(await closing).toBe(true);
    expect(w.disk.get("/A")).toBe("last words");
    expect(w.tabs()).toEqual([]);
    expect(w.background()).toBeNull();
  });

  it("does not let a slow start bring the closed project back", async () => {
    const release = w.hold("load /B");
    await session.open("/B");
    await session.close();
    release();
    await settle();
    expect(w.tabs()).toEqual([]);
    expect(w.background()).toBeNull();
  });

  it("stays open when the user chooses to stay", async () => {
    w.type("not saved");
    w.answerWith("stay");
    expect(await session.close()).toBe(false);
    expectOnly("/A");
  });

  it("does not ask when the project is being deleted", async () => {
    w.type("last words");
    w.answerWith("stay");
    expect(await session.close({ ask: false })).toBe(true);
    expect(w.disk.get("/A")).toBe("last words");
    expect(w.project()).toBeNull();
  });

  it("is a no-op with nothing open", async () => {
    await session.close();
    w.log.length = 0;
    expect(await session.close()).toBe(true);
    expect(w.log).toEqual([]);
  });
});
