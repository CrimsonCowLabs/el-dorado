import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

// startup.ts pulls in the built-in AI tool registry, which these tests don't need.
vi.mock("../llm/aiTools.js", () => ({ aiToolRegistry: {} }));

import { pluginsConfigPath } from "./startup.js";

describe("pluginsConfigPath", () => {
  const repoConfig = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "eldorado.config.json");

  it("defaults to the repo-root eldorado.config.json when ELDORADO_CONFIG is unset or empty", () => {
    expect(pluginsConfigPath({})).toBe(repoConfig);
    expect(pluginsConfigPath({ ELDORADO_CONFIG: "" })).toBe(repoConfig);
  });

  it("uses a set ELDORADO_CONFIG", () => {
    expect(pluginsConfigPath({ ELDORADO_CONFIG: "/etc/eldorado.json" })).toBe("/etc/eldorado.json");
  });

  // ADR-0015: a clean break to El Dorado names, with no fallback to the old ones.
  it("ignores the old OPENTERMINAL_CONFIG", () => {
    expect(pluginsConfigPath({ OPENTERMINAL_CONFIG: "/etc/openterminal.json" })).toBe(repoConfig);
  });
});
