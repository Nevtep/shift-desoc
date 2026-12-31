/** Contracts whose replacement needs investor approval while investors are owed (CohortRegistry KIND_*). */
export const APPROVAL_KIND = { router: 1, cohortManager: 2 } as const;
export type ApprovalKind = (typeof APPROVAL_KIND)[keyof typeof APPROVAL_KIND];

/** One owed cohort in `GET /communities/:id/investor-approvals`. */
export type InvestorApprovalItem = {
  cohortId: number;
  raised: string;
  owedTotal: string;
  /** Investment weight that approved this target. */
  weight: string;
  approvers: number;
  /** More than half of what the cohort raised approved. */
  majority: boolean;
};

export type InvestorApprovalsDto = {
  communityId: number;
  kind: ApprovalKind;
  target: string;
  /** Every owed cohort approved by a majority (or nobody is owed): InvestorApproval.isApproved. */
  approved: boolean;
  items: InvestorApprovalItem[];
};

/** Query string for the indexer, or null when the kind or address is not valid yet. */
export function approvalQuery(kind: number, target: string): string | null {
  const address = target.trim().toLowerCase();
  if ((kind !== 1 && kind !== 2) || !/^0x[0-9a-f]{40}$/.test(address)) return null;
  return `?kind=${kind}&target=${address}`;
}

/** Owed cohorts this investor put money in: the cohorts where their approval or objection counts. */
export function votableCohorts(owed: Array<{ cohortId: number }>, mine: Array<{ cohortId: number; amount: bigint }>): number[] {
  const invested = new Set(mine.filter((m) => m.amount > 0n).map((m) => m.cohortId));
  return owed.map((c) => c.cohortId).filter((id) => invested.has(id));
}
