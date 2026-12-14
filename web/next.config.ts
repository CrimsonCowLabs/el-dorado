import type { NextConfig } from "next";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Plugin web entries (ADR-0008, eodgooch/OpenTerminal#145) are imported by generated/webPlugins.ts, written before
// every dev/build by scripts/generate-plugin-entries.mjs. A plugin may ship untranspiled
// TypeScript/JSX (the in-repo example does), so let Next compile those packages. With no
// plugins configured this list is empty.
function pluginTranspilePackages(): string[] {
  const file = join(process.cwd(), "generated", "webPlugins.json");
  if (!existsSync(file)) return [];
  return (JSON.parse(readFileSync(file, "utf8")) as { transpilePackages: string[] }).transpilePackages;
}

// API requests are proxied by web/app/api/[...path]/route.ts instead of a
// rewrite here, so the shared API key can be attached server-side. See
// web/lib/api-key.ts.
const nextConfig: NextConfig = {
  output: "standalone",
  transpilePackages: pluginTranspilePackages(),
};

export default nextConfig;
