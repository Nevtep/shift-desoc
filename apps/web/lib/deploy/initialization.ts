import type { Address } from "viem";

import type { CommunityDeploymentConfig } from "./config";

const ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;
const TOKEN_UNIT = 10n ** 18n;
/** MembershipTokenERC20Votes.MAX_SUPPLY, in whole tokens. */
export const MAX_MEMBERSHIP_SUPPLY_TOKENS = 100_000_000n;

/**
 * Recommended first valuable action (SHI-203): a one-shot contribution a member can submit and a verifier
 * panel approves, so membership tokens are earned and not only granted. Mirrors Types.ValuableAction and
 * satisfies ValuableActionRegistry._validateValuableAction.
 */
export const STARTER_VALUABLE_ACTION = {
  membershipTokenReward: 10,
  category: 0, // ENGAGEMENT_ONE_SHOT
  roleTypeId: `0x${"0".repeat(64)}` as `0x${string}`,
  positionPoints: 0,
  verifierPolicy: 3, // JURY
  metadataSchemaId: `0x${"0".repeat(64)}` as `0x${string}`,
  jurorsMin: 2,
  panelSize: 3,
  verifyWindow: 3 * 24 * 60 * 60,
  cooldownPeriod: 24 * 60 * 60,
  maxConcurrent: 3,
  proposer: "0x0000000000000000000000000000000000000000" as Address,
  evidenceSpecCID: "ipfs://shift/starter-contribution",
  titleTemplate: "Community contribution",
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

/** SHI-231: required initial amount, in whole tokens. Returns null when missing, zero or not a whole number. */
export function parseInitialTokenAmount(text: string | undefined): bigint | null {
  const trimmed = (text ?? "").trim();
  if (!/^\d{1,9}$/.test(trimmed)) return null;
  const amount = BigInt(trimmed);
  return amount > 0n && amount <= MAX_MEMBERSHIP_SUPPLY_TOKENS ? amount * TOKEN_UNIT : null;
}

/** SHI-231: founder wallets (comma/newline separated 0x addresses), deduplicated case-insensitively. */
export function parseFounderWallets(csv: string | undefined): { addresses: Address[]; errors: string[] } {
  const addresses: Address[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const raw of splitList(csv)) {
    if (!ADDRESS_REGEX.test(raw) || /^0x0{40}$/i.test(raw)) {
      errors.push(raw);
      continue;
    }
    if (seen.has(raw.toLowerCase())) continue;
    seen.add(raw.toLowerCase());
    addresses.push(raw as Address);
  }
  return { addresses, errors };
}

/** SHI-236: founder wallets that need their own member admission (the deployer is admitted by the first call). */
export function founderAdmissionAddresses(config: Partial<CommunityDeploymentConfig>, deployer?: Address): Address[] {
  return parseFounderWallets(config.founderWalletsCsv).addresses.filter(
    (address) => !deployer || address.toLowerCase() !== deployer.toLowerCase()
  );
}

/**
 * SHI-246: accounts granted TREASURY_GUARDIAN_ROLE at deploy (pause treasury outflows only). Admin-managed keeps the
 * deployer as acting admin, so it is a guardian with the founders. Governance-managed grants it to the listed founders
 * only: a deployer that is also a listed founder keeps it after the handoff; an unlisted deployer never gets it.
 */
export function treasuryGuardianAddresses(config: Partial<CommunityDeploymentConfig>, deployer: Address): Address[] {
  if (config.authorityMode === "governance_managed") return parseFounderWallets(config.founderWalletsCsv).addresses;
  return [deployer, ...founderAdmissionAddresses(config, deployer)];
}

/**
 * What VERIFY must prove for a run: Safe flow unless the EOA opt-in is set, and the guardians this config granted.
 * `guardians` is undefined when there is no config to say who they should be.
 */
export function verificationExpectations(
  config: Partial<CommunityDeploymentConfig> | undefined,
  deployer: Address | undefined
): { eoaTreasury: boolean; guardians?: Address[]; arbitrator?: Address; investmentArbitrator?: Address; workOffersArbitrator?: Address } {
  const arbitrator = (config?.commerceArbitrator ?? "").trim();
  const investmentArbitrator = (config?.investmentArbitrator ?? "").trim();
  const workOffersArbitrator = (config?.workOffersArbitrator ?? "").trim();
  return {
    ...(arbitrator ? { arbitrator: arbitrator as Address } : {}),
    ...(investmentArbitrator ? { investmentArbitrator: investmentArbitrator as Address } : {}),
    ...(workOffersArbitrator ? { workOffersArbitrator: workOffersArbitrator as Address } : {}),
    eoaTreasury: Boolean(config?.allowEoaTreasury),
    guardians: deployer && config ? treasuryGuardianAddresses(config, deployer) : undefined
  };
}

export function countFounderAdmissions(config: Partial<CommunityDeploymentConfig> | undefined, deployer?: Address): number {
  return config ? founderAdmissionAddresses(config, deployer).length : 0;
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

/**
 * Members minted at bootstrap: the deployer first, then each founder, all with the same required amount (SHI-231),
 * then the optional per-address members of SHI-203. The first occurrence of an address wins, so a founder equal to
 * the deployer collapses into one entry and founders override the same address in the extra members list.
 */
function resolveMemberEntries(
  config: Partial<CommunityDeploymentConfig>,
  deployer?: Address,
): { address: Address; amount: bigint }[] {
  const entries: { address: Address; amount: bigint }[] = [];
  const amount = parseInitialTokenAmount(config.initialTokenAmount);
  if (amount !== null) {
    if (deployer) entries.push({ address: deployer, amount });
    for (const address of parseFounderWallets(config.founderWalletsCsv).addresses) entries.push({ address, amount });
  }
  entries.push(...parseInitialMembers(config.initialMembersCsv).entries);
  const seen = new Set<string>();
  return entries.filter((entry) => {
    const key = entry.address.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function buildInitializationPlan(config: Partial<CommunityDeploymentConfig>, deployer?: Address): InitializationPlan {
  const members = resolveMemberEntries(config, deployer);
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
  return parseInitialTokenAmount(config.initialTokenAmount) !== null || plan.members.length > 0 || plan.verifiers.length > 0 || plan.actions.length > 0;
}
