type Meta = { blockNumber: bigint; txHash: string };

export type DelegationState = { communityId: number; delegator: string; delegatee: string; updatedAtBlock: bigint; lastEventTxHash: string };
export type DelegateVotesState = { communityId: number; delegate: string; votes: bigint; updatedAtBlock: bigint; lastEventTxHash: string };

export const buildDelegationId = (communityId: number, account: string) => `${communityId}:${account.toLowerCase()}`;

export function reduceDelegation(
  current: DelegationState | null,
  event: { communityId: number; delegator: string; delegatee: string } & Meta
): DelegationState {
  if (current && event.blockNumber < current.updatedAtBlock) return current;
  return {
    communityId: event.communityId,
    delegator: event.delegator.toLowerCase(),
    delegatee: event.delegatee.toLowerCase(),
    updatedAtBlock: event.blockNumber,
    lastEventTxHash: event.txHash,
  };
}

export function reduceDelegateVotes(
  current: DelegateVotesState | null,
  event: { communityId: number; delegate: string; previousVotes: bigint; newVotes: bigint } & Meta
): DelegateVotesState {
  if (current && event.blockNumber < current.updatedAtBlock) return current;
  return {
    communityId: event.communityId,
    delegate: event.delegate.toLowerCase(),
    votes: event.newVotes,
    updatedAtBlock: event.blockNumber,
    lastEventTxHash: event.txHash,
  };
}
