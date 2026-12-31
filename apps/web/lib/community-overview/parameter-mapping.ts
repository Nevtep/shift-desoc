import type { ParameterUnit } from "./types";

export type ParameterMappingId =
  | "governance.debateWindow"
  | "governance.votingWindow"
  | "governance.executionDelay"
  | "economics.investorShareCapBps"
  | "economics.revenueSplit.workBps"
  | "economics.revenueSplit.treasuryBps";

export type ParameterMapping = {
  id: ParameterMappingId;
  label: string;
  unit: ParameterUnit;
};

export const OVERVIEW_PARAMETER_MAPPINGS: ParameterMapping[] = [
  { id: "governance.debateWindow", label: "Governance debate window", unit: "seconds" },
  { id: "governance.votingWindow", label: "Governance voting window", unit: "seconds" },
  { id: "governance.executionDelay", label: "Execution delay", unit: "seconds" },
  { id: "economics.investorShareCapBps", label: "Investor share cap (per sale)", unit: "bps" },
  { id: "economics.revenueSplit.workBps", label: "After investors: work", unit: "bps" },
  { id: "economics.revenueSplit.treasuryBps", label: "After investors: treasury", unit: "bps" }
];
