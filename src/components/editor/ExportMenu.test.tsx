import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";
import type { AnnotationInput } from "~/ipc";
import type { CommentThread } from "~/lib/reviews/types";

const io = vi.hoisted(() => ({
  sent: [] as { format: string; annotations: unknown[] }[],
  written: [] as string[],
  threads: [] as unknown[],
  picked: null as string | null,
  success: [] as string[],
}));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    readProjectTextFile: async () => "= Intro\n\nSome text here.\n",
    exportPdfAnnotated: async (project, _pdf, annotations) => {
      io.sent.push({ format: project.format, annotations });
      return { path: "/A/.typeward/build/annotated.pdf", annotated: 1, skipped: [] };
    },
  });
});
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: async () => io.picked }));
vi.mock("@tauri-apps/plugin-fs", () => ({
  readFile: async () => new Uint8Array([1]),
  writeFile: async (dest: string) => void io.written.push(dest),
}));
vi.mock("~/lib/toast", () => ({
  notifyInfo: () => {},
  notifySuccess: (title: string) => void io.success.push(title),
}));
vi.mock("~/stores/review-store", () => ({ allThreads: () => io.threads }));

import { ExportMenu } from "./ExportMenu";
import { setProject } from "~/stores/editor-store";

const typstProject: Project = {
  rootPath: "/A",
  rootFile: "main.typ",
  format: "typst",
  name: "A",
};

const thread: CommentThread = {
  id: "t1",
  fileRelPath: "main.typ",
  fromOffset: 9,
  toOffset: 13,
  anchorText: "Some",
  status: "open",
  createdAt: "2026-01-01T00:00:00Z",
  comments: [{ id: "c1", author: "Eva", body: "Why?", createdAt: "2026-01-01T00:00:00Z" }],
};

const openMenu = (pdfPath: string | null) => {
  const view = render(() => <ExportMenu pdfPath={pdfPath} />);
  fireEvent.click(view.getByRole("button", { name: "Export" }));
  return view.getByRole("menuitem", { name: /PDF \+ annotations/ }) as HTMLButtonElement;
};

beforeEach(() => {
  io.sent = [];
  io.written = [];
  io.threads = [thread];
  io.picked = "/out/a.pdf";
  io.success = [];
  setProject(typstProject);
});

describe("PDF + annotations", () => {
  it("exports the comments of a Typst project with their source lines", async () => {
    const row = openMenu("/A/main.pdf");
    expect(row.textContent).toContain("Highlight 1 open comment in the PDF");
    fireEvent.click(row);
    await waitFor(() => expect(io.success).toEqual(["1 comment placed"]));
    expect(io.written).toEqual(["/out/a.pdf"]);
    expect(io.sent[0].format).toBe("typst");
    const sent = io.sent[0].annotations as AnnotationInput[];
    expect(sent.map((a) => [a.file, a.line, a.body])).toEqual([["main.typ", 3, "Eva: Why?"]]);
  });

  it("reports nothing when no place was picked", async () => {
    io.picked = null;
    const row = openMenu("/A/main.pdf");
    fireEvent.click(row);
    await waitFor(() => expect(io.sent).toHaveLength(1));
    await waitFor(() => expect(row.disabled).toBe(false));
    expect(io.success).toEqual([]);
  });

  it("names what is missing", () => {
    expect(openMenu(null).textContent).toContain("Compile first");
    io.threads = [];
    const row = openMenu("/A/main.pdf");
    expect(row.disabled).toBe(true);
    expect(row.textContent).toContain("No open comments to place");
  });
});
