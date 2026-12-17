import { describe, expect, it } from "vitest";
import { stringToHex } from "viem";

import { positionApplications, positionTypes, positions } from "../../ponder.schema";
import {
  buildApplicationKey,
  buildPositionKey,
  buildPositionTypeKey,
  projectPositionApplied,
  projectPositionAssigned,
  projectPositionClosed,
  projectPositionTypeDefined,
  projectPositionTypeMembershipGrantSet,
} from "../../src/positions/projection";

// Minimal in-memory stand-in for Ponder's context.db (insert/update/select by id).
const createDb = () => {
  const tables = new Map<unknown, Map<string, Record<string, unknown>>>([
    [positionTypes, new Map()],
    [positionApplications, new Map()],
    [positions, new Map()],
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

const HOLDER = "0xAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaa";
const ROLE = stringToHex("moderator", { size: 32 });
const T = (n: number) => new Date(Date.UTC(2026, 0, n));
const meta = (n: number) => ({ txHash: `0xtx${n}`, blockNumber: BigInt(100 + n), occurredAt: T(n) });

describe("positions projection", () => {
  it("builds community-scoped ids", () => {
    expect(buildPositionKey(3, 9n)).toBe("3:9");
    expect(buildApplicationKey(3, 4n)).toBe("3:4");
    expect(buildPositionTypeKey(3, ROLE.toUpperCase().replace("0X", "0x"))).toBe(`3:${ROLE}`);
  });

  it("defining a position type again updates points and activation", async () => {
    const db = createDb();
    await projectPositionTypeDefined(db, { communityId: 3, roleTypeId: ROLE, points: 10, active: true, ...meta(1) });
    await projectPositionTypeDefined(db, { communityId: 3, roleTypeId: ROLE, points: 25, active: false, ...meta(2) });
    expect(await db.find(positionTypes, { id: buildPositionTypeKey(3, ROLE) })).toMatchObject({ points: 25, active: false, roleTypeId: ROLE });
  });

  it("the membership grant starts at zero, is set on its own and survives a redefinition", async () => {
    const db = createDb();
    await projectPositionTypeDefined(db, { communityId: 3, roleTypeId: ROLE, points: 10, active: true, ...meta(1) });
    expect(await db.find(positionTypes, { id: buildPositionTypeKey(3, ROLE) })).toMatchObject({ membershipGrant: 0n });
    await projectPositionTypeMembershipGrantSet(db, { communityId: 3, roleTypeId: ROLE, amount: 7n * 10n ** 18n, ...meta(2) });
    await projectPositionTypeDefined(db, { communityId: 3, roleTypeId: ROLE, points: 25, active: true, ...meta(3) });
    expect(await db.find(positionTypes, { id: buildPositionTypeKey(3, ROLE) })).toMatchObject({ points: 25, membershipGrant: 7n * 10n ** 18n });
  });

  it("an application is pending, then assigned with its position token", async () => {
    const db = createDb();
    await projectPositionApplied(db, { communityId: 3, appId: 4n, applicant: HOLDER, roleTypeId: ROLE, ...meta(1) });
    expect(await db.find(positionApplications, { id: "3:4" })).toMatchObject({ status: "pending", applicant: HOLDER.toLowerCase(), positionTokenId: null });
    await projectPositionAssigned(db, { communityId: 3, appId: 4n, applicant: HOLDER, positionTokenId: 9n, ...meta(2) });
    expect(await db.find(positionApplications, { id: "3:4" })).toMatchObject({ status: "approved", positionTokenId: 9n });
    expect(await db.find(positions, { id: "3:9" })).toMatchObject({
      status: "assigned", holder: HOLDER.toLowerCase(), roleTypeId: ROLE, appId: 4n, outcome: null, roleTokenId: null,
    });
  });

  it("an assignment for an application the indexer never saw still records the position", async () => {
    const db = createDb();
    await projectPositionAssigned(db, { communityId: 3, appId: 8n, applicant: HOLDER, positionTokenId: 12n, ...meta(2) });
    expect(await db.find(positions, { id: "3:12" })).toMatchObject({ status: "assigned", roleTypeId: null });
  });

  it("closing records outcome and the derived ROLE token only on success", async () => {
    const db = createDb();
    await projectPositionApplied(db, { communityId: 3, appId: 4n, applicant: HOLDER, roleTypeId: ROLE, ...meta(1) });
    await projectPositionAssigned(db, { communityId: 3, appId: 4n, applicant: HOLDER, positionTokenId: 9n, ...meta(2) });
    await projectPositionClosed(db, { communityId: 3, positionTokenId: 9n, outcome: 0, endedAt: 1_700_000_000n, roleTokenId: 21n, ...meta(3) });
    expect(await db.find(positions, { id: "3:9" })).toMatchObject({ status: "closed", outcome: "SUCCESS", roleTokenId: 21n });

    await projectPositionApplied(db, { communityId: 3, appId: 5n, applicant: HOLDER, roleTypeId: ROLE, ...meta(4) });
    await projectPositionAssigned(db, { communityId: 3, appId: 5n, applicant: HOLDER, positionTokenId: 10n, ...meta(5) });
    await projectPositionClosed(db, { communityId: 3, positionTokenId: 10n, outcome: 2, endedAt: 1_700_000_100n, roleTokenId: 0n, ...meta(6) });
    expect(await db.find(positions, { id: "3:10" })).toMatchObject({ status: "closed", outcome: "NEGATIVE", roleTokenId: null });
  });

  it("ignores a close for an unknown position and never reopens a closed one", async () => {
    const db = createDb();
    await projectPositionClosed(db, { communityId: 3, positionTokenId: 77n, outcome: 1, endedAt: 1n, roleTokenId: 0n, ...meta(2) });
    expect(await db.find(positions, { id: "3:77" })).toBeNull();
    await projectPositionAssigned(db, { communityId: 3, appId: 4n, applicant: HOLDER, positionTokenId: 9n, ...meta(1) });
    await projectPositionClosed(db, { communityId: 3, positionTokenId: 9n, outcome: 1, endedAt: 1n, roleTokenId: 0n, ...meta(2) });
    await projectPositionAssigned(db, { communityId: 3, appId: 4n, applicant: HOLDER, positionTokenId: 9n, ...meta(1) });
    expect((await db.find(positions, { id: "3:9" })).status).toBe("closed");
  });
});
