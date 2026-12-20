/** An event that says something impossible, and will say the same when it is read again. `src/ponder.ts` skips it. */
export class InconsistentEvent extends Error {
  override name = "InconsistentEvent";
}

/** For lists that a handler reads together, by position. */
export const checkSameLength = (names: string, ...lists: ReadonlyArray<readonly unknown[]>) => {
  if (new Set(lists.map((list) => list.length)).size > 1) throw new InconsistentEvent(`${names} have different lengths`);
};

type Row = Record<string, any>;
type Change = Row | ((current: Row) => Row) | undefined;

const columnsOf = (table: any): Array<[string, any]> => Object.entries<any>(table).filter(([, column]) => column?.columnType);
const keyColumnOf = (table: any): string => columnsOf(table).find(([, column]) => column.primary)![0];
const nameOf = (table: any): string => String(table[Symbol.for("drizzle:Name")]);

const complete = (table: any, row: Row): Row =>
  Object.fromEntries(
    columnsOf(table).map(([name, column]) => {
      const value = row[name] ?? null;
      if (value === null && column.notNull) throw new InconsistentEvent(`${nameOf(table)}.${name} has no value`);
      return [name, value];
    })
  );

/**
 * Ponder has no transaction for one event: each write of a handler stays when a later step fails. Here the writes of one
 * event wait in memory, where its own reads see them, until `save` sends them to the store.
 */
export const holdRows = (db: any) => {
  const held = new Map<unknown, Map<unknown, Row | null>>(); // null is a deleted row

  // One at a time, as in Ponder's own stores: a handler can start several at once
  let last: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(step: () => Promise<T>): Promise<T> => {
    const next = last.then(step);
    last = next.catch(() => {});
    return next;
  };

  const read = async (table: any, key: Row): Promise<Row | null> => {
    const id = key[keyColumnOf(table)];
    const row = held.get(table)?.get(id);
    return row === undefined ? ((await db.find(table, key)) ?? null) : row;
  };
  const hold = (table: any, key: Row, row: Row | null) => {
    if (!held.has(table)) held.set(table, new Map());
    held.get(table)!.set(key[keyColumnOf(table)], row);
    return row && { ...row };
  };
  const change = (table: any, key: Row, current: Row, patch: Change) => {
    const values = Object.entries((typeof patch === "function" ? patch({ ...current }) : patch) ?? {}).filter(([, value]) => value !== undefined);
    return hold(table, key, complete(table, { ...current, ...Object.fromEntries(values) }));
  };

  const insertOne = async (table: any, row: Row, conflict: "fail" | "keep" | "change", patch?: Change) => {
    const current = await read(table, row);
    if (!current) return hold(table, row, complete(table, row));
    if (conflict === "fail") throw new Error(`insert of a row that exists in ${nameOf(table)}`);
    return conflict === "keep" ? null : change(table, row, current, patch);
  };

  const rows = Object.assign(Object.create(db), {
    find: (table: any, key: Row) =>
      inOrder(async () => {
        const row = await read(table, key);
        return row && { ...row };
      }),
    insert: (table: any) => ({
      values: (values: Row | Row[]) => {
        const insert = (...how: ["fail" | "keep" | "change", Change?]) =>
          inOrder(async () => {
            if (!Array.isArray(values)) return insertOne(table, values, ...how);
            const inserted = [];
            for (const row of values) inserted.push(await insertOne(table, row, ...how));
            return inserted;
          });
        return {
          onConflictDoNothing: () => insert("keep"),
          onConflictDoUpdate: (patch: Change) => insert("change", patch),
          then: (onDone: any, onError: any) => insert("fail").then(onDone, onError),
        };
      },
    }),
    update: (table: any, key: Row) => ({
      set: (patch: Change) =>
        inOrder(async () => {
          const current = await read(table, key);
          if (!current) throw new InconsistentEvent(`update of a row that does not exist in ${nameOf(table)}: ${Object.values(key).join()}`);
          return change(table, key, current, patch);
        }),
    }),
    delete: (table: any, key: Row) =>
      inOrder(async () => {
        const existed = (await read(table, key)) !== null;
        if (existed) hold(table, key, null);
        return existed;
      }),
    // Only reads, and only of tables this event has not written: SQL goes to the database, not to the rows held here
    sql: {
      select: (...fields: unknown[]) => ({
        from: (table: unknown) => {
          if (held.has(table)) throw new Error(`SQL read of ${nameOf(table)} after a write of the same event`);
          return db.sql.select(...fields).from(table);
        },
      }),
    },
  });

  const save = () =>
    inOrder(async () => {
      for (const [table, changed] of held) {
        for (const [id, row] of changed) {
          if (row) await db.insert(table).values(row).onConflictDoUpdate(row);
          else await db.delete(table, { [keyColumnOf(table)]: id });
        }
      }
    });

  return { rows, save };
};
