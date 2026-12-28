import { beforeEach, expect, it, vi } from "vitest";

vi.mock("~/ipc", async () =>
  (await import("~/test/ipc-mock")).ipcMock({
    gitAvailable: () => true,
    isDesktop: () => true,
    saveSettings: async () => {},
  }),
);

import { AI_ACTIONS } from "~/integrations/ai/actions";
import { bootCoreCommands } from "./boot";
import { commandCatalog } from "./catalog";
import { _resetForTests } from "./registry";

beforeEach(() => {
  _resetForTests();
  bootCoreCommands();
});

/** Words that have their capitals anywhere. */
const NAMES = /^(AI|BibTeX|DOI|HTML|LaTeX|Markdown|PDF|TODO|Typst|Word|arXiv)$/;

it("writes every title like a sentence", () => {
  const titles = [...commandCatalog(), ...AI_ACTIONS].map((c) => c.title);
  const wrong = titles.filter((title) => {
    const [first, ...rest] = title.replace(/\(.*\)/, "").split(/[\s/]+/);
    return !/^[A-Z]/.test(first) || rest.some((w) => /[A-Z]/.test(w) && !NAMES.test(w));
  });
  expect(wrong).toEqual([]);
});

it("comes with no two commands on the same keys or with the same name", () => {
  const twice = (values: (string | undefined)[]) =>
    values.filter((v, i) => v !== undefined && values.indexOf(v) !== i);
  expect(twice(commandCatalog().map((c) => c.shortcut))).toEqual([]);
  expect(twice(commandCatalog().map((c) => c.title))).toEqual([]);
});
