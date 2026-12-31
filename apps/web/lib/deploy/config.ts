import type { Address } from "viem";

import { MAX_MEMBERSHIP_SUPPLY_TOKENS, parseFounderWallets, parseInitialMembers, parseInitialTokenAmount, parseInitialVerifiers } from "./initialization";
import { AUTHORITY_MODES, type AuthorityMode } from "./types";

export type CommunityDeploymentConfig = {
  communityName: string;
  communityDescription: string;
  communityMetadataUri: string;
  /** EOA treasury (opt-in). Ignored unless `allowEoaTreasury`; the wizard creates a Safe otherwise (SHI-245/SHI-303). */
  treasuryVault: string;
  /** SHI-303: explicit opt-in to an EOA treasury instead of the guarded Safe. Never set by default. */
  allowEoaTreasury?: boolean;
  treasuryStableToken: string;
  supportedTokensCsv: string;
  /** Optional ERC-792 arbitrator for commerce disputes (SHI-295). Empty = none: buyers cannot make claims. */
  commerceArbitrator?: string;
  /** Optional ERC-792 arbitrator for investment milestone disputes (SHI-333). Empty = none: rounds with milestones cannot be created. */
  investmentArbitrator?: string;
  /** Optional ERC-792 arbitrator for work offers (SHI-337). Empty = none: no offer can be published until one is set. */
  workOffersArbitrator?: string;
  /** SHI-333: maximum share of each sale committed to investors (bps, 0-10000). Default 5000 (50%). */
  investorShareCapBps?: number;
  /** SHI-333: part of what investors do not take that goes to work positions (bps, 0-10000); the treasury takes the rest. Default 5000. */
  workShareBps?: number;
  /** Post-deploy authority outcome. Empty until the admin chooses; required to start. */
  authorityMode: AuthorityMode | "";
  /** SHI-231: founder wallets (0x addresses) that receive `initialTokenAmount` governance tokens at bootstrap. */
  founderWalletsCsv?: string;
  /** SHI-231: whole-token amount minted to the deployer and to every founder. Required for governance-managed. */
  initialTokenAmount?: string;
  /** Optional (SHI-203): `0xaddr[:amount]` entries that receive membership tokens (auto-delegated) at bootstrap. */
  initialMembersCsv?: string;
  /** Optional (SHI-203): comma-separated addresses seeded as the initial verifier roster (weight 1 each). */
  initialVerifiersCsv?: string;
  /** Optional (SHI-203): activate the recommended starter valuable action at bootstrap. */
  includeStarterAction?: boolean;
};

/** SHI-333 wizard defaults: investors may take at most half of each sale; the rest splits 50/50 between work and treasury. */
export const DEFAULT_INVESTOR_SHARE_CAP_BPS = 5000;
export const DEFAULT_WORK_SHARE_BPS = 5000;

/** Revenue policy the bootstrap writes: the configured values, or the defaults when unset. */
export function resolveRevenuePolicy(config: Pick<CommunityDeploymentConfig, "investorShareCapBps" | "workShareBps">): {
  investorShareCapBps: number;
  workShareBps: number;
} {
  return {
    investorShareCapBps: config.investorShareCapBps ?? DEFAULT_INVESTOR_SHARE_CAP_BPS,
    workShareBps: config.workShareBps ?? DEFAULT_WORK_SHARE_BPS,
  };
}

const isBps = (value: number) => Number.isInteger(value) && value >= 0 && value <= 10000;

/** Percentage text (0 to 100, up to 2 decimals) to basis points; NaN when it is not one. */
export function percentToBps(text: string): number {
  const trimmed = text.trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(trimmed)) return Number.NaN;
  const bps = Math.round(Number(trimmed) * 100);
  return bps <= 10000 ? bps : Number.NaN;
}

/** Basis points to the percentage text the wizard shows. */
export function bpsToPercent(bps: number): string {
  return String(bps / 100);
}

