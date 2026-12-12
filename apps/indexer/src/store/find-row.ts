/**
 * Primary-key read for indexing handlers.
 *
 * Ponder 0.7's indexing store (`context.db`) exposes find/insert/update/delete/sql only; it has no
 * Drizzle `select()` (that exists on the API-route client `c.db`). `find` works in both historical
 * and realtime mode and goes through the indexing cache.
 */
export const findRow = async (db: any, table: unknown, id: string): Promise<any | null> =>
  (await db.find(table, { id })) ?? null;
