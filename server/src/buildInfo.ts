import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Request, Response } from "express";

// Which commit this process was built from (eodgooch/OpenTerminal#164), so a container that was restarted
// but not rebuilt is obvious. The Docker image bakes /app/build-info.json in at build
// time (scripts/build-info.sh); GIT_SHA/BUILD_TIME in the environment override it.
// A plain `npm run dev` has neither, so it reports "dev".
export interface BuildInfo {
  sha: string;
  builtAt: string | null;
}

// dist/buildInfo.js -> /app/build-info.json in the image; src/ -> server/build-info.json in dev.
const DEFAULT_FILE = fileURLToPath(new URL("../build-info.json", import.meta.url));

function nonEmptyString(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

export function readBuildInfo(
  env: NodeJS.ProcessEnv = process.env,
  file: string = DEFAULT_FILE
): BuildInfo {
  let baked: { sha?: unknown; builtAt?: unknown } = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object") baked = parsed as typeof baked;
  } catch {
    // No file (a non-Docker run) or a bad one: fall through to the defaults.
  }
  return {
    sha: nonEmptyString(env.GIT_SHA) ?? nonEmptyString(baked.sha) ?? "dev",
    builtAt: nonEmptyString(env.BUILD_TIME) ?? nonEmptyString(baked.builtAt),
  };
}

export const buildInfo: BuildInfo = readBuildInfo();

export function versionHandler(info: BuildInfo) {
  return (_req: Request, res: Response) => {
    res.json(info);
  };
}
