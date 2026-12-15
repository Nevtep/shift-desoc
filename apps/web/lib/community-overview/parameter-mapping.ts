import type { ParameterUnit } from "./types";

export type ParameterMappingId =
  | "governance.debateWindow"
  | "governance.votingWindow"
  | "governance.executionDelay"
  | "economics.revenueSplit.workersBps"
  | "economics.revenueSplit.treasuryBps"
  | "economics.revenueSplit.investorsBps";

export type ParameterMapping = {
  id: ParameterMappingId;
  label: string;
  unit: ParameterUnit;
};

export const OVERVIEW_PARAMETER_MAPPINGS: ParameterMapping[] = [
  { id: "governance.debateWindow", label: "Governance debate window", unit: "seconds" },
  { id: "governance.votingWindow", label: "Governance voting window", unit: "seconds" },
  { id: "governance.executionDelay", label: "Execution delay", unit: "seconds" },
  { id: "economics.revenueSplit.workersBps", label: "Revenue split workers", unit: "bps" },
  { id: "economics.revenueSplit.treasuryBps", label: "Revenue split treasury", unit: "bps" },
  { id: "economics.revenueSplit.investorsBps", label: "Revenue split investors", unit: "bps" }
];
