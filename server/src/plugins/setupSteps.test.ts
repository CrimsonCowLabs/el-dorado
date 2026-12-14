import { describe, expect, it } from "vitest";
import { definePluginSetting, type PluginSetting } from "./settings.js";
import { checkSetupSteps, defineSetupSteps, isSetupStepDone, type SetupStep } from "./setupSteps.js";

// Setup steps (Plugin API 2.4.0, #42): the checks the loader makes on what a Plugin passed to
// registerSetupSteps, and when a step counts as done.

const SETTINGS: PluginSetting[] = [
  definePluginSetting({ key: "env", label: "Env", type: "select", options: ["sandbox", "production"], default: "sandbox" }),
  definePluginSetting({ key: "sandbox_secret", label: "Sandbox secret", type: "secret", required: { when: { setting: "env", is: "sandbox" } } }),
  definePluginSetting({ key: "production_secret", label: "Production secret", type: "secret", required: { when: { setting: "env", is: "production" } } }),
  definePluginSetting({ key: "topic", label: "Topic", type: "text", default: "any" }),
  definePluginSetting({ key: "token", label: "Token", type: "secret" }),
];

const values = (v: Record<string, string>) => (key: string) => v[key];

describe("defineSetupSteps", () => {
  it("keeps each kind of step, in order, with its url when it has one", () => {
    expect(
      defineSetupSteps([
        { text: "Make an account.", url: "https://example.com/sign-up" },
        { text: "Paste your token.", settings: ["token"] },
        { text: "Press Check.", connected: true },
      ])
    ).toEqual<SetupStep[]>([
      { text: "Make an account.", url: "https://example.com/sign-up", kind: "info" },
      { text: "Paste your token.", kind: "settings", settings: ["token"] },
      { text: "Press Check.", kind: "connected" },
    ]);
  });

  it("trims a step's text and url", () => {
    expect(defineSetupSteps([{ text: "  Go.  ", url: " https://example.com " }])).toEqual([
      { text: "Go.", url: "https://example.com", kind: "info" },
    ]);
  });

  it("refuses anything but a list of steps", () => {
    for (const raw of [undefined, null, "Go.", { text: "Go." }]) {
      expect(() => defineSetupSteps(raw)).toThrow(/registerSetupSteps takes a list of steps/);
    }
    expect(() => defineSetupSteps(["Go."])).toThrow(/setup step 1 must be an object like \{ text \}/);
  });

  it("refuses a step with empty text, naming it by number", () => {
    for (const text of ["", "   ", undefined, 42]) {
      expect(() => defineSetupSteps([{ text: "Fine." }, { text }])).toThrow(/setup step 2 needs its text: one plain sentence/);
    }
  });

  it("refuses a url that isn't an https: URL", () => {
    for (const url of ["http://example.com", "javascript:alert(1)", "example.com/x", "", "https://", 42]) {
      expect(() => defineSetupSteps([{ text: "Go.", url }])).toThrow(/setup step 1's url must be an https: URL/);
    }
  });

  it("refuses a step with both settings and connected", () => {
    expect(() => defineSetupSteps([{ text: "Go.", settings: ["token"], connected: true }])).toThrow(
      /setup step 1 has both settings and connected: give it one or the other/
    );
  });

  it("refuses settings that aren't a list of keys, and a connected that isn't true", () => {
    for (const settings of ["token", [], [42], null]) {
      expect(() => defineSetupSteps([{ text: "Go.", settings }])).toThrow(/setup step 1's settings must be a list of Setting keys/);
    }
    for (const connected of [false, "yes", 1]) {
      expect(() => defineSetupSteps([{ text: "Go.", connected }])).toThrow(/setup step 1's connected must be true/);
    }
  });
});

describe("checkSetupSteps", () => {
  it("passes steps that name the plugin's own Settings, and connected with a connection check", () => {
    const steps = defineSetupSteps([{ text: "Paste.", settings: ["sandbox_secret", "token"] }, { text: "Check.", connected: true }]);
    expect(() => checkSetupSteps(steps, SETTINGS, true)).not.toThrow();
  });

  it("fails a step naming a Setting the plugin didn't declare", () => {
    const steps = defineSetupSteps([{ text: "Check.", connected: true }, { text: "Paste.", settings: ["token", "nope"] }]);
    expect(() => checkSetupSteps(steps, SETTINGS, true)).toThrow(/setup step 2 names "nope", which isn't one of the plugin's Settings/);
  });

  it("fails a connected step from a plugin with no connection check", () => {
    const steps = defineSetupSteps([{ text: "Check.", connected: true }]);
    expect(() => checkSetupSteps(steps, SETTINGS, false)).toThrow(
      /setup step 1 is done when connected, but the plugin registered no connection check/
    );
  });
});

describe("isSetupStepDone", () => {
  const done = (step: Record<string, unknown>, v: Record<string, string>, connected = false) =>
    isSetupStepDone(defineSetupSteps([step])[0], SETTINGS, values(v), connected);

  it("ticks a settings step once every Setting it names is set, by any source", () => {
    const step = { text: "Paste.", settings: ["topic", "token"] };
    expect(done(step, { topic: "any" })).toBe(false);
    expect(done(step, { topic: "any", token: "" })).toBe(false);
    expect(done(step, { topic: "any", token: "abcd" })).toBe(true);
  });

  it("skips a Setting whose required when is false right now", () => {
    const step = { text: "Paste the secret for your environment.", settings: ["sandbox_secret", "production_secret"] };
    expect(done(step, { env: "sandbox" })).toBe(false);
    expect(done(step, { env: "sandbox", sandbox_secret: "s" })).toBe(true);
    expect(done(step, { env: "production", sandbox_secret: "s" })).toBe(false);
    expect(done(step, { env: "production", production_secret: "p" })).toBe(true);
  });

  it("ticks a connected step only while the last connection status is connected", () => {
    const step = { text: "Check.", connected: true };
    expect(done(step, {}, false)).toBe(false);
    expect(done(step, {}, true)).toBe(true);
  });

  it("never ticks an informational step", () => {
    expect(done({ text: "Read this." }, { topic: "any", token: "t" }, true)).toBe(false);
  });
});
