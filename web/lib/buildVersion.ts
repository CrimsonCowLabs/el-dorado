// Which commit the web UI and the API were built from (eodgooch/OpenTerminal#164), so a stale image (restarted
// but not rebuilt) is obvious. The web side's values are inlined by Next at build time from
// NEXT_PUBLIC_BUILD_SHA/NEXT_PUBLIC_BUILD_TIME, which web/Dockerfile sets; the API's come
// from GET /api/version. Without them (`npm run dev`) the SHA is "dev".
export type BuildInfo = { sha: string; builtAt: string | null };

export function webBuild(
  // Read as literal process.env.NEXT_PUBLIC_* by default so Next can inline them.
  env: { NEXT_PUBLIC_BUILD_SHA?: string; NEXT_PUBLIC_BUILD_TIME?: string } = {
    NEXT_PUBLIC_BUILD_SHA: process.env.NEXT_PUBLIC_BUILD_SHA,
    NEXT_PUBLIC_BUILD_TIME: process.env.NEXT_PUBLIC_BUILD_TIME,
  }
): BuildInfo {
  return {
    sha: env.NEXT_PUBLIC_BUILD_SHA?.trim() || "dev",
    builtAt: env.NEXT_PUBLIC_BUILD_TIME?.trim() || null,
  };
}

export function shortSha(sha: string): string {
  return /^[0-9a-f]{8,}$/.test(sha) ? sha.slice(0, 7) : sha;
}

function sameCommit(a: string, b: string): boolean {
  // One side may carry a short SHA (e.g. a GIT_SHA build arg given as `git rev-parse --short`).
  return a === b || (a.length >= 7 && b.length >= 7 && (a.startsWith(b) || b.startsWith(a)));
}

function describe(name: string, b: BuildInfo | undefined): string {
  if (!b) return `${name} unknown`;
  return `${name} ${b.sha}${b.builtAt ? ` built ${b.builtAt}` : ""}`;
}

export function compareBuilds(
  web: BuildInfo,
  api: BuildInfo | undefined
): { mismatch: boolean; label: string; title: string } {
  const mismatch = api !== undefined && !sameCommit(web.sha, api.sha);
  const label = mismatch ? `web ${shortSha(web.sha)} ≠ api ${shortSha(api.sha)}` : shortSha(web.sha);
  const title = [
    describe("web", web),
    describe("api", api),
    ...(mismatch ? ["Builds differ: rebuild with `docker compose up -d --build`."] : []),
  ].join("\n");
  return { mismatch, label, title };
}
