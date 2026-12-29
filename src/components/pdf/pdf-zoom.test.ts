import { describe, it, expect } from "vitest";
import { computeFitScale, stepZoom } from "./zoom";

describe("computeFitScale", () => {
  const page = { w: 612, h: 792 }; // US Letter, PDF points

  it("fits width using clientWidth minus padding", () => {
    const s = computeFitScale({ clientWidth: 660, clientHeight: 1000 }, page, "fit-width");
    expect(s).toBeCloseTo((660 - 48) / 612, 5);
  });

  it("fits page using clientHeight minus padding", () => {
    const s = computeFitScale({ clientWidth: 1000, clientHeight: 824 }, page, "fit-page");
    expect(s).toBeCloseTo((824 - 32) / 792, 5);
  });

  it("clamps to the [0.25, 4] range", () => {
    expect(computeFitScale({ clientWidth: 20, clientHeight: 20 }, page, "fit-width")).toBe(0.25);
    expect(computeFitScale({ clientWidth: 100000, clientHeight: 20 }, page, "fit-width")).toBe(4);
  });

  it("degenerate page dims fall back to 1", () => {
    expect(computeFitScale({ clientWidth: 800, clientHeight: 800 }, { w: 0, h: 0 }, "fit-width")).toBe(1);
  });
});

describe("stepZoom", () => {
  it("goes to the next zoom of the list from any zoom", () => {
    expect([stepZoom(69, 1), stepZoom(69, -1)]).toEqual([75, 50]);
    // What fits the width is rarely a whole number.
    expect([stepZoom(99.8, 1), stepZoom(100.2, -1)]).toEqual([125, 75]);
    expect([stepZoom(200, 1), stepZoom(400, 1)]).toEqual([250, 400]);
    expect([stepZoom(50, -1), stepZoom(25, -1)]).toEqual([40, 25]);
    // Back the way it came, also beyond the list.
    expect([stepZoom(400, -1), stepZoom(300, -1), stepZoom(240, -1)]).toEqual([350, 250, 200]);
  });
});
