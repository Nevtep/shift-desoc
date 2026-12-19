import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

// Ponder fails the whole build with "Multiple indexing functions registered for event" when two files subscribe to the
// same `Contract:Event`. Fan-out belongs inside one handler.
const SRC = join(__dirname, "../../src");

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith(".ts") ? [full] : [];
  });

test("every Contract:Event has exactly one ponder.on registration", () => {
  const seen = new Map<string, string[]>();
  for (const file of walk(SRC)) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/ponder\.on\("([A-Za-z0-9_]+:[A-Za-z0-9_]+)"/g)) {
      const list = seen.get(m[1]!) ?? [];
      list.push(file.replace(SRC, "src"));
      seen.set(m[1]!, list);
    }
  }
  const duplicates = [...seen.entries()].filter(([, files]) => files.length > 1).map(([event, files]) => `${event}: ${files.join(", ")}`);
  expect(duplicates).toEqual([]);
});
