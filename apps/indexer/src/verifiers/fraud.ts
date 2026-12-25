import { fraudReports, jurorSelections } from "../../ponder.schema";
import { deriveVerifierStatus } from "./projection";

// `db` is Ponder's context.db; typed loosely like the other projection helpers in this indexer.
type Db = any;

type Meta = { txHash: string; logIndex: number; blockNumber: bigint; occurredAt: Date };

export const buildJurorSelectionId = (communityId: number, engagementId: number) => `${communityId}:${engagementId}`;
export const buildFraudReportId = (txHash: string, logIndex: number) => `${txHash.toLowerCase()}:${logIndex}`;

export async function projectJurorSelection(
  db: Db,
  input: { communityId: number; engagementId: number; jurors: string[]; powers: bigint[]; seed: bigint; weighted: boolean } & Meta
) {
  const values = {
    seed: input.seed.toString(),
    weighted: input.weighted,
    jurorCount: input.jurors.length,
    totalPower: input.powers.reduce((acc, p) => acc + p, 0n),
    selectedAtBlock: input.blockNumber,
    selectedTxHash: input.txHash,
    selectedAt: input.occurredAt,
  };
  await db
    .insert(jurorSelections)
    .values({ id: buildJurorSelectionId(input.communityId, input.engagementId), communityId: input.communityId, engagementId: input.engagementId, ...values })
    .onConflictDoUpdate(values);
}

export async function projectFraudReport(
  db: Db,
  input: { communityId: number; engagementId: number; offenders: string[]; evidenceCid: string } & Meta
) {
  await db
    .insert(fraudReports)
    .values({
      id: buildFraudReportId(input.txHash, input.logIndex),
      communityId: input.communityId,
      engagementId: input.engagementId,
      offenders: JSON.stringify(input.offenders.map((o) => o.toLowerCase())),
      evidenceCid: input.evidenceCid,
      reportedAtBlock: input.blockNumber,
      txHash: input.txHash,
      logIndex: input.logIndex,
      reportedAt: input.occurredAt,
    })
    .onConflictDoNothing();
}

type RosterRow = { verifier: string; isBanned: boolean; power: bigint };
type FraudRow = typeof fraudReports.$inferSelect;

export type FraudOffender = { address: string; status: "ACTIVE" | "BANNED" | "NOT_ELIGIBLE" | "UNKNOWN" };

/**
 * Fraud reports newest first, each offender with its current roster status. A report counts as
 * resolved only when every offender is banned; offenders the roster has never seen stay UNKNOWN.
 */
export function buildFraudReportsResponse(communityId: number, reports: FraudRow[], roster: RosterRow[]) {
  const byAddress = new Map(roster.map((r) => [r.verifier.toLowerCase(), r]));
  const items = [...reports]
    .sort((a, b) => (a.reportedAtBlock === b.reportedAtBlock ? b.logIndex - a.logIndex : a.reportedAtBlock > b.reportedAtBlock ? -1 : 1))
    .map((report) => {
      const offenders: FraudOffender[] = (JSON.parse(report.offenders) as string[]).map((address) => {
        const row = byAddress.get(address.toLowerCase());
        return { address, status: row ? deriveVerifierStatus(row) : "UNKNOWN" };
      });
      return {
        id: report.id,
        engagementId: report.engagementId,
        evidenceCid: report.evidenceCid,
        reportedAtBlock: report.reportedAtBlock,
        txHash: report.txHash,
        reportedAt: report.reportedAt,
        offenders,
        resolved: offenders.length > 0 && offenders.every((o) => o.status === "BANNED"),
      };
    });
  return { communityId, items };
}
