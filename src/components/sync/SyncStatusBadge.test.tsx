import { fireEvent, render } from "@solidjs/testing-library";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-fs", async () => (await import("~/test/memory-fs")).pluginFsMock);
vi.mock("~/integrations/cloud/webdav/ipc", async () => (await import("~/test/memory-dav")).davIpcMock);
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { memoryFs } = await import("~/test/memory-fs");
  return ipcMock({
    saveSettings: async () => {},
    readProjectTextFile: async (root: string, rel: string) => memoryFs.text(`${root}/${rel}`)!,
    writeProjectTextFile: async (root: string, rel: string, content: string) =>
      memoryFs.put(`${root}/${rel}`, content),
    writeSnapshot: async () => {},
    clearSnapshot: async () => {},
    historyRecord: async () => false,
    gitAvailable: () => false,
  });
});

import { bootCoreCommands } from "~/commands/boot";
import { getCommand } from "~/commands/registry";
import { setSyncDialog, syncDialog } from "~/integrations/cloud/core";
import { initCloudSync } from "~/integrations/cloud/init";
import { sha256Hex } from "~/lib/hash";
import { pendingToasts } from "~/lib/toast";
import { openFile, resetTabs, setProject, updateFileContentByPath } from "~/stores/editor-store";
import {
  editorSettings,
  integrationsSettings,
  setEditorSettings,
  setIntegrationsSettings,
  setProjectsRoot,
} from "~/stores/settings-store";
import { davStatus, memoryDav } from "~/test/memory-dav";
import {
  PROJECT_ROOT,
  boundAccount,
  boundProject,
  local,
  remote,
  resetSync,
  status,
  teardownSync,
  until,
} from "~/test/sync-harness";

import { SyncDialogs } from "./SyncDialogs";
import { SyncStatusBadge } from "./SyncStatusBadge";

const connect = (accounts = [boundAccount]) =>
  setIntegrationsSettings({ ...integrationsSettings(), cloud: { accounts } });

beforeAll(() => {
  setProjectsRoot("/projects");
  setEditorSettings({ ...editorSettings(), autoCompile: false });
  initCloudSync();
  bootCoreCommands();
});

beforeEach(() => {
  resetSync();
  resetTabs();
  setSyncDialog(null);
  connect();
});

afterEach(async () => {
  setProject(null);
  await until(() => status().lastSyncAt === undefined, "the engine stopped");
  await teardownSync();
});

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const press = async (label: string) => {
  await until(() => button(label)?.disabled === false, `"${label}" is offered`);
  fireEvent.click(button(label)!);
};
const says = (text: string) =>
  until(() => !!document.body.textContent?.includes(text), `the page says "${text}"`);

async function openProject(files: Record<string, string>) {
  for (const [rel, content] of Object.entries(files)) remote.put(rel, content);
  setProject(boundProject);
  await until(() => status().lastSyncAt !== undefined, "the first sync is done");
  render(() => (
    <>
      <SyncStatusBadge />
      <SyncDialogs />
    </>
  ));
}

/** Open a file and type into it, without a save. */
async function typeInto(rel: string, content: string) {
  const path = `${PROJECT_ROOT}/${rel}`;
  const saved = local.text(rel)!;
  openFile({ path, relPath: rel, content: saved, dirty: false, baseHash: await sha256Hex(saved) });
  updateFileContentByPath(path, content);
}

describe("SyncStatusBadge", () => {
  it("shows nothing for a project that does not sync", () => {
    const { container } = render(() => <SyncStatusBadge />);
    expect(container.textContent).toBe("");
  });

  it("syncs on request, unsaved text and changes from other devices included", async () => {
    await openProject({ "main.tex": "one", "intro.tex": "old" });
    await typeInto("main.tex", "one, two");
    remote.put("intro.tex", "from the other device");

    await press("Synced");
    await says("Typeward/thesis on me@dav.example.com");
    await press("Sync now");

    await until(() => remote.text("main.tex") === "one, two", "the typed text is on the server");
    await until(() => local.text("intro.tex") === "from the other device", "the change is here");
    expect(status().conflicts).toEqual([]);
  });

  it("names the file and says that it tries again after a failed download", async () => {
    await openProject({ "main.tex": "one" });
    memoryDav.before = (request) => {
      if (request === "GET Typeward/thesis/intro.tex") throw davStatus(500, "Internal Server Error");
    };
    remote.put("intro.tex", "text");

    await press("Synced");
    await press("Sync now");

    await says("Sync error");
    await says(
      `Couldn't download "intro.tex" (server returned 500: Internal Server Error). Typeward tries again by itself.`,
    );
  });

  it("leads to the settings when the account is not connected here", async () => {
    connect([]);
    setProject(boundProject);
    render(() => <SyncStatusBadge />);
    await press("Sync off");
    await says("Your files stay safe locally.");
    expect(button("Open Settings")).toBeDefined();
    expect(button("Sync now")).toBeUndefined();
  });

  it("asks what to do about files that went missing, and gets them back", async () => {
    await openProject({ "main.tex": "one", "a.tex": "a", "b.tex": "b" });
    for (const rel of ["main.tex", "a.tex", "b.tex"]) local.delete(rel);

    await press("Synced");
    await press("Sync now");
    await until(() => button("3 files missing") !== undefined, "the badge says so");
    await press("Decide what happens…");
    expect(syncDialog()).toBe("missing-files");
    await says("Nothing has been deleted on the server.");
    await press("Get them back");

    await until(() => local.list().length === 3, "the files are back");
    expect(local.list()).toEqual(["a.tex", "b.tex", "main.tex"]);
    expect(local.text("a.tex")).toBe("a");
    expect(remote.list()).toEqual(["a.tex", "b.tex", "main.tex"]);
    await until(() => syncDialog() === null, "the question is gone");
  });

  it("deletes them on the server only when told to", async () => {
    await openProject({ "main.tex": "one", "a.tex": "a" });
    for (const rel of ["main.tex", "a.tex"]) local.delete(rel);
    await press("Synced");
    await press("Sync now");
    await until(() => status().heldDeletions.length === 2, "the deletions are held");
    expect(remote.list()).toEqual(["a.tex", "main.tex"]);

    setSyncDialog("missing-files");
    await press("Delete on the server");
    await until(() => remote.list().length === 0, "they are gone");
    expect(status().heldDeletions).toEqual([]);
  });
});

describe("the Sync now command", () => {
  const run = async () => {
    const before = pendingToasts().length;
    await getCommand("cloud.syncNow")!.run();
    return pendingToasts()
      .slice(before)
      .map((t) => [t.kind, t.title]);
  };

  it("is offered only while a project syncs", async () => {
    expect(getCommand("cloud.syncNow")!.when!()).toBe(false);
    await openProject({ "main.tex": "one" });
    expect(getCommand("cloud.syncNow")!.when!()).toBe(true);
  });

  it("says how it went", async () => {
    await openProject({ "main.tex": "one" });
    expect(await run()).toEqual([["success", "Synced"]]);

    memoryDav.before = () => {
      throw davStatus(503, "Service Unavailable");
    };
    expect(await run()).toEqual([["error", "Couldn't sync everything"]]);
  });

  it("asks about a conflict it finds", async () => {
    await openProject({ "main.tex": "one" });
    local.put("main.tex", "mine");
    remote.put("main.tex", "theirs");
    await getCommand("cloud.syncNow")!.run();
    expect(syncDialog()).toBe("conflicts");
    await says("Resolve sync conflicts (1)");
  });
});
