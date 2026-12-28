import { render } from "@solidjs/testing-library";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Everything between the button and the bytes is real: the dialog, the sync
// lifecycle, the engine and the WebDAV provider. Only the disk, the server and
// the native confirm box are replaced.
const spies = vi.hoisted(() => ({ ask: vi.fn(), clearSnapshot: vi.fn(async () => {}) }));

vi.mock("@tauri-apps/plugin-fs", async () => (await import("~/test/memory-fs")).pluginFsMock);
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: spies.ask }));
vi.mock("~/integrations/cloud/webdav/ipc", async () => (await import("~/test/memory-dav")).davIpcMock);
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { memoryFs } = await import("~/test/memory-fs");
  return ipcMock({
    saveSettings: async () => {},
    readProjectTextFile: async (root: string, rel: string) => {
      const text = memoryFs.text(`${root}/${rel}`);
      if (text === null) throw "The system cannot find the file specified. (os error 2)";
      return text;
    },
    writeProjectTextFile: async (root: string, rel: string, content: string) =>
      memoryFs.put(`${root}/${rel}`, content),
    writeSnapshot: async () => {},
    clearSnapshot: spies.clearSnapshot,
    historyRecord: async () => false,
  });
});

import { reconcileOpenFilesWithDisk } from "~/commands/actions";
import { initCloudSync, setCloudPullListener } from "~/integrations/cloud/init";
import { sha256Hex } from "~/lib/hash";
import { pendingToasts } from "~/lib/toast";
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
import {
  openFile,
  openFiles,
  resetTabs,
  setProject,
  updateFileContentByPath,
} from "~/stores/editor-store";
import {
  editorSettings,
  integrationsSettings,
  setEditorSettings,
  setIntegrationsSettings,
  setProjectsRoot,
} from "~/stores/settings-store";

import { absoluteStamp } from "~/lib/time";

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
  setEditorSettings({ ...editorSettings(), autoCompile: false });
  initCloudSync();
  // As `App.tsx` wires it.
  setCloudPullListener((root, rel) => void reconcileOpenFilesWithDisk(root, [rel]));
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:preview");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});

