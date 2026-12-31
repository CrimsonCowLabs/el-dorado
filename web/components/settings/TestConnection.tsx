"use client";

import { APP_LABELS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import type { ConnectionTest } from "../../lib/useConnectionTest";

type Props = {
  /** From useConnectionTest(settings, draft). */
  test: Pick<ConnectionTest, "available" | "pending" | "result" | "run">;
};

/**
 * The Test connection button and its result (ADR-0010, eodgooch/OpenTerminal#172): success, or a readable reason
 * for failure. A failure is a warning only; saving stays possible. Shown by the Setup Wizard
 * (eodgooch/OpenTerminal#174); the Settings page's LLM Provider panel has Test connection in its
 * foot instead, and its result in the status line (#85).
 */
export default function TestConnection({ test }: Props) {
  if (!test.available) return null;
  const { result, pending } = test;
  return (
    <div className="flex items-start gap-2">
      <button type="button" className="term-btn" onClick={test.run} disabled={pending}>
        {pending ? "Testing…" : APP_LABELS.TEST_CONNECTION}
      </button>
      <span role="status" aria-live="polite" className={result ? (result.ok ? "up" : "down") : "dim"}>
        {result
          ? `${result.ok ? "✓" : "✗"} ${result.message}`
          : pending
            ? ""
            : "Checks the values above, and Anthropic's base URL or Ollama's model under Advanced, without saving them."}
      </span>
    </div>
  );
}
