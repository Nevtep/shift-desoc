import { describe, expect, it } from "vitest";

import { credentialApplications, credentials } from "../../ponder.schema";
import {
  buildCredentialApplicationId,
  projectCredentialApplied,
  projectCredentialIssued,
} from "../../src/credentials/projection";

// Minimal in-memory stand-in for Ponder's context.db (insert/update/select by id).
const createDb = () => {
  const tables = new Map<unknown, Map<string, Record<string, unknown>>>([
    [credentials, new Map()],
    [credentialApplications, new Map()],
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
const COURSE = "0x" + "11".repeat(32);
const meta = (n: number) => ({ txHash: `0xTX${n}`, blockNumber: BigInt(100 + n), occurredAt: new Date(Date.UTC(2026, 0, n)) });

describe("credential applications projection", () => {
  it("builds ids from community and app id", () => {
    expect(buildCredentialApplicationId(3, 7n)).toBe("3:7");
  });

  it("records a pending application with lowercase addresses and course id", async () => {
    const db = createDb();
    await projectCredentialApplied(db, { communityId: 3, appId: 7n, applicant: A, courseId: COURSE.toUpperCase().replace("0X", "0x"), ...meta(1) });
    expect(await db.find(credentialApplications, { id: "3:7" })).toMatchObject({
      communityId: 3, appId: 7n, applicant: A.toLowerCase(), courseId: COURSE, status: "pending", tokenId: null, appliedAt: meta(1).occurredAt,
    });
  });

  it("a replayed application does not reset its status", async () => {
    const db = createDb();
    await projectCredentialApplied(db, { communityId: 3, appId: 7n, applicant: A, courseId: COURSE, ...meta(1) });
    await projectCredentialIssued(db, { communityId: 3, tokenId: 9n, appId: 7n, holder: A, courseId: COURSE, ...meta(2) });
    await projectCredentialApplied(db, { communityId: 3, appId: 7n, applicant: A, courseId: COURSE, ...meta(1) });
    expect(await db.find(credentialApplications, { id: "3:7" })).toMatchObject({ status: "approved", tokenId: 9n });
  });

  it("issuing links the credential token and marks the application approved", async () => {
    const db = createDb();
    await projectCredentialApplied(db, { communityId: 3, appId: 7n, applicant: A, courseId: COURSE, ...meta(1) });
    await projectCredentialIssued(db, { communityId: 3, tokenId: 9n, appId: 7n, holder: A, courseId: COURSE, ...meta(2) });
    expect(await db.find(credentialApplications, { id: "3:7" })).toMatchObject({ status: "approved", tokenId: 9n, updatedAtBlock: 102n });
    expect(await db.find(credentials, { id: "3:9" })).toMatchObject({ status: "issued" });
  });

  it("a direct grant without an application leaves no application row", async () => {
    const db = createDb();
    await projectCredentialIssued(db, { communityId: 3, tokenId: 9n, appId: 0n, holder: A, courseId: COURSE, ...meta(2) });
    expect(db.tables.get(credentialApplications)!.size).toBe(0);
    expect(await db.find(credentials, { id: "3:9" })).toMatchObject({ status: "issued" });
  });
});
