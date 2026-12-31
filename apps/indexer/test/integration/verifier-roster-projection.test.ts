import { describe, expect, it } from "vitest";

import { verifierEvents, verifiers } from "../../ponder.schema";
import {
  buildVerifierEventId,
  buildVerifierId,
  deriveVerifierStatus,
  projectVerifierGranted,
  projectVerifierPowerAdjusted,
  projectVerifierRevoked,
  projectVerifierSetUpdated,
  projectVerifierUnbanned,
  projectVerifiersBanned,
} from "../../src/verifiers/projection";

// Minimal in-memory stand-in for Ponder's context.db (insert/update/select by id).
const createDb = () => {
  const tables = new Map<unknown, Map<string, Record<string, unknown>>>([
    [verifiers, new Map()],
    [verifierEvents, new Map()],
  ]);
  const rows = (table: unknown) => tables.get(table)!;
  const db: any = {
    tables,
    insert(table: unknown) {
      return {
        values(row: Record<string, unknown>) {
          const upsert = (patch: Record<string, unknown> | null) => {
            const id = row.id as string;
            const existing = rows(table).get(id);
            if (!existing) rows(table).set(id, { ...row });
            else if (patch) rows(table).set(id, { ...existing, ...patch });
          };
          return {
            onConflictDoUpdate: (patch: Record<string, unknown> | ((r: any) => Record<string, unknown>)) =>
              upsert(typeof patch === "function" ? patch(rows(table).get(row.id as string) ?? row) : patch),
            onConflictDoNothing: () => upsert(null),
          };
        },
      };
    },
    update(table: unknown, key: { id: string }) {
      return {
        set(patch: Record<string, unknown> | ((r: any) => Record<string, unknown>)) {
          const existing = rows(table).get(key.id);
          if (!existing) throw new Error(`no record ${key.id}`);
          rows(table).set(key.id, { ...existing, ...(typeof patch === "function" ? patch(existing) : patch) });
        },
      };
    },
    find: async (table: unknown, key: { id: string }) => rows(table).get(key.id) ?? null,
    snapshot: () =>
      JSON.stringify([...tables.values()].map((t) => [...t.entries()]), (_k, v) => (typeof v === "bigint" ? `${v}n` : v)),
  };
  return db;
};

const A = "0xAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaa";
const B = "0xBBBBbbbbBBBBbbbbBBBBbbbbBBBBbbbbBBBBbbbb";
const T = (n: number) => new Date(Date.UTC(2026, 0, n));
const meta = (n: number) => ({ txHash: `0xtx${n}`, logIndex: 0, blockNumber: BigInt(100 + n), occurredAt: T(n) });

