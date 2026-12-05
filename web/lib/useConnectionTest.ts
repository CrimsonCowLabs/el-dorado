"use client";

import { useCallback, useState } from "react";
import { apiPost } from "./api";
import {
  buildConnectionTestRequest,
  canTestConnection,
  CONNECTION_TEST_PATH,
  type ConnectionTestResult,
} from "./connectionTest";
import type { SettingsDraft, SettingView } from "./settingsForm";

export type ConnectionTest = {
  /** False when no LLM Provider is chosen ("none"), or the settings haven't loaded. */
  available: boolean;
  pending: boolean;
  /** The last result, only while the values it tested are still the ones in the form. */
  result: ConnectionTestResult | null;
  run: () => void;
  /** Forgets the last result, e.g. when the form is opened again. */
  reset: () => void;
};

/**
 * Test connection (ADR-0010, #172) for the values in a Settings draft, before they're
 * saved. Testing never saves. Any edit to the tested values hides the old result, so a
 * result always describes what the form shows. Shared by the Settings modal and the Setup
 * Wizard (#174); render it with <TestConnection test={…} />.
 */
export function useConnectionTest(settings: SettingView[] | undefined, draft: SettingsDraft): ConnectionTest {
  const request = settings ? buildConnectionTestRequest(settings, draft) : null;
  const available = request !== null && canTestConnection(request.LLM_PROVIDER ?? "");
  const key = request ? JSON.stringify(request) : "";
  const [last, setLast] = useState<{ key: string; result: ConnectionTestResult } | null>(null);
  const [pending, setPending] = useState(false);

  const run = useCallback(() => {
    if (!available) return;
    setPending(true);
    // `key` is the request, serialized: it's what ties a result to the values it tested.
    apiPost<ConnectionTestResult>(CONNECTION_TEST_PATH, JSON.parse(key))
      .then((result) => setLast({ key, result }))
      .catch((err: unknown) =>
        setLast({
          key,
          result: {
            ok: false,
            reason: "request-failed",
            message: `Couldn't run the test: ${err instanceof Error ? err.message : String(err)}`,
          },
        })
      )
      .finally(() => setPending(false));
  }, [key, available]);

  const reset = useCallback(() => setLast(null), []);

  return { available, pending, result: last && last.key === key ? last.result : null, run, reset };
}
