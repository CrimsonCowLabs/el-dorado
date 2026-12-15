import Link from "next/link";
import { settingsHref } from "../../lib/settingsPage";

/** The AI widget's set-up link (#51, ADR-0018): while GET /api/settings/ai says the User has no
 * LLM Provider, of their own or shared (#69), a line pointing to Settings › AI. Only a definite
 * `false` shows it, so a slow or failed call never claims AI is off. */
export default function AiSetUpNotice({ aiConfigured }: { aiConfigured: boolean | undefined }) {
  if (aiConfigured !== false) return null;
  return (
    <div className="amber">
      No LLM Provider is set up yet, so the AI assistant can&apos;t answer.{" "}
      <Link href={settingsHref("ai")} className="underline hover:text-[var(--text)]">
        Set one up in Settings →
      </Link>
    </div>
  );
}
