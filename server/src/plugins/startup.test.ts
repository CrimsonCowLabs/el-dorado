import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

// startup.ts pulls in the built-in AI tool registry, which these tests don't need.
vi.mock("../llm/aiTools.js", () => ({ aiToolRegistry: {} }));

import { pluginsConfigPath } from "./startup.js";

describe("pluginsConfigPath", () => {
  const repoConfig = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "openterminal.config.json");

  it("defaults to the repo-root openterminal.config.json when OPENTERMINAL_CONFIG is unset or empty", () => {
    expect(pluginsConfigPath({})).toBe(repoConfig);
    expect(pluginsConfigPath({ OPENTERMINAL_CONFIG: "" })).toBe(repoConfig);
  });

  it("uses a set OPENTERMINAL_CONFIG", () => {
    expect(pluginsConfigPath({ OPENTERMINAL_CONFIG: "/etc/openterminal.json" })).toBe("/etc/openterminal.json");
  });
});
