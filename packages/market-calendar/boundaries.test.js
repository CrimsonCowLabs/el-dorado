// ADR-0012: packages/market-calendar is the only place that knows a session boundary. This
// fails if one is hard-coded anywhere else in the repo's source: 570 or 960 (09:30 and 16:00
// as minutes since midnight), the same written as arithmetic, or a quoted session time such as
// "09:30". This package and test files are allowed to; tests state times as literals on purpose.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCANNED = ["server", "web", "plugins", "scripts", "packages"];
const SKIP_DIRS = new Set(["node_modules", "dist", ".next", "generated", "market-calendar"]);
const SOURCE = /\.(ts|tsx|js|mjs|cjs)$/;
const TEST = /\.test\.[a-z]+$/;

const SESSION_CONSTANT = [
  /\b(570|960)\b/,
  /\b9 ?\* ?60 ?\+ ?30\b/,
  /\b16 ?\* ?60\b/,
  /["'`](0?4|09|13|16|17|20|21):(00|30)["'`]/,
  // The per-class options windows (eodgooch/OpenTerminal#211): 07:30, 09:25, 13:15 and 16:15. 450 (07:30) is left out
  // of the bare numbers: it is a common delay in milliseconds.
  /\b(565|795|975)\b/,
  /\b(7 ?\* ?60 ?\+ ?30|9 ?\* ?60 ?\+ ?25|1[36] ?\* ?60 ?\+ ?15)\b/,
  /["'`](0?7:30|09:25|13:15|16:15)["'`]/,
];

/** @param {string} dir @returns {string[]} */
function sourceFiles(dir) {
  /** @type {string[]} */
  let out = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const path = join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) out = out.concat(sourceFiles(path));
    } else if (SOURCE.test(e.name) && !TEST.test(e.name)) {
      out.push(path);
    }
  }
  return out;
}

describe("session boundaries live only in packages/market-calendar", () => {
  it("scans some source files", () => {
    expect(SCANNED.flatMap((d) => sourceFiles(join(ROOT, d))).length).toBeGreaterThan(50);
  });

  it("finds no hard-coded session constant elsewhere", () => {
    const offenders = [];
    for (const file of SCANNED.flatMap((d) => sourceFiles(join(ROOT, d)))) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (SESSION_CONSTANT.some((re) => re.test(line))) offenders.push(`${relative(ROOT, file)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders, "use @crimsoncowlabs/el-dorado-market-calendar instead (ADR-0012)").toEqual([]);
  });

  it("would catch a hard-coded boundary", () => {
    const caught = ["mins >= 570", "if (m < 960)", 'open: "09:30"', "9 * 60 + 30", "m < 975", 'close: "16:15"', "16 * 60 + 15", "7 * 60 + 30"].every((line) =>
      SESSION_CONSTANT.some((re) => re.test(line))
    );
    expect(caught).toBe(true);
  });
});
