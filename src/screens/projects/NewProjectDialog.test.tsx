import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const made = vi.hoisted(() => [] as unknown[]);
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    saveSettings: async () => {},
    gitAvailable: () => false,
    createProject: async (params) => {
      made.push(params);
      return { rootPath: "/p", rootFile: "main.tex", format: params.format, name: params.name };
    },
  });
});

import { NewProjectDialog } from "./NewProjectDialog";

const system = vi.spyOn(navigator, "language", "get");

beforeEach(() => {
  made.length = 0;
});
afterEach(cleanup);

function open(language: string) {
  system.mockReturnValue(language);
  render(() => <NewProjectDialog open onClose={() => {}} onCreated={() => {}} />);
  fireEvent.input(screen.getByPlaceholderText("My thesis"), { target: { value: "Notes" } });
}
const chosen = () => screen.getByRole("button", { name: /Document language/ }).textContent;
const create = async () => {
  fireEvent.click(screen.getByText("Create"));
  await waitFor(() => expect(made).toHaveLength(1));
  return made[0];
};

describe("the language of a new project", () => {
  it("is the one of the system until another is chosen", async () => {
    open("cs-CZ");
    expect(chosen()).toContain("Czech");
    expect(await create()).toMatchObject({ name: "Notes", format: "latex", language: "cs" });
  });

  it("is English in LaTeX when only Typst can have it, and says so", async () => {
    open("ja-JP");
    expect(chosen()).toContain("English");
    expect(screen.getByText("Japanese can be set up in Typst projects only.")).toBeTruthy();

    fireEvent.click(screen.getByLabelText(/^Typst/));
    expect(chosen()).toContain("Japanese");
    expect(screen.queryByText(/in Typst projects only/)).toBeNull();
    expect(await create()).toMatchObject({ format: "typst", language: "ja" });
  });
});
