import { describe, expect, it } from "vitest";
import {
  nextStep,
  pluginsNote,
  previousStep,
  shouldShowSetupWizard,
  skipAiDraft,
  stepFields,
  wizardSteps,
} from "./setupWizard";
import { ADVANCED_FIELDS } from "./settingsForm";

describe("shouldShowSetupWizard", () => {
  it("shows only once the markers have loaded and setup.completedAt is absent", () => {
    expect(shouldShowSetupWizard(undefined)).toBe(false);
    expect(shouldShowSetupWizard(null)).toBe(true);
    expect(shouldShowSetupWizard("2026-01-01T00:00:00.000Z")).toBe(false);
  });
});

describe("wizardSteps", () => {
  it("walks welcome, provider, connection, Finnhub, then the last page", () => {
    expect(wizardSteps({ provider: "anthropic", aiSkipped: false })).toEqual([
      "welcome",
      "provider",
      "connection",
      "finnhub",
      "done",
    ]);
  });

  it("leaves out the connection step when AI is off or skipped", () => {
    const withoutConnection = ["welcome", "provider", "finnhub", "done"];
    expect(wizardSteps({ provider: "none", aiSkipped: false })).toEqual(withoutConnection);
    expect(wizardSteps({ provider: "groq", aiSkipped: true })).toEqual(withoutConnection);
  });
});

describe("the Setup Wizard of a User who isn't an Admin (#64, #69, ADR-0021)", () => {
  const user = { provider: "anthropic", aiSkipped: false, admin: false };

  it("walks the steps that set up their own LLM Provider, but not the server's Finnhub one", () => {
    expect(wizardSteps(user)).toEqual(["welcome", "provider", "connection", "done"]);
    expect(wizardSteps({ ...user, provider: "none" })).toEqual(["welcome", "provider", "done"]);
    expect(wizardSteps({ ...user, aiSkipped: true })).toEqual(["welcome", "provider", "done"]);
  });

  it("goes from the connection step straight to the last page and back", () => {
    expect(nextStep("connection", user)).toBe("done");
    expect(previousStep("done", user)).toBe("connection");
  });
});

describe("nextStep and previousStep", () => {
  const ai = { provider: "groq", aiSkipped: false };
  const off = { provider: "none", aiSkipped: false };

  it("move one step along, and stop at the ends", () => {
    expect(nextStep("welcome", ai)).toBe("provider");
    expect(nextStep("provider", ai)).toBe("connection");
    expect(nextStep("done", ai)).toBe("done");
    expect(previousStep("connection", ai)).toBe("provider");
    expect(previousStep("welcome", ai)).toBe("welcome");
  });

  it("go around the connection step when there's no provider to connect", () => {
    expect(nextStep("provider", off)).toBe("finnhub");
    expect(previousStep("finnhub", off)).toBe("provider");
  });
});

describe("stepFields", () => {
  it("asks for the chosen provider's key or base URL and the model on the connection step", () => {
    expect(stepFields("provider", "anthropic")).toEqual(["LLM_PROVIDER"]);
    expect(stepFields("connection", "anthropic")).toEqual(["ANTHROPIC_API_KEY", "LLM_MODEL"]);
    expect(stepFields("connection", "ollama")).toEqual(["OLLAMA_BASE_URL", "LLM_MODEL"]);
    expect(stepFields("finnhub", "anthropic")).toEqual(["FINNHUB_API_KEY"]);
    expect(stepFields("welcome", "anthropic")).toEqual([]);
    expect(stepFields("done", "anthropic")).toEqual([]);
  });

  it("never shows an Advanced Setting", () => {
    for (const provider of ["anthropic", "ollama-cloud", "ollama", "groq", "none"]) {
      for (const step of ["welcome", "provider", "connection", "finnhub", "done"] as const) {
        for (const name of stepFields(step, provider)) expect(ADVANCED_FIELDS).not.toContain(name);
      }
    }
  });
});

describe("skipAiDraft", () => {
  it("drops every unsaved AI edit, so skipping AI saves nothing about it, and keeps the rest", () => {
    expect(
      skipAiDraft({ LLM_PROVIDER: "groq", GROQ_API_KEY: "gsk_1", LLM_MODEL: "", FINNHUB_API_KEY: "fh" })
    ).toEqual({ FINNHUB_API_KEY: "fh" });
  });
});

describe("pluginsNote", () => {
  const off = (id: string) => ({ id, enabled: false });
  const on = (id: string) => ({ id, enabled: true });

  it("is absent when no Plugin is installed, or the Plugins haven't loaded", () => {
    expect(pluginsNote([])).toBeNull();
    expect(pluginsNote(undefined)).toBeNull();
  });

  it("names the switched-off Plugins by id, hyphens read as spaces", () => {
    expect(pluginsNote([off("tastytrade")])).toEqual({ names: "tastytrade", namesOff: true });
    expect(pluginsNote([off("tastytrade"), off("paper-broker")])).toEqual({
      names: "tastytrade and paper broker",
      namesOff: true,
    });
    expect(pluginsNote([off("a"), off("b"), off("c")])?.names).toBe("a, b and c");
  });

  it("leaves out Plugins already on while any is off", () => {
    expect(pluginsNote([on("example"), off("tastytrade")])).toEqual({ names: "tastytrade", namesOff: true });
  });

  it("names every Plugin, as not off, when all are already on", () => {
    expect(pluginsNote([on("example"), on("paper-broker")])).toEqual({ names: "example and paper broker", namesOff: false });
  });
});
