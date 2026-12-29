import { expect, it } from "vitest";
import { isHiddenInTree } from "./file-kinds";

it("hides what a compile leaves, and nothing that someone may look for", () => {
  const hidden = [".git", ".typeward", "main.aux", "main.blg", "main.run.xml", "main.synctex.gz", "Talk.NAV"];
  const shown = ["main.tex", "main.pdf", "main.bbl", "refs.bib", "data.xml", "archive.gz", "notes.txt", "log"];
  expect([...hidden, ...shown].filter(isHiddenInTree)).toEqual(hidden);
});
