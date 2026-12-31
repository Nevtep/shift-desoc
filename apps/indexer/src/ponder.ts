import { ponder as registry } from "@/generated";

import { isContractRefusal } from "./rpc/contract-refusal";
import { InconsistentEvent, holdRows } from "./store/event-rows";
import { INTEGER_MAX, checkId, isQuantity, isStorableId } from "./store/ids";

// Solidity accepts values that Postgres refuses, and one failed write stops the indexer for every community (SHI-350).
// Handlers import `ponder` from here, never from `@/generated`: what they receive and what they write is already
// storable. test/unit/ponder.test.ts checks the imports.
//
// An event writes all its rows or none, and one that cannot be applied is skipped with an error in the log (SHI-355).

/** The same value without the null character in any text, also inside lists and structs. Postgres refuses it. */
export const withoutNulls = <T>(value: T): T => {
  if (typeof value === "string") return value.replaceAll("\u0000", "") as T;
  if (Array.isArray(value)) return value.map(withoutNulls) as T;
  if (value === null || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, withoutNulls(inner)])) as T;
};

const BIGINT_MAX = 10n ** 78n - 1n; // Ponder's bigint is numeric(78)
const DATE_MAX = new Date("9999-12-31T23:59:59.999Z"); // Postgres does not read the text JavaScript gives for later years

/** The closest amount or date the column holds. A row with it is better than no row: later events of the item need it. */
const withinRange = (columnType: string | undefined, value: unknown): unknown => {
  if (columnType === "PgInteger" && typeof value === "number") return Math.max(Math.min(value, INTEGER_MAX), -INTEGER_MAX - 1);
  if (columnType === "PgEvmBigint" && typeof value === "bigint") return value > BIGINT_MAX ? BIGINT_MAX : value < -BIGINT_MAX ? -BIGINT_MAX : value;
  // An invalid date is one beyond the last date of JavaScript
  if (columnType === "PgTimestamp" && value instanceof Date) return value <= DATE_MAX ? value : DATE_MAX;
  return value;
};

const storableDb = (db: any, eventName: string) => {
  const storable = (table: any, row: any): any => {
    if (Array.isArray(row)) return row.map((one) => storable(table, one));
    if (typeof row === "function") return (current: unknown) => storable(table, row(current));
    return Object.fromEntries(
      Object.entries(row).map(([column, value]) => {
        const { columnType } = table[column] ?? {};
        if (columnType === "PgInteger" && typeof value === "number" && !isQuantity(table, column)) return [column, checkId(column, value)];
        const stored = withinRange(columnType, value);
        if (!Object.is(stored, value)) {
          console.warn(`[indexer] ${eventName}: ${column} is out of range, stored as the closest value`, { value: String(value) });
        }
        return [column, withoutNulls(stored)];
      })
    );
  };
  // The rest of the store (`sql`) is inherited: handlers use it with values that are already in the database
  return Object.assign(Object.create(db), {
    find: async (table: any, key: Record<string, unknown>) => {
      // No row can have such a key: the handler goes on as for any unknown one
      if (Object.entries(key).some(([column, id]) => table[column]?.columnType === "PgInteger" && !isStorableId(id as number))) return null;
      return db.find(table, storable(table, key));
    },
    delete: (table: unknown, key: unknown) => db.delete(table, storable(table, key)),
    update: (table: unknown, key: unknown) => {
      const update = db.update(table, storable(table, key));
      return { set: (row: unknown) => update.set(storable(table, row)) };
    },
    insert: (table: unknown) => ({
      values: (row: unknown) => {
        const insert = db.insert(table).values(storable(table, row));
        const { onConflictDoUpdate } = insert;
        return Object.assign(insert, { onConflictDoUpdate: (change: unknown) => onConflictDoUpdate(storable(table, change)) });
      },
    }),
  });
};

const storableClient = (client: any) =>
  Object.assign(Object.create(client), {
    readContract: async (request: unknown) => withoutNulls(await client.readContract(request)),
  });

/**
 * Whether the event itself is wrong, so reading it again would fail the same way. Anything else (the node, the database,
 * a mistake in a handler) stops the indexer, which reads the event again when it restarts.
 */
const isWrongEvent = (error: unknown) => error instanceof InconsistentEvent || isContractRefusal(error);

type Job = (context: any) => Promise<void>;

/**
 * Runs `step` as one event: its rows wait in memory and are saved together. Returns the jobs it left with
 * `context.later`, to run after those rows are in the store (where SQL reads see them).
 */
const asOneEvent = async (name: string, context: any, step: (context: any) => Promise<void>): Promise<Job[]> => {
  const { rows, save } = holdRows(context.db);
  const later: Job[] = [];
  await step({
    ...context,
    db: storableDb(rows, name),
    client: context.client && storableClient(context.client),
    later: (job: Job) => later.push(job),
  });
  await save();
  return later;
};

const skipped = (name: string, event: any, error: unknown, what = "event skipped: it cannot be applied") =>
  console.error(`[indexer] ${what}`, {
    event: name,
    contract: event.log.address,
    transaction: event.transaction.hash,
    logIndex: event.log.logIndex,
    block: String(event.block.number),
    reason: (error as Error).message,
  });

const handlers = new Map<string, (input: { event: any; context: any }) => Promise<void>>();

/** Gives a log to the handler of `name` as Ponder would, with its own rows and its own skip. */
export const deliverPastEvent = async (name: string, event: any, context: any) => {
  await handlers.get(name)?.({ event, context });
};

/** Whether some handler takes `name`. */
export const hasHandler = (name: string) => handlers.has(name);

/**
 * Work after the rows of the current event are saved, as one more event with its own skip: the rows of the event stay
 * saved whatever it does (src/discovery/registration.ts). Its own jobs run after it.
 */
export const asSavedStep = async (name: string, context: any, step: (context: any) => Promise<void>, event?: any) => {
  let later: Job[];
  try {
    later = await asOneEvent(name, context, step);
  } catch (error) {
    if (!event || !isWrongEvent(error)) throw error;
    return skipped(name, event, error, "step after the event skipped: it cannot be applied");
  }
  for (const job of later) await job(context);
};

export const ponder: typeof registry = Object.assign(Object.create(registry), {
  on: (name: string, handler: (input: any) => unknown) => {
    const run = async ({ event, context }: any) => {
      let later: Job[];
      try {
        later = await asOneEvent(name, context, async (inner) => {
          await handler({ event: event && { ...event, args: withoutNulls(event.args) }, context: inner });
        });
      } catch (error) {
        if (!event || !isWrongEvent(error)) throw error;
        return skipped(name, event, error);
      }
      // Outside the skip: the rows of the event are saved, and each job handles its own failures (asSavedStep,
      // deliverPastEvent). A failure of the node stops the indexer, which reads the event again.
      for (const job of later) await job(context);
    };
    handlers.set(name, run);
    return (registry as any).on(name, run);
  },
});