export function isValidRevenuePolicy(config: Pick<CommunityDeploymentConfig, "investorShareCapBps" | "workShareBps">): boolean {
  const policy = resolveRevenuePolicy(config);
  return isBps(policy.investorShareCapBps) && isBps(policy.workShareBps);
}

export type DeploymentConfigValidation = {
  isValid: boolean;
  errors: string[];
};

/** SHI-443: the founders travel in the setup transaction; with these the gas stays 20% below the cap per transaction. */
export const MAX_FOUNDERS = 13;

/** Gas of the setup transaction, rounded up from the measures of test/CommunityCreation.t.sol. */
const SETUP_GAS = { base: 4_700_000, founder: 655_000, member: 133_000, verifier: 90_000 };
const MAX_SETUP_GAS = Math.floor(16_777_216 / 1.2);

function fitsInOneSetup(founders: number, members: number, verifiers: number): boolean {
  const { base, founder, member, verifier } = SETUP_GAS;
  // The deployer is always a founder too
  return base + (founders + 1) * founder + members * member + verifiers * verifier <= MAX_SETUP_GAS;
}

const ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;

function isAddress(value: string): value is Address {
  return ADDRESS_REGEX.test(value.trim());
}

export function createDefaultDeploymentConfig(connectedAddress?: `0x${string}`): CommunityDeploymentConfig {
  const fallback = connectedAddress ?? "";
  return {
    communityName: "",
    communityDescription: "",
    communityMetadataUri: "",
    treasuryVault: "",
    allowEoaTreasury: false,
    treasuryStableToken: "",
    supportedTokensCsv: "",
    commerceArbitrator: "",
    investmentArbitrator: "",
    workOffersArbitrator: "",
    investorShareCapBps: DEFAULT_INVESTOR_SHARE_CAP_BPS,
    workShareBps: DEFAULT_WORK_SHARE_BPS,
    authorityMode: "",
    founderWalletsCsv: "",
    initialTokenAmount: "",
    initialMembersCsv: "",
    initialVerifiersCsv: "",
    includeStarterAction: false
  };
}

/** SHI-231 founder rules, shared by the full validation and the wizard founders step. */
export function validateFounderSetup(config: CommunityDeploymentConfig): string[] {
  const errors: string[] = [];
  const founders = parseFounderWallets(config.founderWalletsCsv);
  const hasAmount = parseInitialTokenAmount(config.initialTokenAmount) !== null;
  const governanceManaged = config.authorityMode === "governance_managed";
  if (founders.errors.length > 0) {
    errors.push("Founder wallets must be comma-separated 0x addresses.");
  }
  if (founders.addresses.length > MAX_FOUNDERS) {
    errors.push(`At most ${MAX_FOUNDERS} founder wallets are allowed.`);
  }
  const perWallet = parseInitialTokenAmount(config.initialTokenAmount);
  if (perWallet !== null && (BigInt(founders.addresses.length) + 1n) * (perWallet / 10n ** 18n) > MAX_MEMBERSHIP_SUPPLY_TOKENS) {
    errors.push("Founders plus the deployer would exceed the 100,000,000 token supply cap.");
  }
  if (!hasAmount && (governanceManaged || founders.addresses.length > 0 || (config.initialTokenAmount ?? "").trim())) {
    errors.push("Initial token amount must be a whole number greater than zero.");
  }
  if (governanceManaged && founders.addresses.length === 0 && founders.errors.length === 0) {
    errors.push("At least one founder wallet is required.");
  }
  return errors;
}

/**
 * SHI-327 (R-04): an Admin-managed deploy that mints no membership tokens. It is allowed, so this is a warning the
 * admin acknowledges, not an error; Governance-managed already rejects it in `validateFounderSetup`.
 */
export function mintsNoVotingPower(config: CommunityDeploymentConfig): boolean {
  return (
    config.authorityMode === "admin_managed" &&
    parseInitialTokenAmount(config.initialTokenAmount) === null &&
    parseInitialMembers(config.initialMembersCsv).entries.length === 0
  );
}

