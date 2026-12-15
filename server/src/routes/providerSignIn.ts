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
// Each User signs in to their own ChatGPT account, as each has their own LLM Provider (ADR-0021,
// #69): the sign-in and the device code under way are the requesting User's, and no User sees or
// ends another's.
import { Router, type Express, type Request } from "express";
import { currentUser, requireApiKey } from "../auth.js";
import { createDeviceCodeSignIn, type DeviceCodeSignIn, type DeviceCodeView } from "../llm/openaiCodexAuth.js";
import { deleteProviderSignIn, providerSignInStatus, type ProviderSignInStatus } from "../llm/providerSignIn.js";

export type ProviderSignInBody = { signIn: ProviderSignInStatus; deviceCode: DeviceCodeView };

/** Every User's device-code sign-in: `flowFor` makes one the first time a User asks for it, and
 * `forget` cancels a deleted User's, so a code they left pending can't save tokens after them. */
export interface DeviceCodeSignIns {
  flowFor(userId: number): DeviceCodeSignIn;
  forget(userId: number): void;
}

export function eachUsersDeviceCodeSignIn(): DeviceCodeSignIns {
  const flows = new Map<number, DeviceCodeSignIn>();
  return {
    flowFor(userId) {
      let flow = flows.get(userId);
      if (!flow) {
        flow = createDeviceCodeSignIn(userId);
        flows.set(userId, flow);
      }
      return flow;
    },
    forget(userId) {
      flows.get(userId)?.cancel();
      flows.delete(userId);
    },
  };
}

/** Mounts the Provider Sign-in API. `flowFor` gives a User's device-code sign-in; tests pass
 * ones with mocked HTTP. */
export function mountProviderSignInRoutes(
  app: Express,
  flowFor: (userId: number) => DeviceCodeSignIn = eachUsersDeviceCodeSignIn().flowFor
): void {
  const router = Router();
  const userOf = (req: Request) => currentUser(req).id;
  const body = (userId: number): ProviderSignInBody => ({
    signIn: providerSignInStatus(userId, "openai-codex"),
    deviceCode: flowFor(userId).view(),
  });

  router.get("/", (req, res) => {
    res.json(body(userOf(req)));
  });

  router.post("/device-code", async (req, res, next) => {
    const userId = userOf(req);
    try {
      await flowFor(userId).start();
      res.json(body(userId));
    } catch (err) {
      next(err);
    }
  });

  router.delete("/device-code", (req, res) => {
    const userId = userOf(req);
    flowFor(userId).cancel();
    res.json(body(userId));
  });

  // Signing out deletes the sign-in here only; the session can also be ended from ChatGPT.
  router.delete("/", (req, res) => {
    const userId = userOf(req);
    flowFor(userId).cancel();
    deleteProviderSignIn(userId, "openai-codex");
    res.json(body(userId));
  });

  app.use("/api/provider-sign-in/openai-codex", requireApiKey, router);
}
