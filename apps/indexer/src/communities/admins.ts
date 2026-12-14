export type AdminState = {
  communityId: number;
  account: string;
  active: boolean;
  grantedBy: string | null;
  revokedBy: string | null;
  updatedAtBlock: bigint;
};

export type AdminEvent = { kind: "granted" | "revoked"; communityId: number; account: string; by: string; blockNumber: bigint };

export const buildAdminId = (communityId: number, account: string) => `${communityId}:${account.toLowerCase()}`;

/** CommunityRegistry per-community admins (SHI-286): the last grant/revoke wins, history of who did it is kept. */
export function reduceAdmin(current: AdminState | null, event: AdminEvent): AdminState {
  const base: AdminState = current ?? {
    communityId: event.communityId,
    account: event.account.toLowerCase(),
    active: false,
    grantedBy: null,
    revokedBy: null,
    updatedAtBlock: event.blockNumber,
  };
  const by = event.by.toLowerCase();
  return event.kind === "granted"
    ? { ...base, active: true, grantedBy: by, revokedBy: null, updatedAtBlock: event.blockNumber }
    : { ...base, active: false, revokedBy: by, updatedAtBlock: event.blockNumber };
}

export function summarizeAdmins(rows: Array<{ account: string; active: boolean }>) {
  const active = rows.filter((r) => r.active).map((r) => r.account);
  return { active, count: active.length };
}
