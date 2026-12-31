import { describe, expect, it } from "vitest";
import { tpoDetail } from "./chartTpoLayer";

describe("how much of a TPO day is drawn", () => {
  it("draws letters where they can be read, blocks when zoomed out, and nothing when the day is too narrow", () => {
    expect(tpoDetail(12, 10, 13)).toBe("letters");
    expect(tpoDetail(6, 10, 13)).toBe("blocks");
    expect(tpoDetail(12, 4, 13)).toBe("blocks");
    expect(tpoDetail(0.5, 4, 13)).toBe("blocks");
    expect(tpoDetail(0.2, 4, 13)).toBe("none");
  });
});
