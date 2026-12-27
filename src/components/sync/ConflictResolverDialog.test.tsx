import { render } from "@solidjs/testing-library";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Everything between the button and the bytes is real: the dialog, the sync
// lifecycle, the engine and the WebDAV provider. Only the disk, the server and
// the native confirm box are replaced.
const spies = vi.hoisted(() => ({ ask: vi.fn() }));

vi.mock("@tauri-apps/plugin-fs", async () => (await import("~/test/memory-fs")).pluginFsMock);
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: spies.ask }));
vi.mock("~/integrations/cloud/webdav/ipc", async () => (await import("~/test/memory-dav")).davIpcMock);
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { memoryFs } = await import("~/test/memory-fs");
  return ipcMock({
    saveSettings: async () => {},
    readProjectTextFile: async (root: string, rel: string) => memoryFs.text(`${root}/${rel}`)!,
  });
});

import { initCloudSync } from "~/integrations/cloud/init";
import {
  NEWER,
  OLDER,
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
import { openFile, openFiles, resetTabs, setProject } from "~/stores/editor-store";
import {
  integrationsSettings,
  setIntegrationsSettings,
  setProjectsRoot,
} from "~/stores/settings-store";

import { ConflictResolverDialog } from "./ConflictResolverDialog";

const bytes = (text: string) => [...new TextEncoder().encode(text)];

/** Two versions of one file, as text and as bytes no text round trip survives. */
const KINDS = {
  text: { rel: "intro.tex", base: bytes("base"), mine: bytes("mine"), theirs: bytes("theirs") },
  binary: {
    rel: "fig/plot.png",
    base: [137, 80, 78, 71],
    mine: [137, 80, 78, 71, 255, 216, 0, 254],
    theirs: [137, 80, 78, 71, 0, 1, 254, 255],
  },
};

beforeAll(() => {
  setProjectsRoot("/projects");
  setIntegrationsSettings({ ...integrationsSettings(), cloud: { accounts: [boundAccount] } });
  initCloudSync();
});

beforeEach(() => {
  resetSync();
  resetTabs();
  spies.ask.mockReset().mockResolvedValue(true);
});

afterEach(async () => {
  setProject(null);
  await until(() => status().conflicts.length === 0, "the engine stopped");
  await teardownSync();
});

async function openProject(rel: string, content: number[]) {
  remote.put(rel, Uint8Array.from(content));
  setProject(boundProject);
  await until(() => local.bytes(rel) !== null, "the project was pulled");
}

/** Both sides change `rel`; `copyHolds` says whose version ends up in the copy. */
async function conflictOn(kind: keyof typeof KINDS, copyHolds: "local" | "remote") {
  const { rel, base, mine, theirs } = KINDS[kind];
  await openProject(rel, base);
  local.put(rel, Uint8Array.from(mine), copyHolds === "local" ? OLDER : NEWER);
  remote.put(rel, Uint8Array.from(theirs), copyHolds === "local" ? NEWER : OLDER);
  await until(() => status().conflicts.length === 1, "the conflict was found");
  expect(status().conflicts[0].sidecarHolds).toBe(copyHolds);
  return KINDS[kind];
}

/** The server deletes a file that was edited here. */
async function deletedThereEditedHere() {
  const { rel, base, mine } = KINDS.text;
  await openProject(rel, base);
  local.put(rel, Uint8Array.from(mine));
  remote.delete(rel);
  await until(() => status().conflicts.length === 1, "the conflict was found");
  expect(local.bytes(rel)).toBeNull();
}

function showDialog() {
  render(() => <ConflictResolverDialog open onOpenChange={() => {}} />);
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  return {
    button,
    async press(label: string) {
      await until(() => button(label)?.disabled === false, `"${label}" is offered`);
      button(label)!.click();
    },
    says: (text: string) =>
      until(() => !!document.body.textContent?.includes(text), `the dialog says "${text}"`),
  };
}

const settled = () => until(() => status().conflicts.length === 0, "the conflict was resolved");

describe("ConflictResolverDialog", () => {
  for (const kind of ["text", "binary"] as const) {
    for (const copyHolds of ["local", "remote"] as const) {
      for (const choice of ["mine", "theirs"] as const) {
        it(`keeps ${choice} for a ${kind} file whose copy holds the ${copyHolds} version`, async () => {
          const file = await conflictOn(kind, copyHolds);
          const { press } = showDialog();

          await press(`Keep ${choice}`);
          await settled();
          await until(
            () => String(remote.bytes(file.rel)) === String(file[choice]),
            "the server has the chosen version",
          );

          expect(local.bytes(file.rel)).toEqual(file[choice]);
          expect(local.list()).toEqual([file.rel]);
          // The other version is gone for good, so the question has to name it.
          const [message] = spies.ask.mock.calls[0];
          expect(message).toContain(choice === "mine" ? "server's version" : "our version");
        });
      }
    }
  }

  it("restores and uploads your version when the server had deleted the file", async () => {
    await deletedThereEditedHere();
    const { press, says } = showDialog();
    await says("The server deleted this file after you edited it here");

    await press("Keep mine");
    await settled();
    await until(() => remote.text("intro.tex") === "mine", "the file is back on the server");

    expect(local.list()).toEqual(["intro.tex"]);
    expect(local.text("intro.tex")).toBe("mine");
  });

  it("accepts the server's deletion only after asking", async () => {
    await deletedThereEditedHere();
    const { press } = showDialog();

    spies.ask.mockResolvedValueOnce(false);
    await press("Keep theirs");
    await until(() => spies.ask.mock.calls.length === 1, "the question was asked");
    expect(local.copies()).toHaveLength(1);

    await press("Keep theirs");
    await settled();
    expect(local.list()).toEqual([]);
    expect(remote.list()).toEqual([]);
  });

  it("offers no comparison in tabs for binary files", async () => {
    await conflictOn("binary", "local");
    const { button } = showDialog();
    await until(() => button("Keep mine") !== undefined, "the choices are shown");
    expect(button("Open both")).toBeUndefined();
  });

  it("opens both versions of a text file with their real content", async () => {
    await conflictOn("text", "local");
    const { press } = showDialog();

    await press("Open both");
    await until(() => openFiles().length === 2, "both tabs are open");

    expect(openFiles().map((f) => [f.relPath, f.content, f.dirty])).toEqual([
      ["intro.tex", "theirs", false],
      [local.copies()[0], "mine", false],
    ]);
  });

  it("stops calling the versions mine and theirs once the file was merged by hand", async () => {
    await conflictOn("text", "local");
    local.put("intro.tex", "merged by hand");
    const { press, button } = showDialog();

    await until(() => button("Keep current file") !== undefined, "the choices are shown");
    expect(button("Keep mine")).toBeUndefined();
    await press("Keep current file");
    await settled();

    expect(local.text("intro.tex")).toBe("merged by hand");
  });

  it("puts the chosen version into an open tab", async () => {
    const { rel } = await conflictOn("text", "remote");
    openFile({ path: `${PROJECT_ROOT}/${rel}`, relPath: rel, content: "mine", dirty: false });
    const { press } = showDialog();

    await press("Keep theirs");
    await settled();
    await until(() => openFiles()[0].content === "theirs", "the tab shows the file");
  });

  it("does not replace a file with unsaved changes", async () => {
    const { rel } = await conflictOn("text", "remote");
    openFile({ path: `${PROJECT_ROOT}/${rel}`, relPath: rel, content: "typing", dirty: true });
    const { press, says } = showDialog();

    await press("Keep theirs");
    await says('"intro.tex" has unsaved changes');

    expect(status().conflicts).toHaveLength(1);
    expect(local.text(rel)).toBe("mine");
    expect(openFiles()[0].content).toBe("typing");
  });

  it("does not discard a version that arrived while it was asking", async () => {
    const { rel } = await conflictOn("text", "local");
    const { press, says } = showDialog();
    // The question stays on screen for as long as the user likes; sync goes on.
    spies.ask.mockImplementationOnce(async () => {
      remote.put(rel, "their newest", Date.UTC(2031, 0, 1));
      await until(() => local.text(rel) === "their newest", "the newest version was pulled");
      return true;
    });

    await press("Keep mine");
    await says("changed in the meantime");

    expect(local.text(rel)).toBe("their newest");
    expect(remote.text(rel)).toBe("their newest");
    expect(status().conflicts).toHaveLength(1);

    // Asked again about the version that is there now, it does as told.
    await press("Keep mine");
    await settled();
    await until(() => remote.text(rel) === "mine", "the server has the chosen version");
  });

  it("describes the other conflicts of a file anew after one was resolved", async () => {
    const { rel } = await conflictOn("text", "remote");
    await until(() => remote.text(rel) === "mine", "the first winner was uploaded");
    local.put(rel, "mine 2", Date.UTC(2031, 0, 1));
    remote.put(rel, "theirs 2", OLDER);
    await until(() => status().conflicts.length === 2, "the second conflict was found");
    const { press, says } = showDialog();
    await says("Your version is in place");

    // The first row's copy holds the older server version.
    await press("Keep theirs");
    await until(() => status().conflicts.length === 1, "one conflict was resolved");

    expect(local.text(rel)).toBe("theirs");
    await says("cannot tell which version came from the server");
    expect(document.body.textContent).not.toContain("Your version is in place");
  });

  it("lets you dismiss a conflict whose copy is gone", async () => {
    await conflictOn("text", "local");
    local.delete(local.copies()[0]);
    const { press } = showDialog();

    await press("Dismiss");
    await settled();

    expect(local.text("intro.tex")).toBe("theirs");
  });
});
