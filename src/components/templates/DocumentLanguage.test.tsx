import { cleanup, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import type { ProjectFormat } from "~/adapters/types";
import { DocumentLanguage, createDocumentLanguage } from "./DocumentLanguage";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("keeps the wanted language while a format without it is chosen", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("ja-JP");
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["ja-JP"]);
  const [format, setFormat] = createSignal<ProjectFormat>("typst");
  const choice = createDocumentLanguage(format);
  render(() => <DocumentLanguage choice={choice} />);
  expect(choice.language()).toBe("ja");
  setFormat("latex");
  await Promise.resolve();
  expect(choice.language()).toBe("en");
  screen.getByText("Japanese can be set up in Typst projects only.");
  setFormat("typst");
  await Promise.resolve();
  expect(choice.language()).toBe("ja");
});
