import { expect, it } from "vitest";
import { MIN_PANE, arrange, clampShare } from "./arrange";

const SHARE = { beside: 0.6, below: 0.45 };
const FLAT = { width: 1440, height: 800 };
const UPRIGHT = { width: 900, height: 1340 };

it("puts the text beside the PDF, or below it on an upright tablet", () => {
  expect(arrange("split", FLAT, FLAT, SHARE)).toEqual({
    sideBySide: true,
    text: true,
    pdf: true,
    textSize: 864,
  });
  expect(arrange("split", UPRIGHT, UPRIGHT, SHARE)).toEqual({
    sideBySide: false,
    text: true,
    pdf: true,
    textSize: 603,
  });
});

it("shows one of them alone in both directions", () => {
  for (const size of [FLAT, UPRIGHT]) {
    expect(arrange("editor", size, size, SHARE)).toMatchObject({ text: true, pdf: false });
    expect(arrange("preview", size, size, SHARE)).toMatchObject({ text: false, pdf: true });
  }
});

it("does not turn when the keyboard makes an upright window wider than high", () => {
  expect(arrange("split", { width: 900, height: 800 }, UPRIGHT, SHARE).sideBySide).toBe(false);
});

it("takes the room for the keyboard from the PDF first", () => {
  const typing = arrange("split", { width: 900, height: 900 }, UPRIGHT, SHARE);
  expect(typing).toMatchObject({ pdf: true, textSize: 540 });
});

it("leaves the PDF out when there is no room for both", () => {
  const small = { width: 720, height: 2 * MIN_PANE - 1 };
  expect(arrange("split", small, { width: 720, height: 800 }, SHARE)).toMatchObject({
    text: true,
    pdf: false,
  });
});

it("keeps both panes at a usable size", () => {
  const tall = arrange("split", UPRIGHT, UPRIGHT, { ...SHARE, below: 0.99 });
  expect(UPRIGHT.height - tall.textSize).toBe(MIN_PANE);
  expect(clampShare(0.01)).toBe(0.25);
  expect(clampShare(0.99)).toBe(0.75);
  expect(clampShare(0.51234)).toBe(0.512);
});
