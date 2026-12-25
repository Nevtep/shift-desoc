import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";

import { requests, treasurySafeAddresses } from "../../ponder.schema";
import { ponder } from "../../src/ponder";
import { InconsistentEvent } from "../../src/store/event-rows";
import { createFakeDb, fakeEvent } from "../support/fake-indexing-db";
import { emit } from "../support/ponder-stub";

// SHI-350: what reaches a handler is cleaned in src/ponder.ts, the only file that may see Ponder's own registry. What
// handlers write is in test/integration/unstorable-values.test.ts, against Postgres.
const SRC = join(__dirname, "../../src");

test("only src/ponder.ts imports Ponder's registry, so no handler can receive an uncleaned text", () => {
  const files = (readdirSync(SRC, { recursive: true }) as string[]).filter((file) => /\.(ts|js)$/.test(file));
  expect(files.filter((file) => readFileSync(join(SRC, file), "utf8").includes("@/generated"))).toEqual(["ponder.ts"]);
});

test("a handler receives every text of the event and of its reads without null characters", async () => {
  const readContract = vi.fn().mockResolvedValue(["\u0000a", { uri: "b\u0000", amount: 1n }]);
  const handler = vi.fn();
  ponder.on("RequestHub:RequestCreated", async ({ event, context }: any) => {
    handler(event.args, await context.client.readContract({ functionName: "getRequest" }));
  });
  const event = fakeEvent({ cid: "a\u0000b", tags: ["\u0000"], struct: { list: [{ text: "\u0000c\u0000" }] }, id: 1n, flag: true });
  await emit("RequestHub:RequestCreated", event, { db: createFakeDb(), client: { readContract } });
  expect(handler).toHaveBeenCalledWith({ cid: "ab", tags: [""], struct: { list: [{ text: "c" }] }, id: 1n, flag: true }, ["a", { uri: "b", amount: 1n }]);
  expect(readContract).toHaveBeenCalledWith({ functionName: "getRequest" });
});

/** Runs a handler over a store, through the wrapper. */
const run = async (handler: (db: any) => Promise<unknown>, db = createFakeDb()) => {
  ponder.on("RequestHub:RequestCreated", ({ context }: any) => handler(context.db) as Promise<void>);
  await emit("RequestHub:RequestCreated", fakeEvent({}), { db });
  return db;
};
const SAFES = treasurySafeAddresses;

test("a key is cleaned in every operation, so a handler finds the row it wrote", async () => {
  const db = createFakeDb();
  await db.insert(SAFES).values({ safe: "ab", communityId: 1 });
  const found = vi.fn();
  await run(async (rows) => {
    found(await rows.find(SAFES, { safe: "a\u0000b" }));
    await rows.update(SAFES, { safe: "\u0000ab" }).set({ communityId: 2 });
  }, db);
  expect(found).toHaveBeenCalledWith({ safe: "ab", communityId: 1 });
  expect(db.__rows(SAFES)).toEqual([{ safe: "ab", communityId: 2 }]);
  await run((rows) => rows.delete(SAFES, { safe: "ab\u0000" }), db);
  expect(db.__rows(SAFES)).toEqual([]);
});

// SHI-355: the rows of an event are written together, when its handler ends.
test("a handler sees its own writes before they are in the store, also when it starts several at once", async () => {
  const db = createFakeDb();
  await run(async (rows) => {
    await rows.insert(SAFES).values([{ safe: "a", communityId: 1 }, { safe: "b", communityId: 1 }]);
    const add = () => rows.update(SAFES, { safe: "a" }).set((row: any) => ({ communityId: row.communityId + 1 }));
    await Promise.all([add(), add()]);
    await rows.insert(SAFES).values({ safe: "a", communityId: 9 }).onConflictDoNothing();
    expect(await rows.delete(SAFES, { safe: "b" })).toBe(true);
    expect([await rows.find(SAFES, { safe: "a" }), await rows.find(SAFES, { safe: "b" })]).toEqual([{ safe: "a", communityId: 3 }, null]);
    expect(db.__rows(SAFES)).toEqual([]);
  }, db);
  expect(db.__rows(SAFES)).toEqual([{ safe: "a", communityId: 3 }]);
});

test("a mistake in a handler and a failing database stop the indexer: only a wrong event is skipped", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const db = createFakeDb();
  const write = (rows: any) => rows.insert(SAFES).values({ safe: "a", communityId: 1 });
  const broken = async (rows: any) => {
    await write(rows);
    (undefined as any).toLowerCase();
  };
  await expect(run(broken, db)).rejects.toThrow(TypeError);
  await expect(run(write, { ...db, insert: () => { throw new Error("connection terminated"); } })).rejects.toThrow("connection terminated");
  await expect(run(write, { ...db, find: async () => { throw new Error("connection terminated"); } })).rejects.toThrow("connection terminated");
  expect(logged).not.toHaveBeenCalled();

  await run((rows) => rows.insert(requests).values({ id: "1:1" }), db); // a column without its value
  expect(logged).toHaveBeenCalledTimes(1);
  expect([db.__rows(SAFES), db.__rows(requests)]).toEqual([[], []]);
  logged.mockRestore();
});

test("SQL cannot write, nor read a table the same event wrote", async () => {
  const from = vi.fn(() => "rows");
  const db = { ...createFakeDb(), sql: { select: () => ({ from }), update: vi.fn() } };
  await run(async (rows) => {
    expect(rows.sql.update).toBeUndefined();
    expect(rows.sql.select().from(SAFES)).toBe("rows");
    await rows.insert(SAFES).values({ safe: "a", communityId: 1 });
    expect(() => rows.sql.select().from(SAFES)).toThrow("after a write of the same event");
  }, db);
});

test("work left for after the event runs once its rows are saved, and its failure is not a skip of the event (SHI-359)", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const db = createFakeDb();
  ponder.on("RequestHub:RequestCreated", async ({ context }: any) => {
    await context.db.insert(SAFES).values({ safe: "a", communityId: 1 });
    context.later(async () => {
      expect(db.__rows(SAFES)).toEqual([{ safe: "a", communityId: 1 }]);
      throw new InconsistentEvent("a past log that cannot be applied");
    });
  });
  await expect(emit("RequestHub:RequestCreated", fakeEvent({}), { db })).rejects.toThrow("a past log that cannot be applied");
  expect(logged).not.toHaveBeenCalled(); // the event was applied: it is not logged as skipped
  expect(db.__rows(SAFES)).toEqual([{ safe: "a", communityId: 1 }]);
  logged.mockRestore();
});
