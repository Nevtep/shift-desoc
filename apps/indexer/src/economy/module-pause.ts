export type PauseState = { paused: boolean; by: string; updatedAtBlock: bigint };

export const buildPauseId = (communityId: number, moduleKey: string) => `${communityId}:${moduleKey}`;

/** Pausable fund modules (SHI-284): `Paused(account)` / `Unpaused(account)`; the last one wins. */
export function reducePause(_current: PauseState | null, event: { paused: boolean; account: string; blockNumber: bigint }): PauseState {
  return { paused: event.paused, by: event.account.toLowerCase(), updatedAtBlock: event.blockNumber };
}
