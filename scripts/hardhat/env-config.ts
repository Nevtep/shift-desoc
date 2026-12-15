import { CommunityDeployConfig, parseHandoffFlag, parseInitialMembershipTokens } from "./community-deploy-lib";

type Env = Record<string, string | undefined>;

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return value.toLowerCase() === "true";
}

function parseCsv(csv: string | undefined): string[] {
  if (!csv) return [];
  return csv
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * The single place where deploy-community-stack, post-deploy-role-wiring and the rehearsal turn the environment into a
 * community config. VERIFY re-reads TREASURY_GUARDIANS / FOUNDER_ADDRESS from the same env, so every script must
 * agree on what they mean.
 */
export function communityConfigFromEnv(base: CommunityDeployConfig, env: Env = process.env): CommunityDeployConfig {
  const guardians = parseCsv(env.TREASURY_GUARDIANS);
  const supported = parseCsv(env.SUPPORTED_TOKENS);
  return {
    ...base,
    communityName: env.COMMUNITY_NAME || base.communityName,
    communityDescription: env.COMMUNITY_DESCRIPTION || base.communityDescription,
    communityMetadataURI: env.COMMUNITY_METADATA_URI || base.communityMetadataURI,
    founderAddress: env.FOUNDER_ADDRESS || base.founderAddress,
    treasuryGuardians: env.TREASURY_GUARDIANS ? guardians : undefined,
    treasuryVault: env.TREASURY_VAULT || base.treasuryVault,
    treasuryStableToken: env.TREASURY_STABLE_TOKEN || base.treasuryStableToken,
    supportedTokens: supported.length ? supported : base.supportedTokens,
    commerceArbitrator: env.COMMERCE_ARBITRATOR || base.commerceArbitrator,
    initialMembershipTokens: parseInitialMembershipTokens(env.INITIAL_MEMBERSHIP_TOKENS),
    handoffToGovernance: parseHandoffFlag(env.HANDOFF_TO_GOVERNANCE),
    vptMetadataURI: env.VPT_METADATA_URI || base.vptMetadataURI,
    proposalThreshold: BigInt(env.PROPOSAL_THRESHOLD || "0"),
    votingDelay: Number(env.VOTING_DELAY || base.votingDelay),
    votingPeriod: Number(env.VOTING_PERIOD || base.votingPeriod),
    executionDelay: Number(env.EXECUTION_DELAY || base.executionDelay),
    verifierPanelSize: Number(env.VERIFIER_PANEL_SIZE || base.verifierPanelSize),
    verifierMin: Number(env.VERIFIER_MIN || base.verifierMin),
    maxPanelsPerEpoch: Number(env.MAX_PANELS_PER_EPOCH || base.maxPanelsPerEpoch),
    useVPTWeighting: parseBool(env.USE_VPT_WEIGHTING, base.useVPTWeighting),
    maxWeightPerVerifier: Number(env.MAX_WEIGHT_PER_VERIFIER || base.maxWeightPerVerifier),
    cooldownAfterFraud: Number(env.COOLDOWN_AFTER_FRAUD || base.cooldownAfterFraud),
    minTreasuryBps: Number(env.MIN_TREASURY_BPS || base.minTreasuryBps),
    minPositionsBps: Number(env.MIN_POSITIONS_BPS || base.minPositionsBps),
    spilloverTarget: Number(env.SPILLOVER_TARGET || base.spilloverTarget),
    spilloverSplitBpsTreasury: Number(env.SPILLOVER_SPLIT_BPS_TREASURY || base.spilloverSplitBpsTreasury),
  };
}

/**
 * Config of the local staged run: the same env mapping as the real scripts (VERIFY reads that env), plus the legacy
 * EOA treasury (no canonical Safe on the Hardhat network) and a local stable token when none is given.
 */
export function stagedConfigFromEnv(base: CommunityDeployConfig, env: Env, localStableToken: string): CommunityDeployConfig {
  return {
    ...communityConfigFromEnv(base, env),
    allowLegacyEoaTreasury: true,
    treasuryStableToken: env.TREASURY_STABLE_TOKEN || localStableToken,
  };
}
