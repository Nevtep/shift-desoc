import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";

import { ponder } from "../../src/ponder";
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
