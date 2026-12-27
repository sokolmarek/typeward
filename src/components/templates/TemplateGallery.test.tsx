import { cleanup, render, screen, within } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TemplateManifest } from "~/ipc";

const backend = vi.hoisted(() => ({ templates: [] as unknown[] }));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    templatesList: async () => backend.templates as TemplateManifest[],
    saveSettings: async () => {},
  });
});

import { TemplateGallery } from "./TemplateGallery";

const template = (id: string, source: TemplateManifest["source"]) => ({
  id,
  name: id,
  description: "",
  format: "latex",
  rootFile: "main.tex",
  tags: [],
  variables: [],
  source,
});

const open = () =>
  render(() => <TemplateGallery open onOpenChange={() => {}} onCreated={() => {}} />);

afterEach(cleanup);

describe("the template gallery", () => {
  it("lists the user's own templates under Custom", async () => {
    backend.templates = [template("Article", "builtin"), template("My thesis", "custom")];
    open();
    const custom = await screen.findByRole("region", { name: "Custom" });
    expect(within(custom).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "My thesislatex",
    ]);
    const builtin = screen.getByRole("region", { name: "Built in" });
    expect(within(builtin).getByText("Article")).toBeTruthy();
  });

  it("needs no headings while every template is built in", async () => {
    backend.templates = [template("Article", "builtin")];
    open();
    await screen.findByText("Article");
    expect(screen.queryByRole("heading", { name: "Built in" })).toBeNull();
  });
});
