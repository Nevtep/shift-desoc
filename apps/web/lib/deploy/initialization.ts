import type { Address } from "viem";

import type { CommunityDeploymentConfig } from "./config";

const ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;
const TOKEN_UNIT = 10n ** 18n;

/**
 * Recommended first valuable action (SHI-203): a one-shot contribution a member can submit and a verifier
 * panel approves, so membership tokens are earned and not only granted. Mirrors Types.ValuableAction and
 * satisfies ValuableActionRegistry._validateValuableAction.
 */
export const STARTER_VALUABLE_ACTION = {
  membershipTokenReward: 10,
  communityTokenReward: 0,
  investorSBTReward: 0,
  category: 0, // ENGAGEMENT_ONE_SHOT
  roleTypeId: `0x${"0".repeat(64)}` as `0x${string}`,
  positionPoints: 0,
  verifierPolicy: 3, // JURY
  metadataSchemaId: `0x${"0".repeat(64)}` as `0x${string}`,
  jurorsMin: 2,
  panelSize: 3,
  verifyWindow: 3 * 24 * 60 * 60,
  verifierRewardWeight: 1,
  slashVerifierBps: 0,
  cooldownPeriod: 24 * 60 * 60,
  maxConcurrent: 3,
  revocable: true,
  evidenceTypes: 1,
  proposalThreshold: 0n,
  proposer: "0x0000000000000000000000000000000000000000" as Address,
  evidenceSpecCID: "ipfs://shift/starter-contribution",
  titleTemplate: "Community contribution",
  automationRules: [] as `0x${string}`[],
  activationDelay: 0n,
  deprecationWarning: 0n,
} as const;

export type InitializationPlan = {
  members: Address[];
  memberAmounts: bigint[];
  verifiers: Address[];
  verifierWeights: bigint[];
  actions: (typeof STARTER_VALUABLE_ACTION)[];
};

export type ParsedMembers = { entries: { address: Address; amount: bigint }[]; errors: string[] };

function splitList(csv: string | undefined): string[] {
  return (csv ?? "")
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** `0xaddr` or `0xaddr:amount` (whole tokens, default 1). */
export function parseInitialMembers(csv: string | undefined): ParsedMembers {
  const entries: ParsedMembers["entries"] = [];
  const errors: string[] = [];
  for (const raw of splitList(csv)) {
    const [address, amountText = "1"] = raw.split(":").map((part) => part.trim());
    if (!ADDRESS_REGEX.test(address) || !/^\d+$/.test(amountText) || BigInt(amountText) === 0n) {
      errors.push(raw);
      continue;
    }
    entries.push({ address: address as Address, amount: BigInt(amountText) * TOKEN_UNIT });
  }
  return { entries, errors };
}

export function parseInitialVerifiers(csv: string | undefined): { addresses: Address[]; errors: string[] } {
  const addresses: Address[] = [];
  const errors: string[] = [];
  for (const raw of splitList(csv)) {
    if (ADDRESS_REGEX.test(raw)) addresses.push(raw as Address);
    else errors.push(raw);
  }
  return { addresses, errors };
}

export function buildInitializationPlan(config: Partial<CommunityDeploymentConfig>): InitializationPlan {
  const members = parseInitialMembers(config.initialMembersCsv).entries;
  const verifiers = parseInitialVerifiers(config.initialVerifiersCsv).addresses;
  return {
    members: members.map((entry) => entry.address),
    memberAmounts: members.map((entry) => entry.amount),
    verifiers,
    verifierWeights: verifiers.map(() => 1n),
    actions: config.includeStarterAction ? [STARTER_VALUABLE_ACTION] : [],
  };
}

/** True when the initialization transaction has something to apply (otherwise it is not planned or sent). */
export function hasInitialization(config: Partial<CommunityDeploymentConfig> | undefined): boolean {
  if (!config) return false;
  const plan = buildInitializationPlan(config);
  return plan.members.length > 0 || plan.verifiers.length > 0 || plan.actions.length > 0;
}
