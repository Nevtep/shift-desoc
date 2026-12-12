import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const WEB_ROOT = path.resolve(__dirname, "../../../..");
const REGISTRY = path.join("lib", "chains", "registry.ts");
const SKIP_DIRS = new Set(["node_modules", ".next", "tests", "abis", "test-results", "playwright-report"]);
const FORBIDDEN = /\b(84532|8453)\b|basescan\.org|etherscan\.io/;

function collect(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (!SKIP_DIRS.has(entry)) collect(full, out);
    } else if (/\.(ts|tsx|mjs)$/.test(entry) && !/\.(test|spec)\.(ts|tsx)$/.test(entry) && !entry.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("chain registry guard", () => {
  it("keeps raw chain ids and explorer hosts inside the registry", () => {
    const offenders: string[] = [];
    for (const file of collect(WEB_ROOT)) {
      const rel = path.relative(WEB_ROOT, file);
      if (rel === REGISTRY) continue;
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (FORBIDDEN.test(line)) offenders.push(`${rel}:${index + 1}: ${line.trim()}`);
        });
    }
    expect(offenders).toEqual([]);
  });
});
