import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { readBuildInfo, versionHandler } from "./buildInfo.js";

let tmpDir: string;
let file: string;

beforeAll(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "openterminal-buildinfo-test-"));
  file = join(tmpDir, "build-info.json");
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

describe("readBuildInfo", () => {
  it("reads the SHA and build time baked into the image", () => {
    writeFileSync(file, JSON.stringify({ sha: "abc1234def", builtAt: "2026-12-03T10:00:00Z" }));
    expect(readBuildInfo({}, file)).toEqual({ sha: "abc1234def", builtAt: "2026-12-03T10:00:00Z" });
  });

  it("prefers GIT_SHA/BUILD_TIME from the environment over the file", () => {
    writeFileSync(file, JSON.stringify({ sha: "abc1234def", builtAt: "2026-12-03T10:00:00Z" }));
    expect(readBuildInfo({ GIT_SHA: "fedcba9", BUILD_TIME: "2026-12-04T00:00:00Z" }, file)).toEqual({
      sha: "fedcba9",
      builtAt: "2026-12-04T00:00:00Z",
    });
  });

  it("falls back to dev with no build time when nothing was baked in", () => {
    expect(readBuildInfo({}, join(tmpDir, "missing.json"))).toEqual({ sha: "dev", builtAt: null });
  });

  it("falls back to dev when the file is unreadable or has the wrong shape", () => {
    writeFileSync(file, "not json");
    expect(readBuildInfo({}, file)).toEqual({ sha: "dev", builtAt: null });
    writeFileSync(file, JSON.stringify({ sha: 42, builtAt: "" }));
    expect(readBuildInfo({}, file)).toEqual({ sha: "dev", builtAt: null });
  });
});

describe("GET /api/version", () => {
  it("returns the build info", () => {
    const res = { json: vi.fn() } as unknown as Response;
    versionHandler({ sha: "abc1234def", builtAt: "2026-12-03T10:00:00Z" })({} as Request, res);
    expect(res.json).toHaveBeenCalledWith({ sha: "abc1234def", builtAt: "2026-12-03T10:00:00Z" });
  });
});
