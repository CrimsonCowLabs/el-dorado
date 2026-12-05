import { describe, expect, it } from "vitest";
import { apiKeyFilePath, apiUrl, envString } from "./env";

describe("envString", () => {
  it("returns a set value unchanged", () => {
    expect(envString("FOO", { FOO: "bar" })).toBe("bar");
  });

  it("treats an empty value as unset", () => {
    expect(envString("FOO", { FOO: "" })).toBeUndefined();
    expect(envString("FOO", {})).toBeUndefined();
  });
});

describe("apiUrl", () => {
  it("defaults to http://localhost:4000 when API_URL is unset or empty", () => {
    expect(apiUrl({})).toBe("http://localhost:4000");
    expect(apiUrl({ API_URL: "" })).toBe("http://localhost:4000");
  });

  it("uses a set API_URL", () => {
    expect(apiUrl({ API_URL: "http://api:4000" })).toBe("http://api:4000");
  });
});

describe("apiKeyFilePath", () => {
  it("defaults to ../data/.api-key from the working directory when API_KEY_FILE is unset or empty", () => {
    expect(apiKeyFilePath({}, "/repo/web")).toBe("/repo/data/.api-key");
    expect(apiKeyFilePath({ API_KEY_FILE: "" }, "/repo/web")).toBe("/repo/data/.api-key");
  });

  it("uses a set API_KEY_FILE", () => {
    expect(apiKeyFilePath({ API_KEY_FILE: "/data/.api-key" }, "/repo/web")).toBe("/data/.api-key");
  });
});
