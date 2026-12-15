import { describe, expect, it } from "vitest";
import { nextMenuIndex } from "./menuKeys";

describe("nextMenuIndex, the user menu's arrow keys", () => {
  it("moves down and up, wrapping at either end", () => {
    expect(nextMenuIndex("ArrowDown", 0, 4)).toBe(1);
    expect(nextMenuIndex("ArrowDown", 3, 4)).toBe(0);
    expect(nextMenuIndex("ArrowUp", 0, 4)).toBe(3);
    expect(nextMenuIndex("ArrowUp", 2, 4)).toBe(1);
  });

  it("goes to the first or last item on Home and End, and from nowhere on an arrow", () => {
    expect(nextMenuIndex("Home", 2, 4)).toBe(0);
    expect(nextMenuIndex("End", 0, 4)).toBe(3);
    expect(nextMenuIndex("ArrowDown", -1, 4)).toBe(0);
    expect(nextMenuIndex("ArrowUp", -1, 4)).toBe(3);
  });

  it("ignores other keys", () => {
    expect(nextMenuIndex("a", 1, 4)).toBeNull();
  });
});
