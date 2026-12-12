import { isAddress, type Abi } from "viem";

import { COMMUNITY_MODULE_ABIS } from "../../hooks/useCommunityModules";
import type { ModuleAdminConfig } from "../../hooks/useModuleAdmin";

export type ElectionPhase = "applying" | "voting" | "awaiting_finalize" | "finalized";

export type ElectionDto = {
  electionId: string;
  seats: number;
  applyEnd: string;
  voteEnd: string;
  termDuration: string;
  termEnd: string | null;
  snapshot: string;
  metadataCid: string;
  phase: ElectionPhase;
  winners: string[];
  candidates: Array<{ candidate: string; platformCid: string; tally: string; elected: boolean }>;
  voterCount: number;
};

const ELECTION_ABI = COMMUNITY_MODULE_ABIS.verifierElection as Abi;
const INVALIDATE = ["community-elections", "verifier-set-updates", "verifier-roster"] as const;

/** `createElection` is restricted: it needs AccessManager authority (admin) or a governance proposal. */
export const ELECTION_ADMIN_CONFIG: ModuleAdminConfig<"createElection"> = {
  moduleKey: "verifierElection",
  targetId: "verifierElection",
  abi: ELECTION_ABI,
  functions: ["createElection"],
  invalidate: INVALIDATE
};

/** `applyAsCandidate`, `vote` and `finalize` are permissionless: any wallet, no AccessManager check. */
export const ELECTION_ACTION_CONFIG: ModuleAdminConfig<"applyAsCandidate" | "vote" | "finalize"> = {
  moduleKey: "verifierElection",
  targetId: "verifierElection",
  abi: ELECTION_ABI,
  functions: ["applyAsCandidate", "vote", "finalize"],
  invalidate: INVALIDATE
};

export type ElectionAction =
  | { kind: "create"; seats: number; applyHours: number; voteHours: number; termDays: number; metadataCid: string }
  | { kind: "apply"; electionId: string; platformCid: string }
  | { kind: "vote"; electionId: string; candidate: string }
  | { kind: "finalize"; electionId: string };

export type ElectionCall = { functionName: "createElection" | "applyAsCandidate" | "vote" | "finalize"; args: readonly unknown[] };

const HOUR = 3600n;
const DAY = 86_400n;

function electionId(raw: string): bigint {
  if (!/^\d+$/.test(raw) || BigInt(raw) === 0n) throw new Error("A valid election id is required.");
  return BigInt(raw);
}

function wholePositive(value: number, message: string): bigint {
  if (!Number.isInteger(value) || value <= 0) throw new Error(message);
  return BigInt(value);
}

/** Canonical VerifierElection call for an action; also the payload governance prefills for `createElection`. */
export function buildElectionActionCall(action: ElectionAction): ElectionCall {
  switch (action.kind) {
    case "create": {
      if (!Number.isInteger(action.seats) || action.seats < 1 || action.seats > 255) throw new Error("Seats must be between 1 and 255.");
      const apply = wholePositive(action.applyHours, "The application window must be a positive number of hours.");
      const vote = wholePositive(action.voteHours, "The voting window must be a positive number of hours.");
      const term = wholePositive(action.termDays, "The term must be a positive number of days.");
      const rules = action.metadataCid.trim();
      if (!rules) throw new Error("The rules CID is required.");
      return { functionName: "createElection", args: [action.seats, apply * HOUR, vote * HOUR, term * DAY, rules] };
    }
    case "apply": {
      const cid = action.platformCid.trim();
      if (!cid) throw new Error("A platform CID is required.");
      return { functionName: "applyAsCandidate", args: [electionId(action.electionId), cid] };
    }
    case "vote":
      if (!isAddress(action.candidate, { strict: false })) throw new Error("Choose a valid candidate.");
      return { functionName: "vote", args: [electionId(action.electionId), action.candidate] };
    case "finalize":
      return { functionName: "finalize", args: [electionId(action.electionId)] };
  }
}

export function describeElectionCall(call: ElectionCall): string {
  if (call.functionName !== "createElection") return `${call.functionName} election #${String(call.args[0])}.`;
  const [seats, apply, vote, term, cid] = call.args as [number, bigint, bigint, bigint, string];
  return `Open a verifier election: ${seats} seats, ${apply / HOUR}h to apply, ${vote / HOUR}h to vote, ${term / DAY} day term. Rules: ${cid}.`;
}

export function explainElectionRevert(err: unknown): string {
  const short = (err as { shortMessage?: unknown } | null)?.shortMessage;
  const message = typeof short === "string" && short ? short : err instanceof Error ? err.message : String(err);
  if (/user rejected|user denied/i.test(message)) return "The transaction was cancelled in the wallet.";
  if (/AccessManagedUnauthorized|restricted|not authorized/i.test(message)) {
    return "The connected wallet is not authorized to call this function on the community's AccessManager.";
  }
  if (/Application window closed/i.test(message)) return "The application window is closed.";
  if (/Already applied/i.test(message)) return "This wallet already applied to this election.";
  if (/Banned verifier/i.test(message)) return "Banned verifiers cannot apply.";
  if (/Below minimum membership votes/i.test(message)) return "This wallet is below the minimum membership votes required to apply.";
  if (/Voting not open/i.test(message)) return "Voting has not opened yet.";
  if (/Voting closed/i.test(message)) return "Voting is closed.";
  if (/Not a candidate/i.test(message)) return "That wallet is not a candidate in this election.";
  if (/Already voted/i.test(message)) return "This wallet already voted in this election.";
  if (/No voting power at snapshot/i.test(message)) {
    return "No voting power at the election snapshot. Membership votes only count if they were delegated (even to yourself) before the election opened.";
  }
  if (/Voting still open/i.test(message)) return "Voting is still open; finalize after it ends.";
  if (/Already finalized/i.test(message)) return "This election is already finalized.";
  if (/Seats above policy/i.test(message)) return "The seats exceed the community's election policy.";
  if (/Window below policy/i.test(message)) return "A window is shorter than the community's minimum election window.";
  if (/Unknown election/i.test(message)) return "That election does not exist.";
  return message.replace(/execution reverted: ?/i, "");
}
