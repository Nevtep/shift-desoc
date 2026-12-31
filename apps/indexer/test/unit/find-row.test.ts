import { expect, test } from "vitest";

import { findRow } from "../../src/store/find-row";

const table = { name: "t" };

// Models the real Ponder 0.7 indexing store: find/insert/update/delete/sql only, no select().
const storeWith = (row: unknown) => ({
  find: async (_t: unknown, key: { id: string }) => (key.id === "k1" ? row : null),
  insert: () => undefined,
  update: () => undefined,
  delete: () => undefined,
  sql: {},
});

test("findRow returns the row for an existing primary key", async () => {
  expect(await findRow(storeWith({ id: "k1", v: 1 }), table, "k1")).toEqual({ id: "k1", v: 1 });
});

test("findRow normalizes a missing row (null or undefined) to null", async () => {
  expect(await findRow(storeWith(null), table, "nope")).toBeNull();
  expect(await findRow({ find: async () => undefined } as any, table, "x")).toBeNull();
});
