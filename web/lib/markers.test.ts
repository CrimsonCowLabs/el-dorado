import { describe, expect, it } from "vitest";
import { markerPath, withMarkerSet } from "./markers";

describe("markerPath", () => {
  it("names the marker in the path", () => {
    expect(markerPath("setup.completedAt")).toBe("/api/markers/setup.completedAt");
  });
});

describe("withMarkerSet", () => {
  it("sets the marker and keeps the others", () => {
    const before = { markers: { "setup.completedAt": null, "tour.completedAt": "2026-01-01T00:00:00.000Z" } };
    expect(withMarkerSet(before, "setup.completedAt", "2026-02-02T00:00:00.000Z")).toEqual({
      markers: { "setup.completedAt": "2026-02-02T00:00:00.000Z", "tour.completedAt": "2026-01-01T00:00:00.000Z" },
    });
  });

  it("keeps a marker's first time, as the server does", () => {
    const before = { markers: { "setup.completedAt": "2026-01-01T00:00:00.000Z" } };
    expect(withMarkerSet(before, "setup.completedAt", "2026-02-02T00:00:00.000Z").markers["setup.completedAt"]).toBe(
      "2026-01-01T00:00:00.000Z"
    );
  });

  it("works before the markers have loaded", () => {
    expect(withMarkerSet(undefined, "setup.completedAt", "t")).toEqual({ markers: { "setup.completedAt": "t" } });
  });
});