export function validateDeploymentConfig(config: CommunityDeploymentConfig): DeploymentConfigValidation {
  const errors: string[] = [];

  if (!config.communityName.trim()) errors.push("Community name is required.");
  if (!config.communityDescription.trim()) errors.push("Community description is required.");
  if (config.allowEoaTreasury && !config.treasuryVault.trim()) errors.push("Treasury vault address is required.");
  if (!config.treasuryStableToken.trim()) errors.push("Treasury stable token address is required.");
  if (!config.supportedTokensCsv.trim()) errors.push("At least one supported token address is required.");

  if (!AUTHORITY_MODES.includes(config.authorityMode as AuthorityMode)) {
    errors.push("Authority mode is required (Admin-managed or Governance-managed).");
  }

  if (config.allowEoaTreasury && config.treasuryVault.trim() && !isAddress(config.treasuryVault)) {
    errors.push("Treasury vault must be a valid 0x address.");
  }

  if (config.treasuryStableToken.trim() && !isAddress(config.treasuryStableToken)) {
    errors.push("Treasury stable token must be a valid 0x address.");
  }

  if (config.supportedTokensCsv.trim()) {
    const tokens = config.supportedTokensCsv
      .split(",")
      .map((token) => token.trim())
      .filter(Boolean);

    if (tokens.length === 0) {
      errors.push("At least one supported token address is required.");
    } else if (tokens.some((token) => !isAddress(token))) {
      errors.push("Supported tokens must be valid comma-separated 0x addresses.");
    }
  }

  const arbitrator = (config.commerceArbitrator ?? "").trim();
  if (arbitrator && (!isAddress(arbitrator) || /^0x0{40}$/.test(arbitrator))) {
    errors.push("Commerce arbitrator must be a valid 0x contract address, or left empty.");
  }
  const investmentArbitrator = (config.investmentArbitrator ?? "").trim();
  if (investmentArbitrator && (!isAddress(investmentArbitrator) || /^0x0{40}$/.test(investmentArbitrator))) {
    errors.push("Investment arbitrator must be a valid 0x contract address, or left empty.");
  }
  const workOffersArbitrator = (config.workOffersArbitrator ?? "").trim();
  if (workOffersArbitrator && (!isAddress(workOffersArbitrator) || /^0x0{40}$/.test(workOffersArbitrator))) {
    errors.push("Work offers arbitrator must be a valid 0x contract address, or left empty.");
  }

  const policy = resolveRevenuePolicy(config);
  if (!isBps(policy.investorShareCapBps)) {
    errors.push("Investor share cap must be a whole number of basis points between 0 and 10000.");
  }
  if (!isBps(policy.workShareBps)) {
    errors.push("Work share must be a whole number of basis points between 0 and 10000.");
  }

  errors.push(...validateFounderSetup(config));

  const members = parseInitialMembers(config.initialMembersCsv);
  const verifiers = parseInitialVerifiers(config.initialVerifiersCsv);
  if (members.errors.length > 0) {
    errors.push("Initial members must be 0x addresses, optionally followed by :amount (whole tokens).");
  }
  if (verifiers.errors.length > 0) {
    errors.push("Initial verifiers must be comma-separated 0x addresses.");
  }
  const memberAddresses = members.entries.map((entry) => entry.address.toLowerCase());
  const verifierAddresses = verifiers.addresses.map((address) => address.toLowerCase());
  if (
    new Set(memberAddresses).size !== memberAddresses.length ||
    new Set(verifierAddresses).size !== verifierAddresses.length
  ) {
    errors.push("Initial members and verifiers must not repeat an address.");
  }
  const founderCount = parseFounderWallets(config.founderWalletsCsv).addresses.length;
  if (founderCount <= MAX_FOUNDERS && !fitsInOneSetup(founderCount, members.entries.length, verifiers.addresses.length)) {
    errors.push("The founders, initial members and verifiers do not fit in one transaction. Use fewer now and invite the rest after the deploy.");
  }

  return {
    isValid: errors.length === 0,
    errors
  };
}
