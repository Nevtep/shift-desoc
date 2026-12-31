import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
// @ts-expect-error Ponder's own source, see vitest.config.ts
import { getSql } from "ponder-source/drizzle/kit/index.ts";
// @ts-expect-error Ponder's own source, see vitest.config.ts
import { createHistoricalIndexingStore } from "ponder-source/indexing-store/historical.ts";
// @ts-expect-error Ponder's own source, see vitest.config.ts
import { createRealtimeIndexingStore } from "ponder-source/indexing-store/realtime.ts";

import * as tables from "../../ponder.schema";

// PGlite and Drizzle are dependencies of Ponder, not of the indexer
const ofPonder = createRequire(join(realpathSync(join(__dirname, "../../node_modules/@ponder/core")), "package.json"));

// Ponder's `setDatabaseSchema` names the tables `<instance>__<table>`, and its stores cut the first 6 characters back
const INSTANCE = "test";

/**
 * The two stores Ponder gives to handlers, over the tables of `ponder.schema.ts` in an in-memory Postgres (PGlite).
 * `historical` keeps rows in memory until `flush`; `realtime` writes at once.
 */
export const createRealStore = async () => {
  const { PGlite } = ofPonder("@electric-sql/pglite");
  const { drizzle } = ofPonder("drizzle-orm/pglite");
  const client = new PGlite();
  const { schema: _schema, ...onchain } = tables as Record<string, unknown>;
  const statements = getSql(onchain, INSTANCE);
  await client.exec(`create schema if not exists shift;`);
  for (const statement of statements.tables.sql) await client.exec(statement);

  const database = {
    drizzle: drizzle(client, { casing: "snake_case", schema: onchain }),
    qb: { user: { wrap: (_options: unknown, run: () => unknown) => run() } },
    createTriggers: async () => {},
    removeTriggers: async () => {},
  };
  const quiet = () => {};
  const common = {
    logger: { debug: quiet, error: quiet },
    options: { indexingCacheMaxBytes: 2 ** 27, indexingCacheFlushRatio: 0.35, databaseMaxQueryParameters: 16_000 },
  };
  const zeroCheckpoint = "0".repeat(75);
  return {
    realtime: createRealtimeIndexingStore({ common, database, schema: onchain }),
    historical: createHistoricalIndexingStore({ common, database, schema: onchain, initialCheckpoint: zeroCheckpoint }),
    rows: async (table: any): Promise<any[]> => database.drizzle.select().from(table),
    close: () => client.close() as Promise<void>,
  };
};
