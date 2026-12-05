// The Settings HTTP API (ADR-0010, #171): read and update the Settings the UI may change.
//
//   GET /api/settings  -> { settings: SettingView[] }
//   PUT /api/settings  { NAME: "value" | "" | null, ... } -> { settings: SettingView[] }
//
// Only the setup tier is served here for now (ADR-0010, "What the UI can change"); the
// Advanced and Plugins sections widen SERVED_TIERS when they land. Env-only settings are
// not Settings at all, so they can never appear or be written.
//
// Secrets are write-only: a read reports whether one is set, its last 4 characters and its
// source, never the value. A PUT replaces only the Settings it names; "" or null clears a
// stored value. Every change is validated before any is saved, so a bad request saves nothing.
// A Setting whose source is env can't be written, because a stored value would never apply.
import express, { Router, type Express } from "express";
import { requireApiKey } from "../auth.js";
import {
  isSettingName,
  listSettings,
  resolveSetting,
  SETTINGS,
  setStoredSetting,
  type SettingDefinition,
  type SettingName,
  type SettingSource,
  type SettingTier,
} from "../config.js";
import { LLM_PROVIDER_CHOICES } from "../llm/index.js";

/** The tiers this API reads and writes. */
const SERVED_TIERS: readonly SettingTier[] = ["setup"];

/** A secret shorter than this shows no characters at all, so last4 never gives most of it away. */
const MIN_SECRET_LENGTH_FOR_LAST4 = 8;

interface SettingViewBase {
  name: SettingName;
  tier: SettingTier;
  source: SettingSource;
  /** False when the source is env: the UI shows "set by environment" and won't edit it. */
  editable: boolean;
}

export type SettingView =
  | (SettingViewBase & { secret: false; value: string | null })
  | (SettingViewBase & { secret: true; set: boolean; last4: string | null });

/** Per-Setting value checks beyond "is a string". Returns an error message, or null. */
const VALIDATORS: Partial<Record<SettingName, (value: string) => string | null>> = {
  LLM_PROVIDER: (value) =>
    LLM_PROVIDER_CHOICES.includes(value)
      ? null
      : `LLM_PROVIDER must be one of ${LLM_PROVIDER_CHOICES.map((c) => `"${c}"`).join(", ")}.`,
};

function isServed(name: SettingName): boolean {
  const definition: SettingDefinition = SETTINGS[name];
  return SERVED_TIERS.includes(definition.tier);
}

function listSettingViews(): SettingView[] {
  return listSettings()
    .filter((s) => SERVED_TIERS.includes(s.tier))
    .map(({ name, tier, source, value, secret }) => {
      const base = { name, tier, source, editable: source !== "env" };
      if (!secret) return { ...base, secret: false, value: value ?? null };
      const last4 = value && value.length >= MIN_SECRET_LENGTH_FOR_LAST4 ? value.slice(-4) : null;
      return { ...base, secret: true, set: Boolean(value), last4 };
    });
}

type Change = { name: SettingName; value: string };

/** Validates a PUT body into the changes to save, or an HTTP error. Never echoes a value. */
function parseChanges(body: unknown): { changes: Change[] } | { status: number; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { status: 400, error: "Expected an object of Setting names to string values (or null to clear)." };
  }
  const changes: Change[] = [];
  for (const [name, raw] of Object.entries(body)) {
    if (!isSettingName(name) || !isServed(name)) {
      return { status: 400, error: `${name} can't be changed here.` };
    }
    if (raw !== null && typeof raw !== "string") {
      return { status: 400, error: `${name} must be a string, or null to clear it.` };
    }
    if (resolveSetting(name).source === "env") {
      return { status: 409, error: `${name} is set by environment, so it can't be changed here.` };
    }
    const value = (raw ?? "").trim();
    const invalid = value === "" ? null : VALIDATORS[name]?.(value);
    if (invalid) return { status: 400, error: invalid };
    changes.push({ name, value });
  }
  return { changes };
}

const settingsRouter = Router();

settingsRouter.get("/", (_req, res) => {
  res.json({ settings: listSettingViews() });
});

settingsRouter.put("/", (req, res) => {
  const parsed = parseChanges(req.body);
  if ("error" in parsed) return res.status(parsed.status).json({ error: parsed.error });
  for (const { name, value } of parsed.changes) setStoredSetting(name, value);
  res.json({ settings: listSettingViews() });
});

/** Mounts the Settings API at /api/settings behind the X-Api-Key check (ADR-0010, "Who can
 * change Settings"). Like mountPluginRoutes, the check lives here rather than at the call
 * site, so the tests exercise the same wiring index.ts uses. It brings its own JSON body
 * parser so it doesn't depend on being mounted after index.ts's blanket one. */
export function mountSettingsRoutes(app: Express): void {
  app.use("/api/settings", requireApiKey, express.json(), settingsRouter);
}
