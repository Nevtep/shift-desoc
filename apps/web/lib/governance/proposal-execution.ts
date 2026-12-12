/** Governor ProposalState ids (OpenZeppelin IGovernor). */
const STATE_SUCCEEDED = 4;
const STATE_QUEUED = 5;
const KNOWN_TERMINAL_OR_VOTING = new Set([0, 1, 2, 3, 6, 7]);

export type ExecutionAction =
  | { kind: "queue" }
  | { kind: "execute" }
  | { kind: "wait"; eta: bigint }
  | { kind: "none" }
  | { kind: "unknown" };

/**
 * Which mutating control the proposal detail may offer, from on-chain state only. `proposalNeedsQueuing` is a
 * capability of the Governor, not a live proposal state, so it is never an input here.
 */
export function resolveExecutionAction(params: {
  state: number | undefined;
  eta: bigint | null;
  nowSec: bigint;
}): ExecutionAction {
  const { state, eta, nowSec } = params;
  if (state === undefined || !Number.isInteger(state)) return { kind: "unknown" };
  if (state === STATE_SUCCEEDED) return { kind: "queue" };
  if (state === STATE_QUEUED) {
    if (eta === null) return { kind: "unknown" };
    return nowSec >= eta ? { kind: "execute" } : { kind: "wait", eta };
  }
  return KNOWN_TERMINAL_OR_VOTING.has(state) ? { kind: "none" } : { kind: "unknown" };
}

export type ProposalEnvelope = {
  targets: `0x${string}`[];
  values: bigint[];
  calldatas: `0x${string}`[];
  descriptionHash: `0x${string}`;
};

const ADDRESS = /^0x[a-fA-F0-9]{40}$/;
const HEX = /^0x([a-fA-F0-9]{2})*$/;
const BYTES32 = /^0x[a-fA-F0-9]{64}$/;

/**
 * The canonical OpenZeppelin proposal envelope as stored by the indexer (the flat batch for binary proposals,
 * the committed envelope for multi-choice). Returns null on anything missing or inconsistent so Queue/Execute
 * is never offered on guessed data.
 */
export function parseProposalEnvelope(input: {
  targets?: string[] | null;
  values?: string[] | null;
  calldatas?: string[] | null;
  descriptionHash?: string | null;
}): ProposalEnvelope | null {
  const { targets, values, calldatas, descriptionHash } = input;
  if (!targets || !values || !calldatas || !descriptionHash) return null;
  if (targets.length === 0 || targets.length !== values.length || targets.length !== calldatas.length) return null;
  if (!BYTES32.test(descriptionHash)) return null;
  if (!targets.every((target) => ADDRESS.test(target))) return null;
  if (!calldatas.every((data) => HEX.test(data))) return null;
  if (!values.every((value) => /^\d+$/.test(value))) return null;
  return {
    targets: targets as `0x${string}`[],
    values: values.map((value) => BigInt(value)),
    calldatas: calldatas as `0x${string}`[],
    descriptionHash: descriptionHash as `0x${string}`
  };
}
