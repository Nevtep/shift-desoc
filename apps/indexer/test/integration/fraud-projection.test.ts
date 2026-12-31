import { describe, expect, it } from "vitest";

import { fraudReports, jurorSelections } from "../../ponder.schema";
import {
  buildFraudReportId,
  buildFraudReportsResponse,
  buildJurorSelectionId,
  projectFraudReport,
  projectJurorSelection,
} from "../../src/verifiers/fraud";

// Minimal in-memory stand-in for Ponder's context.db (insert/update/select by id).
const createDb = () => {
  const tables = new Map<unknown, Map<string, Record<string, unknown>>>([
    [jurorSelections, new Map()],
    [fraudReports, new Map()],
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

const J1 = "0xAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaa";
const J2 = "0xBBBBbbbbBBBBbbbbBBBBbbbbBBBBbbbbBBBBbbbb";
const T = (n: number) => new Date(Date.UTC(2026, 0, n));
const meta = (n: number) => ({ txHash: `0xTX${n}`, logIndex: n, blockNumber: BigInt(100 + n), occurredAt: T(n) });

describe("juror selection and fraud projection", () => {
  it("builds ids", () => {
    expect(buildJurorSelectionId(3, 7)).toBe("3:7");
    expect(buildFraudReportId("0xTX1", 2)).toBe("0xtx1:2");
  });

  it("records the selection with block, seed, mode and total power", async () => {
    const db = createDb();
    await projectJurorSelection(db, { communityId: 3, engagementId: 7, jurors: [J1, J2], powers: [100n, 50n], seed: 123456789012345678901234567890n, weighted: true, ...meta(1) });
    expect(await db.find(jurorSelections, { id: "3:7" })).toMatchObject({
      jurorCount: 2, totalPower: 150n, seed: "123456789012345678901234567890", weighted: true, selectedAtBlock: 101n, selectedTxHash: "0xTX1",
    });
  });

  it("a re-selection for the same engagement replaces the previous one", async () => {
    const db = createDb();
    await projectJurorSelection(db, { communityId: 3, engagementId: 7, jurors: [J1], powers: [10n], seed: 1n, weighted: false, ...meta(1) });
    await projectJurorSelection(db, { communityId: 3, engagementId: 7, jurors: [J1, J2], powers: [10n, 10n], seed: 2n, weighted: false, ...meta(2) });
    expect(await db.find(jurorSelections, { id: "3:7" })).toMatchObject({ jurorCount: 2, seed: "2" });
  });

  it("stores a fraud report with lowercase offenders and the evidence CID", async () => {
    const db = createDb();
    await projectFraudReport(db, { communityId: 3, engagementId: 7, offenders: [J1, J2], evidenceCid: "bafyEvidence", ...meta(3) });
    const row = await db.find(fraudReports, { id: buildFraudReportId("0xTX3", 3) });
    expect(row).toMatchObject({ communityId: 3, engagementId: 7, evidenceCid: "bafyEvidence", reportedAtBlock: 103n });
    expect(JSON.parse(row.offenders)).toEqual([J1.toLowerCase(), J2.toLowerCase()]);
  });

  it("a replayed report does not duplicate", async () => {
    const db = createDb();
    await projectFraudReport(db, { communityId: 3, engagementId: 7, offenders: [J1], evidenceCid: "c", ...meta(3) });
    await projectFraudReport(db, { communityId: 3, engagementId: 7, offenders: [J1], evidenceCid: "c", ...meta(3) });
    expect(db.tables.get(fraudReports)!.size).toBe(1);
  });

  it("response marks each offender's current status and whether the report is resolved by bans", () => {
    const reports = [
      { id: "a", communityId: 3, engagementId: 7, offenders: JSON.stringify([J1.toLowerCase(), J2.toLowerCase()]), evidenceCid: "c1", reportedAtBlock: 5n, txHash: "0x1", logIndex: 0, reportedAt: T(1) },
      { id: "b", communityId: 3, engagementId: 8, offenders: JSON.stringify([J1.toLowerCase()]), evidenceCid: "c2", reportedAtBlock: 6n, txHash: "0x2", logIndex: 0, reportedAt: T(2) },
    ];
    const roster = [
      { verifier: J1.toLowerCase(), isBanned: true, power: 0n },
      { verifier: J2.toLowerCase(), isBanned: false, power: 40n },
    ];
    const res = buildFraudReportsResponse(3, reports as any, roster as any);
    expect(res.items[0]).toMatchObject({ id: "b", resolved: true });
    expect(res.items[1].offenders).toEqual([
      { address: J1.toLowerCase(), status: "BANNED" },
      { address: J2.toLowerCase(), status: "ACTIVE" },
    ]);
    expect(res.items[1].resolved).toBe(false);
  });

  it("an offender the roster has never seen is unknown, not invented", () => {
    const reports = [{ id: "a", communityId: 3, engagementId: 7, offenders: JSON.stringify([J1.toLowerCase()]), evidenceCid: "c", reportedAtBlock: 5n, txHash: "0x1", logIndex: 0, reportedAt: T(1) }];
    const res = buildFraudReportsResponse(3, reports as any, []);
    expect(res.items[0].offenders[0]).toEqual({ address: J1.toLowerCase(), status: "UNKNOWN" });
    expect(res.items[0].resolved).toBe(false);
  });
});
