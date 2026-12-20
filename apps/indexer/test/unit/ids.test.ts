import { expect, test, vi } from "vitest";

import * as schema from "../../ponder.schema";
import { ponder } from "../../src/ponder";
import { isQuantity } from "../../src/store/ids";
import { createFakeDb, fakeEvent } from "../support/fake-indexing-db";
import { emit } from "../support/ponder-stub";

const integers = Object.entries<any>(schema).flatMap(([name, table]) =>
  Object.entries<any>(table)
    .filter(([, column]) => column?.columnType === "PgInteger")
    .map(([column]) => ({ name, table, column }))
);
const isId = ({ table, column }: (typeof integers)[number]) => table[column].primary || /id$/i.test(column);

// A new integer column fails here until someone decides: an amount goes in src/store/ids.ts, and a part of a key or
// a reference without "Id" in its name goes in this list.
test("every integer column is an id by its name, an amount, or a known part of a key", () => {
  expect(integers.length).toBeGreaterThan(100);
  expect(integers.filter((one) => isId(one) && isQuantity(one.table, one.column))).toEqual([]);
  const others = integers.filter((one) => !isId(one) && !isQuantity(one.table, one.column) && !/logIndex$/i.test(one.column));
  expect(others.map(({ name, column }) => `${name}.${column}`).sort()).toEqual([
    "draftVersions.versionNumber",
    "investorApprovals.kind",
    "milestoneObjections.tranche",
    "proposalVotes.optionIndex",
    "proposals.multiChoiceWinner",
    "roundDisputes.tranche",
    "roundMilestones.tranche",
  ]);
});

test("an id out of range skips the event, in every column that is not an amount", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  for (const { name, table, column } of integers.filter((one) => !isQuantity(one.table, one.column))) {
    logged.mockClear();
    ponder.on("RequestHub:RequestCreated", ({ context }: any) => context.db.insert(table).values({ [column]: 2 ** 31 }));
    await emit("RequestHub:RequestCreated", fakeEvent({}), { db: createFakeDb() });
    expect(logged, `${name}.${column}`).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ reason: expect.stringContaining(`${column} is an id out of range`) }));
  }
  logged.mockRestore();
});
