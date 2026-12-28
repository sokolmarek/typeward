import { expect, it } from "vitest";
import { type Situation, barFace, isWriting } from "./bar-face";

const REST: Situation = {
  view: "split",
  finding: false,
  tools: null,
  selecting: false,
  keyboard: false,
};
const face = (now: Partial<Situation>) => barFace({ ...REST, ...now });

it("shows the open files while nothing else goes on", () => {
  expect(face({})).toBe("rest");
  expect(face({ view: "editor" })).toBe("rest");
});

it("has symbols above the keyboard, and what a selection needs before them", () => {
  expect(face({ keyboard: true })).toBe("keys");
  expect(face({ keyboard: true, selecting: true })).toBe("selection");
  expect(face({ keyboard: true, selecting: true, tools: "format" })).toBe("tools");
});

it("keeps a search over everything, because its matches are selected", () => {
  expect(face({ finding: true, selecting: true, keyboard: true, tools: "symbols" })).toBe("find");
  expect(face({ finding: true, view: "preview" })).toBe("find");
});

it("has no text tools for the PDF alone", () => {
  expect(face({ view: "preview", selecting: true, tools: "symbols" })).toBe("pdf");
});

it("counts as writing whatever has something to close", () => {
  expect(isWriting("rest")).toBe(false);
  expect(isWriting("pdf")).toBe(false);
  expect((["find", "tools", "selection", "keys"] as const).every(isWriting)).toBe(true);
});