describe("verifier roster projection", () => {
  it("builds lowercase ids", () => {
    expect(buildVerifierId(3, A)).toBe(`3:${A.toLowerCase()}`);
    expect(buildVerifierEventId("0xTX", 2)).toBe("0xtx:2");
  });

  it("grant creates a roster row with the power and a history entry with reason", async () => {
    const db = createDb();
    await projectVerifierGranted(db, { communityId: 3, verifier: A, amount: 100n, reasonCid: "bafy1", ...meta(1) });
    const row = await db.find(verifiers, { id: buildVerifierId(3, A) });
    expect(row).toMatchObject({ communityId: 3, verifier: A.toLowerCase(), power: 100n, isBanned: false });
    const ev = await db.find(verifierEvents, { id: buildVerifierEventId("0xtx1", 0) });
    expect(ev).toMatchObject({ kind: "GRANTED", verifier: A.toLowerCase(), amount: 100n, reasonCid: "bafy1" });
  });

  it("a second grant adds to the power and a revoke subtracts it, never below zero", async () => {
    const db = createDb();
    await projectVerifierGranted(db, { communityId: 3, verifier: A, amount: 100n, reasonCid: "", ...meta(1) });
    await projectVerifierGranted(db, { communityId: 3, verifier: A, amount: 50n, reasonCid: "", ...meta(2) });
    await projectVerifierRevoked(db, { communityId: 3, verifier: A, amount: 30n, reasonCid: "", ...meta(3) });
    expect((await db.find(verifiers, { id: buildVerifierId(3, A) })).power).toBe(120n);
    await projectVerifierRevoked(db, { communityId: 3, verifier: A, amount: 500n, reasonCid: "", ...meta(4) });
    expect((await db.find(verifiers, { id: buildVerifierId(3, A) })).power).toBe(0n);
  });

  it("adminTransfer-style revoke then grant moves power between holders", async () => {
    const db = createDb();
    await projectVerifierGranted(db, { communityId: 3, verifier: A, amount: 100n, reasonCid: "", ...meta(1) });
    await projectVerifierRevoked(db, { communityId: 3, verifier: A, amount: 100n, reasonCid: "", ...meta(2), logIndex: 1 });
    await projectVerifierGranted(db, { communityId: 3, verifier: B, amount: 100n, reasonCid: "", ...meta(2), logIndex: 2 });
    expect((await db.find(verifiers, { id: buildVerifierId(3, A) })).power).toBe(0n);
    expect((await db.find(verifiers, { id: buildVerifierId(3, B) })).power).toBe(100n);
  });

  it("power adjustments, set updates and bans are recorded as history with their reason", async () => {
    const db = createDb();
    await projectVerifierGranted(db, { communityId: 3, verifier: A, amount: 100n, reasonCid: "", ...meta(1) });
    await projectVerifierPowerAdjusted(db, {
      communityId: 3, verifier: A, oldPower: 0n, newPower: 100n, reasonCid: "bafyadj", ...meta(1), logIndex: 1,
    });
    await projectVerifierSetUpdated(db, { communityId: 3, verifierCount: 2n, totalPower: 300n, reasonCid: "bafyset", ...meta(2) });
    await projectVerifiersBanned(db, { communityId: 3, offenders: [A, B], reasonCid: "bafyban", ...meta(3) });
    const kinds = [...db.tables.get(verifierEvents).values()].map((e: any) => e.kind).sort();
    expect(kinds).toEqual(["BANNED", "BANNED", "GRANTED", "POWER_ADJUSTED", "SET_UPDATED"]);
    const adjusted = await db.find(verifierEvents, { id: buildVerifierEventId("0xtx1", 1) });
    expect(adjusted).toMatchObject({ oldPower: 0n, newPower: 100n, reasonCid: "bafyadj" });
    const banned = await db.find(verifiers, { id: buildVerifierId(3, A) });
    expect(banned).toMatchObject({ isBanned: true, banReasonCid: "bafyban" });
    // a ban also creates the roster row for an offender the indexer has not seen hold power yet
    expect(await db.find(verifiers, { id: buildVerifierId(3, B) })).toMatchObject({ isBanned: true, power: 0n });
  });

  it("unban clears the flag but does not restore power", async () => {
    const db = createDb();
    await projectVerifierGranted(db, { communityId: 3, verifier: A, amount: 100n, reasonCid: "", ...meta(1) });
    await projectVerifiersBanned(db, { communityId: 3, offenders: [A], reasonCid: "bafyban", ...meta(2) });
    await projectVerifierRevoked(db, { communityId: 3, verifier: A, amount: 100n, reasonCid: "", ...meta(2), logIndex: 1 });
    await projectVerifierUnbanned(db, { communityId: 3, verifier: A, reasonCid: "bafyunban", ...meta(3) });
    expect(await db.find(verifiers, { id: buildVerifierId(3, A) })).toMatchObject({ isBanned: false, power: 0n });
  });

  it("replaying the same event is idempotent", async () => {
    const run = async () => {
      const db = createDb();
      await projectVerifierGranted(db, { communityId: 3, verifier: A, amount: 100n, reasonCid: "", ...meta(1) });
      await projectVerifiersBanned(db, { communityId: 3, offenders: [A], reasonCid: "r", ...meta(2) });
      return db.snapshot();
    };
    expect(await run()).toBe(await run());
  });
});

describe("deriveVerifierStatus", () => {
  it("maps flags and power to a chip", () => {
    expect(deriveVerifierStatus({ power: 10n, isBanned: false })).toBe("ACTIVE");
    expect(deriveVerifierStatus({ power: 10n, isBanned: true })).toBe("BANNED");
    expect(deriveVerifierStatus({ power: 0n, isBanned: true })).toBe("BANNED");
    expect(deriveVerifierStatus({ power: 0n, isBanned: false })).toBe("NOT_ELIGIBLE");
  });
});
