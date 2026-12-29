import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { describe, expect, it } from "vitest";
import { DiffView } from "./DiffView";

const LONG = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`);
const withLine30 = (text: string) =>
  LONG.map((line, i) => (i === 29 ? text : line)).join("\n");

const show = (before: string, after: string) =>
  render(() => (
    <DiffView before={before} after={after} removedLabel="Removed" addedLabel="Added" />
  ));
const comparison = () => screen.getByRole("region", { name: "Comparison" });

describe("the comparison of two texts", () => {
  it("marks what each side has alone and folds the rest away", async () => {
    show(withLine30("The old claim."), withLine30("A completely different sentence!"));
    await waitFor(() => expect(comparison().querySelector(".cm-editor")).toBeTruthy());
    expect(comparison().querySelector(".cm-deletedChunk")?.textContent).toContain(
      "The old claim.",
    );
    expect(comparison().querySelector(".cm-changedLine")?.textContent).toContain(
      "A completely different sentence!",
    );
    expect(comparison().querySelector(".cm-collapsedLines")).toBeTruthy();
    expect(comparison().textContent).not.toContain("line 5");

    fireEvent.click(screen.getByLabelText("Show the whole file"));
    await waitFor(() => expect(comparison().textContent).toContain("line 5"));
    expect(comparison().querySelector(".cm-collapsedLines")).toBeNull();
  });

  it("explains only the marks it uses for a text that is new", () => {
    show("", "one\ntwo\n");
    expect(screen.getByText("Added")).toBeTruthy();
    expect(screen.queryByText("Removed")).toBeNull();
    expect(screen.queryByLabelText("Show the whole file")).toBeNull();
  });

  it("does not call every line changed when only the line endings are", () => {
    show("one\r\ntwo\r\n", "one\ntwo\n");
    expect(screen.getByText(/Only the line endings differ/)).toBeTruthy();
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("compares words, not line endings", async () => {
    show("one\r\ntwo\r\nthree", "one\ntwo\nfour, and much more");
    await waitFor(() => expect(comparison().querySelector(".cm-editor")).toBeTruthy());
    expect(comparison().querySelectorAll(".cm-changedLine")).toHaveLength(1);
    expect(comparison().querySelector(".cm-deletedChunk")?.textContent).toBe("three");
  });
});