beforeEach(() => {
  resetSync();
  resetTabs();
  spies.ask.mockReset().mockResolvedValue(true);
  spies.clearSnapshot.mockClear();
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

/** Open the file in a tab, the way the editor does. */
async function openTab(rel: string) {
  const content = local.text(rel)!;
  const baseHash = await sha256Hex(content);
  openFile({ path: `${PROJECT_ROOT}/${rel}`, relPath: rel, content, dirty: false, baseHash });
}

/** Type into the only open tab, without a save. */
const type = (content: string) => updateFileContentByPath(openFiles()[0].path, content);

/** The server deletes a file that was edited here. */
async function deletedThereEditedHere({ inTab = false } = {}) {
  const { rel, base, mine } = KINDS.text;
  await openProject(rel, base);
  local.put(rel, Uint8Array.from(mine));
  if (inTab) await openTab(rel);
  remote.delete(rel);
  await until(() => status().conflicts.length === 1, "the conflict was found");
  expect(local.bytes(rel)).toBeNull();
}

function showDialog() {
  const { unmount } = render(() => <ConflictResolverDialog open onOpenChange={() => {}} />);
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  return {
    button,
    unmount,
    async press(label: string) {
      await until(() => button(label)?.disabled === false, `"${label}" is offered`);
      button(label)!.click();
    },
    says: (text: string) =>
      until(() => !!document.body.textContent?.includes(text), `the dialog says "${text}"`),
  };
}

const settled = () => until(() => status().conflicts.length === 0, "the conflict was resolved");

/** What the open tab, the disk and the server hold. */
const everywhere = (rel: string) => ({
  tab: openFiles().map((f) => [f.content, f.dirty ? "unsaved" : "saved", f.diskConflict]),
  disk: local.text(rel),
  server: remote.text(rel),
});
const allHold = (content: string) => ({
  tab: [[content, "saved", undefined]],
  disk: content,
  server: content,
});
const nowhere = { tab: [], disk: null, server: null };

describe("a conflict over a file that is open", () => {
  it("raises one toast when the server deletes the file, not a second one with other advice", async () => {
    const shown = pendingToasts().length;
    await deletedThereEditedHere({ inTab: true });
    await until(() => openFiles()[0].diskConflict === "deleted", "the tab knows");
    expect(pendingToasts().slice(shown).map((t) => t.title)).toEqual([
      'Sync conflict in "intro.tex"',
    ]);
  });

  it("keeps mine after the server deleted the file", async () => {
    await deletedThereEditedHere({ inTab: true });
    const { press } = showDialog();
    await press("Keep mine");
    await until(() => remote.text("intro.tex") !== null, "the file is back on the server");
    expect(everywhere("intro.tex")).toEqual(allHold("mine"));
    expect(status().conflicts).toEqual([]);
  });

  it("keeps the text typed since as well", async () => {
    await deletedThereEditedHere({ inTab: true });
    type("mine, and more");
    const { press, says } = showDialog();
    await says("The open tab also has text that is not saved.");
    await press("Keep mine");
    await until(() => remote.text("intro.tex") === "mine, and more", "all of it was uploaded");
    expect(everywhere("intro.tex")).toEqual(allHold("mine, and more"));
    expect(local.copies()).toEqual([]);
  });

  it("closes the tab when the deletion is accepted", async () => {
    await deletedThereEditedHere({ inTab: true });
    type("mine, and more");
    const { press } = showDialog();
    await press("Keep theirs");
    await settled();
    await until(() => openFiles().length === 0, "the tab is closed");

    expect(spies.ask.mock.calls[0][0]).toContain(
      'The unsaved text in the open tab of "intro.tex" will be lost too.',
    );
    expect(everywhere("intro.tex")).toEqual(nowhere);
    // Or the text would be offered for recovery the next time.
    await until(() => spies.clearSnapshot.mock.calls.length > 0, "the snapshot was removed");
  });

  for (const copyHolds of ["local", "remote"] as const) {
    it(`settles unsaved text on top of mine, copy holding the ${copyHolds} version`, async () => {
      for (const choice of ["mine", "theirs"] as const) {
        const { rel, base, mine, theirs } = KINDS.text;
        await openProject(rel, base);
        local.put(rel, Uint8Array.from(mine), copyHolds === "local" ? OLDER : NEWER);
        await openTab(rel);
        type("mine, and more");
        remote.put(rel, Uint8Array.from(theirs), copyHolds === "local" ? NEWER : OLDER);
        await until(() => status().conflicts.length === 1, "the conflict was found");
        const { press, unmount } = showDialog();

        await press(`Keep ${choice}`);
        await settled();
        const kept = choice === "mine" ? "mine, and more" : "theirs";
        await until(() => remote.text(rel) === kept, `the server has ${choice}`);
        await until(() => !openFiles()[0].dirty, "the tab is saved");

        expect(everywhere(rel)).toEqual(allHold(kept));
        expect(local.copies()).toEqual([]);
        const question = spies.ask.mock.calls.at(-1)![0] as string;
        expect(question.includes("unsaved text")).toBe(choice === "theirs");
        unmount();
        resetTabs();
        setProject(null);
        await until(() => status().conflicts.length === 0, "the engine stopped");
        resetSync();
      }
    });
  }

  it("does not throw away text that was typed after the question was shown", async () => {
    await deletedThereEditedHere({ inTab: true });
    const { press, says } = showDialog();
    spies.ask.mockImplementationOnce(async () => {
      type("typed in between");
      return true;
    });
    await press("Keep theirs");
    await says("changed in the meantime");
    expect(openFiles()[0].content).toBe("typed in between");
    expect(local.copies()).toHaveLength(1);
  });
});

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

  it("shows both versions of an image, which cannot be compared in tabs", async () => {
    const { rel, mine } = await conflictOn("binary", "local");
    const { button } = showDialog();
    await until(() => button("Keep mine") !== undefined, "the choices are shown");

    expect(button("Open both")).toBeUndefined();
    const images = [...document.querySelectorAll("img")].map((img) => [img.src, img.alt]);
    expect(images).toEqual([
      ["blob:preview", `The server's version of ${rel}`],
      ["blob:preview", `Your version of ${rel}`],
    ]);
    // The dates of the two versions, not of the files made from them just now.
    const text = document.body.textContent!;
    expect(text).toContain(`${absoluteStamp(NEWER)} · 8\u00a0B`);
    expect(text).toContain(`${absoluteStamp(OLDER)} · ${mine.length}\u00a0B`);
  });

  it("only offers to dismiss a conflict whose versions became the same", async () => {
    const { rel } = await conflictOn("text", "local");
    local.put(rel, "mine");
    const { press } = showDialog();
    await press("Dismiss");
    await settled();
    expect(local.list()).toEqual([rel]);
    expect(spies.ask).not.toHaveBeenCalled();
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

  it("refuses while the conflict copy itself has unsaved edits", async () => {
    await conflictOn("text", "local");
    const [copy] = local.copies();
    await openTab(copy);
    type("merging in the copy");
    const { press, says } = showDialog();

    await press("Keep theirs");
    await says("has unsaved changes. Save or close it, then try again.");

    expect(local.text(copy)).toBe("mine");
    expect(openFiles()[0].content).toBe("merging in the copy");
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
