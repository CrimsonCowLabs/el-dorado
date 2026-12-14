"use client";

import { useCallback, useRef, useState } from "react";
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
  /** Forgets the last result and ignores any test still running, e.g. when the form reopens. */
  reset: () => void;
};

/**
 * Test connection (ADR-0010, eodgooch/OpenTerminal#172) for the values in a Settings draft, before they're
 * saved. Testing never saves. Any edit to the tested values hides the old result, so a
 * result always describes what the form shows; only the latest run's answer is kept.
 * Shared by the Settings modal and the Setup Wizard (eodgooch/OpenTerminal#174); render it with
 * <TestConnection test={…} />.
 */
export function useConnectionTest(settings: SettingView[] | undefined, draft: SettingsDraft): ConnectionTest {
  const request = settings ? buildConnectionTestRequest(settings, draft) : null;
  const available = request !== null && canTestConnection(request.LLM_PROVIDER ?? "");
  // The request, serialized: it ties a result to the exact values it tested.
  const testedValues = request ? JSON.stringify(request) : "";
  const [last, setLast] = useState<{ testedValues: string; result: ConnectionTestResult } | null>(null);
  const [pending, setPending] = useState(false);
  const latestRun = useRef(0);

  const run = useCallback(() => {
    if (!available) return;
    const thisRun = ++latestRun.current;
    const isLatest = () => thisRun === latestRun.current;
    setPending(true);
    apiPost<ConnectionTestResult>(CONNECTION_TEST_PATH, JSON.parse(testedValues))
      .catch(
        (err: unknown): ConnectionTestResult => ({
          ok: false,
          reason: "request-failed",
          message: `Couldn't run the test: ${err instanceof Error ? err.message : String(err)}`,
        })
      )
      .then((result) => {
        if (!isLatest()) return;
        setLast({ testedValues, result });
        setPending(false);
      });
  }, [testedValues, available]);

  const reset = useCallback(() => {
    latestRun.current++;
    setLast(null);
    setPending(false);
  }, []);

  const result = last && last.testedValues === testedValues ? last.result : null;
  return { available, pending, result, run, reset };
}
