/**
 * E*TRADE's OAuth 1.0a consumer key/secret, read lazily from env (not cached at module
 * load) so tests can set/unset `process.env.ETRADE_*` between cases. Mirrors the
 * `LlmProvider.hasCredentials` / `missingCredentialHint` shape from `llm/types.ts`
 * (see `llm/anthropic.ts`/`llm/ollama.ts`) -- this isn't a multi-provider registry since
 * there's only one brokerage provider in scope, just the same small, clear "not
 * configured" convention applied to it.
 */
export function hasEtradeCredentials(): boolean {
  return Boolean(process.env.ETRADE_CONSUMER_KEY) && Boolean(process.env.ETRADE_CONSUMER_SECRET);
}

/** Human-readable hint naming the missing env var(s), for the 400 error body. */
export function missingEtradeCredentialHint(): string {
  const missing = [
    !process.env.ETRADE_CONSUMER_KEY && "ETRADE_CONSUMER_KEY",
    !process.env.ETRADE_CONSUMER_SECRET && "ETRADE_CONSUMER_SECRET",
  ].filter((v): v is string => Boolean(v));
  return `E*TRADE is not configured: set ${missing.join(" and ")} on the server.`;
}
