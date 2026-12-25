import { keccak256, stringToBytes } from "viem";

/** Mirrors contracts/libs/Roles.sol (uint64 AccessManager roles). 0 is OpenZeppelin ADMIN_ROLE. */
const ACCESS_ROLE_LABELS: Record<number, string> = {
  0: "admin",
  1: "cohortRevenueRouter",
  2: "cohortInvestmentRecorder",
  3: "valuableActionRegistryIssuer",
  4: "valuableActionSbtManager",
  5: "valuableActionSbtGovernance",
  6: "revenueRouterDistributor",
  7: "revenueRouterPositionManager",
  8: "communityTokenMinter",
  9: "communityTokenTreasury",
  10: "communityTokenEmergency",
  11: "membershipTokenMinter",
  12: "membershipTokenGovernance",
  13: "commerceDisputesCaller",
  14: "housingMarketplaceCaller",
  15: "verifierManagerCaller",
  16: "credentialManagerApprover",
  17: "valuableActionRegistryModerator",
};

export const ACCESS_ROLE_IDS = Object.keys(ACCESS_ROLE_LABELS).map(Number);
export const ADMIN_ROLE_ID = 0;

export const COMMUNITY_ROLE_HASHES = {
  moderator: keccak256(stringToBytes("MODERATOR_ROLE")),
  curator: keccak256(stringToBytes("CURATOR_ROLE")),
} as const;

export function accessRoleLabelKey(roleId: number): string | null {
  return ACCESS_ROLE_LABELS[roleId] ?? null;
}

export function communityRoleLabelKey(hash: string): "moderator" | "curator" | null {
  const lower = hash.toLowerCase();
  if (lower === COMMUNITY_ROLE_HASHES.moderator) return "moderator";
  if (lower === COMMUNITY_ROLE_HASHES.curator) return "curator";
  return null;
}

export type RoleChange = {
  source: "access" | "community";
  action: "grant" | "revoke";
  roleKey: string;
  account: string;
};

export type RoleChangeContext = {
  /** Current active holders of AccessManager ADMIN_ROLE (lowercase or mixed case). */
  adminHolders: string[];
  /** Accounts whose ADMIN removal needs an explicit confirmation (deployer, timelock). */
  protectedAccounts: string[];
};

export type RoleChangeAssessment =
  | { ok: true; needsConfirmation: boolean }
  | { ok: false; reason: "unknownRole" | "invalidAccount" | "lastAdmin" };

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** Fail-closed validation of a role change before any transaction or proposal is prepared. */
export function assessRoleChange(change: RoleChange, ctx: RoleChangeContext): RoleChangeAssessment {
  if (!ADDRESS_RE.test(change.account)) return { ok: false, reason: "invalidAccount" };

  if (change.source === "community") {
    return communityRoleLabelKey(change.roleKey) ? { ok: true, needsConfirmation: false } : { ok: false, reason: "unknownRole" };
  }

  if (!/^\d+$/.test(change.roleKey)) return { ok: false, reason: "unknownRole" };
  const roleId = Number(change.roleKey);
  if (accessRoleLabelKey(roleId) === null) return { ok: false, reason: "unknownRole" };

  if (roleId === ADMIN_ROLE_ID && change.action === "revoke") {
    const account = change.account.toLowerCase();
    const holders = ctx.adminHolders.map((h) => h.toLowerCase());
    const remaining = holders.filter((h) => h !== account);
    if (holders.includes(account) && remaining.length === 0) return { ok: false, reason: "lastAdmin" };
    const protectedHit = ctx.protectedAccounts.some((p) => p.toLowerCase() === account);
    return { ok: true, needsConfirmation: protectedHit };
  }
  return { ok: true, needsConfirmation: false };
}
