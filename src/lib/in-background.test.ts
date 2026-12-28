import { beforeEach, describe, expect, it, vi } from "vitest";

import { inBackground } from "~/lib/in-background";
import { pendingToasts } from "~/lib/toast";

let earlier = 0;
const shown = () =>
  pendingToasts()
    .slice(earlier)
    .map((t) => [t.kind, t.title, t.description]);
const settled = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  earlier = pendingToasts().length;
});

describe("inBackground", () => {
  it("shows a failure that the work did not handle", async () => {
    inBackground(Promise.reject("disk full"));
    inBackground(async () => {
      throw new Error("no such project");
    }, "Couldn't change the deadline");
    await settled();
    expect(shown()).toEqual([
      ["error", "Something went wrong", "disk full"],
      ["error", "Couldn't change the deadline", "no such project"],
    ]);
  });

  it("says nothing when the work succeeds or there is none", async () => {
    inBackground(Promise.resolve(false));
    inBackground(undefined);
    inBackground(() => null);
    await settled();
    expect(shown()).toEqual([]);
  });
});
