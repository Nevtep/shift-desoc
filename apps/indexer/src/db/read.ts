/**
 * Read handle for indexing handlers.
 *
 * Ponder 0.7 indexing contexts expose `find/insert/update/delete` plus a read-only
 * Drizzle builder under `db.sql`; `db.select()` only exists on the API (`c.db`) handle.
 * Test doubles expose `select` directly, so fall back to the handle itself.
 */
export const readDb = (db: any): any => db?.sql ?? db;
