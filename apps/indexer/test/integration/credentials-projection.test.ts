import { describe, expect, it } from "vitest";
import { encodeAbiParameters, stringToHex } from "viem";

import { credentialApplications, credentialCourses, credentials } from "../../ponder.schema";
import {
  buildCourseKey,
  buildCredentialId,
  decodeRevocationReason,
  projectCourseActivation,
  projectCourseDefined,
  projectCredentialIssued,
  projectCredentialRevoked,
} from "../../src/credentials/projection";

// Minimal in-memory stand-in for Ponder's context.db (insert/update/select by id).
const createDb = () => {
  const tables = new Map<unknown, Map<string, Record<string, unknown>>>([
    [credentials, new Map()],
    [credentialCourses, new Map()],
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

const HOLDER = "0xAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaa";
const VERIFIER = "0xBBBBbbbbBBBBbbbbBBBBbbbbBBBBbbbbBBBBbbbb";
const COURSE = stringToHex("solidity-101", { size: 32 });
const T = (n: number) => new Date(Date.UTC(2026, 0, n));
const meta = (n: number) => ({ txHash: `0xtx${n}`, blockNumber: BigInt(100 + n), occurredAt: T(n) });

describe("credentials projection", () => {
  it("builds community-scoped ids", () => {
    expect(buildCredentialId(3, 9n)).toBe("3:9");
    expect(buildCourseKey(3, COURSE.toUpperCase().replace("0X", "0x"))).toBe(`3:${COURSE.toLowerCase()}`);
  });

  it("defines a course and toggles its activation", async () => {
    const db = createDb();
    await projectCourseDefined(db, { communityId: 3, courseId: COURSE, verifier: VERIFIER, active: true, ...meta(1) });
    expect(await db.find(credentialCourses, { id: buildCourseKey(3, COURSE) })).toMatchObject({
      communityId: 3, courseId: COURSE.toLowerCase(), verifier: VERIFIER.toLowerCase(), active: true,
    });
    await projectCourseActivation(db, { communityId: 3, courseId: COURSE, active: false, ...meta(2) });
    expect((await db.find(credentialCourses, { id: buildCourseKey(3, COURSE) })).active).toBe(false);
  });

  it("ignores an activation for a course it has not seen", async () => {
    const db = createDb();
    await projectCourseActivation(db, { communityId: 3, courseId: COURSE, active: false, ...meta(2) });
    expect(await db.find(credentialCourses, { id: buildCourseKey(3, COURSE) })).toBeNull();
  });

  it("issues a credential for the holder and revokes it with the decoded reason", async () => {
    const db = createDb();
    await projectCredentialIssued(db, { communityId: 3, tokenId: 9n, appId: 4n, holder: HOLDER, courseId: COURSE, ...meta(1) });
    expect(await db.find(credentials, { id: "3:9" })).toMatchObject({
      status: "issued", holder: HOLDER.toLowerCase(), tokenId: 9n, appId: 4n, courseId: COURSE.toLowerCase(), revokedAt: null,
    });
    const metadata = encodeAbiParameters([{ type: "bytes32" }, { type: "bytes" }], [COURSE, stringToHex("left the guild")]);
    await projectCredentialRevoked(db, { communityId: 3, tokenId: 9n, metadata, ...meta(2) });
    expect(await db.find(credentials, { id: "3:9" })).toMatchObject({
      status: "revoked", revocationReason: "left the guild", revokedTxHash: "0xtx2", revokedAt: T(2),
    });
  });

  it("a replayed issue does not resurrect a revoked credential", async () => {
    const db = createDb();
    await projectCredentialIssued(db, { communityId: 3, tokenId: 9n, appId: 4n, holder: HOLDER, courseId: COURSE, ...meta(1) });
    await projectCredentialRevoked(db, { communityId: 3, tokenId: 9n, metadata: "0x", ...meta(2) });
    await projectCredentialIssued(db, { communityId: 3, tokenId: 9n, appId: 4n, holder: HOLDER, courseId: COURSE, ...meta(1) });
    expect((await db.find(credentials, { id: "3:9" })).status).toBe("revoked");
  });

  it("ignores a revocation for an unknown token", async () => {
    const db = createDb();
    await projectCredentialRevoked(db, { communityId: 3, tokenId: 77n, metadata: "0x", ...meta(2) });
    expect(await db.find(credentials, { id: "3:77" })).toBeNull();
  });

  it("decodes revocation reasons and tolerates malformed metadata", () => {
    const ok = encodeAbiParameters([{ type: "bytes32" }, { type: "bytes" }], [COURSE, stringToHex("fraud")]);
    expect(decodeRevocationReason(ok)).toBe("fraud");
    expect(decodeRevocationReason("0x")).toBeNull();
    expect(decodeRevocationReason("0x1234")).toBeNull();
  });
});
