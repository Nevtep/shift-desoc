import { isAddress } from "viem";

export type JurySelectionDto = {
  seed: string;
  weighted: boolean;
  jurorCount: number;
  totalPower: string;
  selectedAtBlock: string;
  selectedTxHash: string;
  selectedAt: string;
};

export type JurorDto = { id: string; juror: string; weight: string | null; decision: string | null; decidedAt: string | null };

export type FraudOffenderStatus = "ACTIVE" | "BANNED" | "NOT_ELIGIBLE" | "UNKNOWN";

export type FraudReportDto = {
  id: string;
  engagementId: number;
  evidenceCid: string;
  reportedAtBlock: string;
  txHash: string;
  reportedAt: string;
  resolved: boolean;
  offenders: Array<{ address: string; status: FraudOffenderStatus }>;
};

export type FraudAction = { engagementId: bigint; offenders: string[]; evidenceCid: string };

export type FraudCall = { functionName: "reportFraud"; args: readonly unknown[] };

/** Canonical VerifierManager.reportFraud call; also the payload governance prefills. */
export function buildFraudCall(action: FraudAction): FraudCall {
  const cid = action.evidenceCid.trim();
  if (action.offenders.length === 0) throw new Error("Select at least one offender.");
  if (!cid) throw new Error("Evidence CID is required.");
  const seen = new Set<string>();
  const offenders: string[] = [];
  for (const offender of action.offenders) {
    if (!isAddress(offender, { strict: false })) throw new Error("Enter a valid 0x address for every offender.");
    const key = offender.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      offenders.push(offender);
    }
  }
  return { functionName: "reportFraud", args: [action.engagementId, offenders, cid] };
}

export const describeFraudCall = (call: FraudCall): string =>
  `Report fraud on engagement #${call.args[0]} against ${(call.args[1] as string[]).length} juror(s).`;

export function explainFraudRevert(err: unknown): string {
  const short = (err as { shortMessage?: unknown } | null)?.shortMessage;
  const message = typeof short === "string" && short ? short : err instanceof Error ? err.message : String(err);
  if (/user rejected|user denied/i.test(message)) return "The transaction was cancelled in the wallet.";
  if (/AccessManagedUnauthorized|restricted|not authorized/i.test(message)) {
    return "The connected wallet is not authorized to call this function on the community's AccessManager.";
  }
  if (/No jury selection/i.test(message)) return "This engagement has no juror panel yet, so fraud cannot be reported.";
  if (/Offender was not selected/i.test(message)) return "One of the offenders is not on the juror panel for this engagement.";
  if (/No offenders/i.test(message)) return "Select at least one offender.";
  return message.replace(/execution reverted: ?/i, "");
}
