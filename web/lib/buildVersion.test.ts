import { describe, expect, it } from "vitest";
import { compareBuilds, shortSha, webBuild } from "./buildVersion";

describe("webBuild", () => {
  it("reads the SHA and build time inlined at build time", () => {
    expect(
      webBuild({ NEXT_PUBLIC_BUILD_SHA: "abc1234def", NEXT_PUBLIC_BUILD_TIME: "2026-12-03T10:00:00Z" })
    ).toEqual({ sha: "abc1234def", builtAt: "2026-12-03T10:00:00Z" });
  });

  it("falls back to dev outside a Docker build", () => {
    expect(webBuild({})).toEqual({ sha: "dev", builtAt: null });
    expect(webBuild({ NEXT_PUBLIC_BUILD_SHA: "", NEXT_PUBLIC_BUILD_TIME: "" })).toEqual({ sha: "dev", builtAt: null });
  });
});

describe("shortSha", () => {
  it("shortens a commit SHA to 7 characters and leaves dev alone", () => {
    expect(shortSha("0123456789abcdef0123456789abcdef01234567")).toBe("0123456");
    expect(shortSha("dev")).toBe("dev");
  });
});

describe("compareBuilds", () => {
  const web = { sha: "0123456789abcdef", builtAt: "2026-12-03T10:00:00Z" };

  it("is not a mismatch when the API's SHA is the same", () => {
    const c = compareBuilds(web, { sha: "0123456789abcdef", builtAt: "2026-12-03T10:01:00Z" });
    expect(c.mismatch).toBe(false);
    expect(c.label).toBe("0123456");
  });

  it("flags a mismatch and names both SHAs", () => {
    const c = compareBuilds(web, { sha: "fedcba9876543210", builtAt: "2026-12-01T09:00:00Z" });
    expect(c.mismatch).toBe(true);
    expect(c.label).toBe("web 0123456 ≠ api fedcba9");
    expect(c.title).toContain("2026-12-01T09:00:00Z");
    expect(c.title).toContain("2026-12-03T10:00:00Z");
  });

  it("treats a full and a short form of the same SHA as a match", () => {
    expect(compareBuilds(web, { sha: "0123456", builtAt: null }).mismatch).toBe(false);
  });

  it("does not flag anything until the API has answered", () => {
    const c = compareBuilds(web, undefined);
    expect(c.mismatch).toBe(false);
    expect(c.label).toBe("0123456");
    expect(c.title).toContain("api unknown");
  });

  it("does not flag a plain dev run of both", () => {
    const dev = { sha: "dev", builtAt: null };
    expect(compareBuilds(dev, dev)).toMatchObject({ mismatch: false, label: "dev" });
  });
});
