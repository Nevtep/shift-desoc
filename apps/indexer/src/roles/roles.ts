type Meta = { blockNumber: bigint; txHash: string };

export type RoleState = {
  communityId: number;
  /** Decimal uint64 role id of the AccessManager of the community. */
  roleKey: string;
  account: string;
  active: boolean;
  delay: number;
  updatedAtBlock: bigint;
  lastEventTxHash: string;
};

export type RoleEvent =
  | ({ kind: "granted"; communityId: number; roleKey: string; account: string; delay: number } & Meta)
  | ({ kind: "revoked"; communityId: number; roleKey: string; account: string } & Meta);

export const buildRoleId = (communityId: number, roleKey: string, account: string) =>
  `${communityId}:${roleKey}:${account.toLowerCase()}`;

export function reduceRole(current: RoleState | null, event: RoleEvent): RoleState {
  const base: RoleState = current ?? {
    communityId: event.communityId,
    roleKey: event.roleKey,
    account: event.account.toLowerCase(),
    active: false,
    delay: 0,
    updatedAtBlock: event.blockNumber,
    lastEventTxHash: event.txHash,
  };
  const stamp = { updatedAtBlock: event.blockNumber, lastEventTxHash: event.txHash };
  return event.kind === "granted"
    ? { ...base, active: true, delay: event.delay, ...stamp }
    : { ...base, active: false, ...stamp };
}
