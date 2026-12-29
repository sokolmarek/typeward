import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import { createUserResize } from "./user-resize";

describe("createUserResize", () => {
  it("is active only while the handle is held or a key moves it", () => {
    createRoot((dispose) => {
      const resize = createUserResize();
      expect(resize.active()).toBe(false);
      resize.handle.onPointerDown();
      expect(resize.active()).toBe(true);
      window.dispatchEvent(new Event("pointerup"));
      expect(resize.active()).toBe(false);
      resize.handle.onKeyDown();
      expect(resize.active()).toBe(true);
      resize.handle.onKeyUp();
      expect(resize.active()).toBe(false);
      dispose();
    });
  });
});
