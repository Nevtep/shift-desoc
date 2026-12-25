import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

// Ponder 0.7 exposes find/insert/update/delete/sql on `context.db`; `select` only exists on the
// Drizzle read client used by API routes (`c.db`). Calling `context.db.select()` inside an indexing
// handler throws "context.db.select is not a function" at runtime and crashes the indexer.
const SRC = join(__dirname, "../../src");

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith(".ts") ? [full] : [];
  });

// Indexing-handler receivers: `context.db`, `db` parameters in projections. API routes use `c.db` and `db.sql`.
const FORBIDDEN = /(?<![\w.])(?:context\.)?db\s*\.select\s*\(/;

test("indexing handlers never call db.select() (not part of Ponder's indexing store)", () => {
  const offenders = walk(SRC).flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line, i) => (FORBIDDEN.test(line) ? [`${file.replace(SRC, "src")}:${i + 1}`] : [])),
  );
  expect(offenders).toEqual([]);
});

test("multi-line context.db chains starting with .select() are rejected too", () => {
  const offenders = walk(SRC).flatMap((file) =>
    /context\.db\s*\n\s*\.select\s*\(/.test(readFileSync(file, "utf8")) ? [file.replace(SRC, "src")] : [],
  );
  expect(offenders).toEqual([]);
});
