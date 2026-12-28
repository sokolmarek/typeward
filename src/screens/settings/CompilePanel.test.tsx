import { cleanup, render } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computerWith } from "~/test/engine-probe";
import { ipcMock } from "~/test/ipc-mock";

const h = vi.hoisted(() => ({ tools: {} as Record<string, string | null> }));
vi.mock("~/ipc", () =>
  ipcMock({
    detectTex: async () => computerWith(h.tools),
    saveSettings: async () => undefined,
  }),
);

const { CompilePanel } = await import("./CompilePanel");

afterEach(cleanup);

describe("the line under the LaTeX engine", () => {
  it.each([
    [{ latexmk: "4.86", pdflatex: "4.27" }, "latexmk 4.86 · pdflatex found"],
    [
      { latexmk: null, pdflatex: "4.27" },
      "latexmk does not run without Perl, so Typeward repeats the engine itself · pdflatex found",
    ],
    [{ xelatex: "4.17" }, "latexmk is missing, so Typeward repeats the engine itself"],
    [{ latexmk: "4.86" }, "latexmk found but no TeX engine. Install a TeX distribution or switch to Tectonic"],
  ])("says what compiles with %o", async (tools, line) => {
    h.tools = tools;
    const { findByText } = render(() => <CompilePanel />);
    expect((await findByText(/latexmk/, { selector: "span" })).textContent).toBe(line);
  });
});
