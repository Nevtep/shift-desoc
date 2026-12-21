/**
 * How many times a catch-up already stopped the indexer with a failure that nothing explains (SHI-359). Ponder ends the
 * process on an indexing error and, at the next start, reverts its own tables to the last checkpoint, so this count
 * cannot live there: it is kept in Postgres outside Ponder's schema (`shift_indexer_state.catch_up_failures`), and in
 * memory when there is no `DATABASE_URL` (PGlite, tests).
 */
const memory = new Map<string, number>();
let pool: Promise<any> | undefined;

const database = () => {
  if (!process.env.DATABASE_URL || process.env.VITEST) return undefined;
  pool ??= (async () => {
    const pgModule = "pg"; // no types for pg in this package
    const { default: pg } = (await import(pgModule)) as any;
    const created = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    await created.query("create schema if not exists shift_indexer_state");
    await created.query(
      "create table if not exists shift_indexer_state.catch_up_failures (key text primary key, failures integer not null, updated_at timestamptz not null default now())"
    );
    return created;
  })();
  return pool;
};

/** The failures counted so far for this catch-up. */
export const failuresOf = async (key: string): Promise<number> => {
  const db = await database();
  if (!db) return memory.get(key) ?? 0;
  const { rows } = await db.query("select failures from shift_indexer_state.catch_up_failures where key = $1", [key]);
  return rows[0]?.failures ?? 0;
};

/** One more failure, before the indexer stops. */
export const countFailure = async (key: string): Promise<void> => {
  const db = await database();
  if (!db) {
    memory.set(key, (memory.get(key) ?? 0) + 1);
    return;
  }
  await db.query(
    "insert into shift_indexer_state.catch_up_failures (key, failures) values ($1, 1) on conflict (key) do update set failures = catch_up_failures.failures + 1, updated_at = now()",
    [key]
  );
};

/** The catch-up is done: its failures are forgotten. */
export const forgetFailures = async (key: string): Promise<void> => {
  const db = await database();
  if (!db) {
    memory.delete(key);
    return;
  }
  await db.query("delete from shift_indexer_state.catch_up_failures where key = $1", [key]);
};

/** Tests start with no failures. */
export const forgetAllFailures = () => memory.clear();
