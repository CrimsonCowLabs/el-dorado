import { describe, expect, it } from "vitest";
import { apiListenAddress, envNumber, envString, webOrigin } from "./env.js";

describe("envString", () => {
  it("returns a set value unchanged", () => {
    expect(envString("FOO", { FOO: "bar" })).toBe("bar");
    expect(envString("FOO", { FOO: " bar " })).toBe(" bar ");
  });

  it("treats an empty value as unset", () => {
    expect(envString("FOO", { FOO: "" })).toBeUndefined();
    expect(envString("FOO", {})).toBeUndefined();
  });
});

describe("envNumber", () => {
  it("parses a set numeric value, zero included", () => {
    expect(envNumber("N", 5, { N: "12" })).toBe(12);
    expect(envNumber("N", 5, { N: "0" })).toBe(0);
    expect(envNumber("N", 5, { N: "2.5" })).toBe(2.5);
  });

  it("falls back to the default when unset, empty, blank or non-numeric", () => {
    expect(envNumber("N", 5, {})).toBe(5);
    expect(envNumber("N", 5, { N: "" })).toBe(5);
    expect(envNumber("N", 5, { N: "   " })).toBe(5);
    expect(envNumber("N", 5, { N: "abc" })).toBe(5);
    expect(envNumber("N", 5, { N: "Infinity" })).toBe(5);
  });
});

describe("apiListenAddress", () => {
  it("defaults to 127.0.0.1:4000", () => {
    expect(apiListenAddress({})).toEqual({ host: "127.0.0.1", port: 4000 });
  });

  it("keeps the localhost-only default when API_HOST and API_PORT are empty", () => {
    // An empty API_HOST must never reach app.listen: Node binds "" to every interface.
    expect(apiListenAddress({ API_HOST: "", API_PORT: "" })).toEqual({ host: "127.0.0.1", port: 4000 });
  });

  it("uses set values", () => {
    expect(apiListenAddress({ API_HOST: "0.0.0.0", API_PORT: "8080" })).toEqual({ host: "0.0.0.0", port: 8080 });
  });

  it("falls back to the default port for a non-numeric API_PORT", () => {
    expect(apiListenAddress({ API_PORT: "http" }).port).toBe(4000);
  });
});

describe("webOrigin", () => {
  it("defaults to http://localhost:3000 when unset or empty", () => {
    expect(webOrigin({})).toBe("http://localhost:3000");
    expect(webOrigin({ WEB_ORIGIN: "" })).toBe("http://localhost:3000");
  });

  it("uses a set value", () => {
    expect(webOrigin({ WEB_ORIGIN: "https://terminal.example.com" })).toBe("https://terminal.example.com");
  });
});
