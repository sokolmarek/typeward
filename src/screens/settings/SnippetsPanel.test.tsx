import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { beforeEach, expect, it, vi } from "vitest";
import type { Snippet } from "~/ipc";

const disk = vi.hoisted(() => ({
  snippets: [] as Snippet[],
  problems: [] as string[],
  unreadable: "",
  refuse: "",
}));
vi.mock("~/integrations/cloud/init", () => ({ notifyLocalPathsChanged: () => {} }));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    saveSettings: async () => undefined,
    snippetsLoad: async () => {
      if (disk.unreadable) throw disk.unreadable;
      return { snippets: disk.snippets, problems: disk.problems };
    },
    snippetsSave: async (snippets) => {
      if (disk.refuse) throw disk.refuse;
      return (disk.snippets = snippets);
    },
  });
});

import { pendingToasts } from "~/lib/toast";
import { loadSnippets } from "~/stores/snippet-store";
import { setShortcutOverrides, shortcutOverrides } from "~/stores/shortcut-store";
import { SnippetsPanel } from "./SnippetsPanel";

const mine: Snippet = {
  id: "a", name: "Greeting", trigger: "hey", body: "Dear ${1:name},\n${0}", format: "any",
};

beforeEach(async () => {
  Object.assign(disk, { snippets: [mine], problems: [], unreadable: "", refuse: "" });
  await loadSnippets();
  render(() => <SnippetsPanel />);
});

const dialog = () => within(screen.getByRole("dialog"));
const fill = (label: string | RegExp, value: string) =>
  fireEvent.input(dialog().getByLabelText(label), { target: { value } });
const save = () => fireEvent.click(dialog().getByRole("button", { name: "Save" }));

it("adds a snippet with the marks its buttons put in", async () => {
  fireEvent.click(screen.getByRole("button", { name: "New snippet" }));
  expect(dialog().getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
  fill("Name", "Keyword");
  fill(/^Trigger/, "k w");
  fill("Text", "\\kw");
  expect(dialog().getByText("A trigger has no spaces.")).toBeTruthy();
  expect(dialog().getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
  fill(/^Trigger/, "kwd");
  const text = dialog().getByLabelText("Text") as HTMLTextAreaElement;
  text.setSelectionRange(3, 3);
  fireEvent.click(dialog().getByRole("button", { name: "Place to fill in" }));
  fireEvent.click(dialog().getByRole("button", { name: "Selected text" }));
  fireEvent.click(dialog().getByRole("button", { name: "Place to fill in" }));
  fireEvent.click(dialog().getByRole("radio", { name: "Typst" }));
  save();
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(disk.snippets[1]).toMatchObject({
    name: "Keyword", trigger: "kwd", body: "\\kw${1:text}${selection}${2:text}", format: "typst",
  });
  screen.getByRole("button", { name: "Edit Keyword" });
});

it("edits in place, and keeps the dialog open when that fails", async () => {
  fireEvent.click(screen.getByRole("button", { name: "Edit Greeting" }));
  fill("Name", "Salutation");
  disk.refuse = "disk full";
  save();
  await vi.waitFor(() => dialog().getByText(/disk full/));
  disk.refuse = "";
  save();
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(disk.snippets).toEqual([{ ...mine, name: "Salutation" }]);
});

it("copies a built-in snippet as a start, and says what it replaces", async () => {
  fireEvent.click(screen.getByRole("button", { name: "Copy Theorem for LaTeX" }));
  fill(/^Trigger/, "hey");
  dialog().getByText(/Greeting has this trigger too/);
  fill(/^Trigger/, "thm");
  save();
  await vi.waitFor(() => expect(disk.snippets).toHaveLength(2));
  expect(disk.snippets[1]).toMatchObject({ name: "Theorem", trigger: "thm", format: "latex" });
  expect(disk.snippets[1].id).not.toBe("latex-theorem");
});

it("deletes with a way back, the shortcut included", async () => {
  setShortcutOverrides({ "snippet.a": "Mod+Alt+H" });
  fireEvent.click(screen.getByRole("button", { name: "Delete Greeting" }));
  await vi.waitFor(() => expect(disk.snippets).toEqual([]));
  expect(shortcutOverrides()).toEqual({});
  pendingToasts().at(-1)!.actions![0].run();
  await vi.waitFor(() => expect(disk.snippets).toEqual([mine]));
  await vi.waitFor(() => expect(shortcutOverrides()).toEqual({ "snippet.a": "Mod+Alt+H" }));
});

it("says that a copy of a damaged file is kept only when there is one", async () => {
  disk.problems = ['"Script": unknown field `run`.'];
  await loadSnippets();
  screen.getByText(/unknown field/);
  screen.getByText(/snippets\.json\.corrupt/);
  disk.unreadable = "access denied";
  await loadSnippets();
  screen.getByText("access denied");
  expect(screen.queryByText(/snippets\.json\.corrupt/)).toBeNull();
});

it("filters both lists by name, trigger and text", () => {
  fireEvent.input(screen.getByLabelText("Filter snippets"), { target: { value: "pmatrix" } });
  expect(screen.queryByText("Greeting")).toBeNull();
  screen.getByRole("button", { name: "Copy Matrix for LaTeX" });
  expect(screen.queryByRole("button", { name: "Copy Matrix for Typst" })).toBeNull();
});
