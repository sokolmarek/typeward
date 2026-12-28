import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { readFileSync, readdirSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TemplateManifest } from "~/ipc";

const backend = vi.hoisted(() => ({
  templates: [] as unknown[],
  made: [] as unknown[][],
}));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    templatesList: async () => backend.templates as TemplateManifest[],
    templateInstantiate: async (...args) => {
      backend.made.push(args);
      return { rootPath: "/p", rootFile: "main.tex", format: "latex", name: "P" };
    },
    saveSettings: async () => {},
  });
});

import { setProjectsRoot } from "~/stores/settings-store";
import { TemplateGallery } from "./TemplateGallery";
import { BUILTIN_TEMPLATES, TEMPLATE_TAGS } from "./builtin-templates";

const template = (id: string, source: TemplateManifest["source"]) => ({
  id,
  name: id,
  description: "",
  format: "latex",
  rootFile: "main.tex",
  language: false,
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

  it("asks for the language only where the template has a place for it", async () => {
    setProjectsRoot("/projects");
    backend.made = [];
    const asking = { ...template("Report", "builtin"), language: true };
    backend.templates = [asking, template("Sample", "builtin")];
    open();
    fireEvent.click(await screen.findByText("Report"));
    expect(screen.getByText("Document language")).toBeTruthy();
    fireEvent.click(screen.getByText("Create"));
    await waitFor(() => expect(backend.made).toHaveLength(1));
    // The language of the test's system.
    expect(backend.made[0][4]).toBe("en");

    cleanup();
    open();
    fireEvent.click(await screen.findByText("Sample"));
    expect(screen.queryByText("Document language")).toBeNull();
    fireEvent.click(screen.getByText("Create"));
    await waitFor(() => expect(backend.made).toHaveLength(2));
    expect(backend.made[1][4]).toBeUndefined();
  });

  it("has a translation for what the shipped templates say", () => {
    const root = "src-tauri/resources/templates";
    const files = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith("template.json"))
      .map(
        (file) =>
          JSON.parse(readFileSync(`${root}/${file}`, "utf8")) as Omit<TemplateManifest, "variables"> &
            Partial<TemplateManifest>,
      );
    const texts = files.map(({ id, name, description, variables = [] }) => [
      `builtin:${id}`,
      {
        name,
        description,
        ...(variables.length > 0 && {
          labels: Object.fromEntries(variables.map((v) => [v.key, v.label])),
        }),
      },
    ]);
    expect(BUILTIN_TEMPLATES).toEqual(Object.fromEntries(texts));
    const names = ["beamer", "ieee", "typst"];
    const tags = new Set(files.flatMap((file) => file.tags).filter((tag) => !names.includes(tag)));
    expect(Object.keys(TEMPLATE_TAGS).sort()).toEqual([...tags].sort());
  });
});
