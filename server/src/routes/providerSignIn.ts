// The Provider Sign-in HTTP API (ADR-0014, eodgooch/OpenTerminal#237): sign in to `openai-codex` with a ChatGPT
// device code, see whether it is signed in, and sign out.
//
//   GET    /api/provider-sign-in/openai-codex              -> ProviderSignInBody
//   POST   /api/provider-sign-in/openai-codex/device-code  -> ProviderSignInBody (a new code)
//   DELETE /api/provider-sign-in/openai-codex/device-code  -> ProviderSignInBody (cancelled)
//   DELETE /api/provider-sign-in/openai-codex              -> ProviderSignInBody (signed out)
//
// The device-code flow runs on the server (llm/openaiCodexAuth.ts), so the browser polls GET
// while a code is pending to see it finish. No response carries a token: only the account's
// email and plan, the user code, the link and the time left. Nothing here writes to the
// Audit Log. Behind the X-Api-Key check, like the Settings API.
//
// The sign-in is the server's LLM Provider's, like the LLM Provider Settings, so only an Admin
// sees or changes it (ADR-0021, #64); anyone else is refused with 403.
import { Router, type Express } from "express";
import { requireAdmin, requireApiKey } from "../auth.js";
import { createDeviceCodeSignIn, type DeviceCodeSignIn, type DeviceCodeView } from "../llm/openaiCodexAuth.js";
import { deleteProviderSignIn, providerSignInStatus, type ProviderSignInStatus } from "../llm/providerSignIn.js";

export type ProviderSignInBody = { signIn: ProviderSignInStatus; deviceCode: DeviceCodeView };

/** Mounts the Provider Sign-in API. `flow` is the device-code sign-in to use; tests pass one
 * with mocked HTTP. */
export function mountProviderSignInRoutes(app: Express, flow: DeviceCodeSignIn = createDeviceCodeSignIn()): void {
  const router = Router();
  const body = (): ProviderSignInBody => ({ signIn: providerSignInStatus("openai-codex"), deviceCode: flow.view() });

  router.get("/", (_req, res) => {
    res.json(body());
  });

  router.post("/device-code", async (_req, res, next) => {
    try {
      await flow.start();
      res.json(body());
    } catch (err) {
      next(err);
    }
  });

  router.delete("/device-code", (_req, res) => {
    flow.cancel();
    res.json(body());
  });

  // Signing out deletes the sign-in here only; the session can also be ended from ChatGPT.
  router.delete("/", (_req, res) => {
    flow.cancel();
    deleteProviderSignIn("openai-codex");
    res.json(body());
  });

  app.use("/api/provider-sign-in/openai-codex", requireApiKey, requireAdmin, router);
}
