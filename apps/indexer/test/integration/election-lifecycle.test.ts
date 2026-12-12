import { describe, expect, it } from "vitest";

import { electionCandidates, electionVotes, verifierElections } from "../../ponder.schema";
import {
  buildCandidateId,
  buildElectionId,
  buildElectionsResponse,
  deriveElectionPhase,
  projectCandidateApplied,
  projectElectionCreated,
  projectElectionFinalized,
  projectElectionVoteCast,
} from "../../src/verifiers/election-lifecycle";

// Minimal in-memory stand-in for Ponder's context.db (insert/update/select by id).
const createDb = () => {
  const tables = new Map<unknown, Map<string, Record<string, unknown>>>([
    [verifierElections, new Map()],
    [electionCandidates, new Map()],
    [electionVotes, new Map()],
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

const C1 = "0xAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaa";
const C2 = "0xBBBBbbbbBBBBbbbbBBBBbbbbBBBBbbbbBBBBbbbb";
const V1 = "0xCCCCccccCCCCccccCCCCccccCCCCccccCCCCcccc";
const V2 = "0xDDDDddddDDDDddddDDDDddddDDDDddddDDDDdddd";
const meta = (n: number) => ({ txHash: `0xTX${n}`, logIndex: n, blockNumber: BigInt(100 + n), occurredAt: new Date(Date.UTC(2026, 0, n)) });
const create = (db: any, over: Record<string, unknown> = {}) =>
  projectElectionCreated(db, { communityId: 3, electionId: 1n, seats: 2, applyEnd: 1000n, voteEnd: 2000n, termDuration: 500n, snapshot: 77n, metadataCid: "bafyRules", ...meta(1), ...over } as any);

describe("election lifecycle projection", () => {
  it("builds ids", () => {
    expect(buildElectionId(3, 1n)).toBe("3:1");
    expect(buildCandidateId(3, 1n, C1)).toBe(`3:1:${C1.toLowerCase()}`);
  });

  it("records an election with its windows, snapshot and rules CID", async () => {
    const db = createDb();
    await create(db);
    expect(await db.find(verifierElections, { id: "3:1" })).toMatchObject({
      seats: 2, applyEnd: 1000n, voteEnd: 2000n, termDuration: 500n, snapshot: 77n, metadataCid: "bafyRules", finalized: false, winners: "[]",
    });
  });

  it("records candidates with lowercase address and platform CID, ignoring replays", async () => {
    const db = createDb();
    await create(db);
    await projectCandidateApplied(db, { communityId: 3, electionId: 1n, candidate: C1, platformCid: "bafyP1", ...meta(2) });
    await projectCandidateApplied(db, { communityId: 3, electionId: 1n, candidate: C1, platformCid: "bafyP1", ...meta(2) });
    expect(db.tables.get(electionCandidates)!.size).toBe(1);
    expect(await db.find(electionCandidates, { id: buildCandidateId(3, 1n, C1) })).toMatchObject({ candidate: C1.toLowerCase(), platformCid: "bafyP1", tally: 0n });
  });

  it("adds each vote's weight to the candidate tally once, even if the event replays", async () => {
    const db = createDb();
    await create(db);
    await projectCandidateApplied(db, { communityId: 3, electionId: 1n, candidate: C1, platformCid: "p1", ...meta(2) });
    await projectElectionVoteCast(db, { communityId: 3, electionId: 1n, voter: V1, candidate: C1, weight: 30n, ...meta(3) });
    await projectElectionVoteCast(db, { communityId: 3, electionId: 1n, voter: V1, candidate: C1, weight: 30n, ...meta(3) });
    await projectElectionVoteCast(db, { communityId: 3, electionId: 1n, voter: V2, candidate: C1, weight: 12n, ...meta(4) });
    expect((await db.find(electionCandidates, { id: buildCandidateId(3, 1n, C1) })).tally).toBe(42n);
    expect(db.tables.get(electionVotes)!.size).toBe(2);
  });

  it("marks the election finalized with its winners and term end", async () => {
    const db = createDb();
    await create(db);
    await projectElectionFinalized(db, { communityId: 3, electionId: 1n, winners: [C2, C1], termEnd: 9000n, ...meta(5) });
    expect(await db.find(verifierElections, { id: "3:1" })).toMatchObject({ finalized: true, termEnd: 9000n });
    expect(JSON.parse((await db.find(verifierElections, { id: "3:1" })).winners)).toEqual([C2.toLowerCase(), C1.toLowerCase()]);
  });
});

describe("deriveElectionPhase", () => {
  const e = { applyEnd: 1000n, voteEnd: 2000n, finalized: false };
  it("follows the contract's boundaries", () => {
    expect(deriveElectionPhase(e, 1000n)).toBe("applying");
    expect(deriveElectionPhase(e, 1001n)).toBe("voting");
    expect(deriveElectionPhase(e, 2000n)).toBe("voting");
    expect(deriveElectionPhase(e, 2001n)).toBe("awaiting_finalize");
    expect(deriveElectionPhase({ ...e, finalized: true }, 500n)).toBe("finalized");
  });
});

describe("buildElectionsResponse", () => {
  it("lists elections newest first with phase, candidates sorted by tally, and voter count", () => {
    const elections = [
      { id: "3:1", communityId: 3, electionId: 1n, seats: 2, applyEnd: 1000n, voteEnd: 2000n, termDuration: 500n, snapshot: 77n, metadataCid: "r", finalized: true, winners: JSON.stringify([C1.toLowerCase()]), termEnd: 9000n, createdAtBlock: 1n, createdTxHash: "0x", createdAt: new Date(0), updatedAtBlock: 1n },
      { id: "3:2", communityId: 3, electionId: 2n, seats: 1, applyEnd: 5000n, voteEnd: 6000n, termDuration: 500n, snapshot: 80n, metadataCid: "r2", finalized: false, winners: "[]", termEnd: null, createdAtBlock: 2n, createdTxHash: "0x", createdAt: new Date(0), updatedAtBlock: 2n },
    ];
    const candidates = [
      { id: "a", communityId: 3, electionId: 1n, candidate: C1.toLowerCase(), platformCid: "p1", tally: 40n, appliedAt: new Date(0), updatedAtBlock: 1n },
      { id: "b", communityId: 3, electionId: 1n, candidate: C2.toLowerCase(), platformCid: "p2", tally: 90n, appliedAt: new Date(0), updatedAtBlock: 1n },
    ];
    const votes = [{ id: "v1", communityId: 3, electionId: 1n }, { id: "v2", communityId: 3, electionId: 1n }];
    const res = buildElectionsResponse(3, elections as any, candidates as any, votes as any, 5500n);
    expect(res.items.map((i) => i.electionId)).toEqual([2n, 1n]);
    expect(res.items[0]).toMatchObject({ phase: "voting", candidates: [], voterCount: 0 });
    expect(res.items[1]).toMatchObject({ phase: "finalized", voterCount: 2, winners: [C1.toLowerCase()] });
    expect(res.items[1].candidates.map((c) => c.candidate)).toEqual([C2.toLowerCase(), C1.toLowerCase()]);
    expect(res.items[1].candidates[0]).toMatchObject({ tally: 90n, elected: false });
    expect(res.items[1].candidates[1]).toMatchObject({ tally: 40n, elected: true });
  });
});
