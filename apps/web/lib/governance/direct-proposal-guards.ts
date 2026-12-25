import type { Address } from "viem";

import { nonZeroAddress, resolveTargetAddress, type CommunityModuleAddressMap } from "../actions/target-resolution";

import type {
  DirectProposalGuardResult,
  DirectProposalIntent,
  DirectProposalPreflightInput
} from "./direct-proposal-types";

export function validateDirectProposalShape(intent: DirectProposalIntent): DirectProposalGuardResult {
  if (!Number.isFinite(intent.communityId) || intent.communityId <= 0) {
    return { ok: false, errorType: "invalid_community", message: "Invalid community context." };
  }

  if (!intent.governorAddress) {
    return { ok: false, errorType: "governor_missing", message: "Governor is not configured for this community." };
  }

  if (!intent.description.trim()) {
    return { ok: false, errorType: "allowlist_violation", message: "Description is required." };
  }

  if (
    intent.targets.length === 0 ||
    intent.targets.length !== intent.values.length ||
    intent.targets.length !== intent.calldatas.length
  ) {
    return { ok: false, errorType: "allowlist_violation", message: "Action bundle arrays must match exactly." };
  }

  if (intent.mode === "multi_choice" && (!intent.numOptions || intent.numOptions < 2)) {
    return { ok: false, errorType: "allowlist_violation", message: "Multi-choice proposals require at least 2 options." };
  }

  return { ok: true };
}

export function validateDirectProposalPreflight(input: DirectProposalPreflightInput): DirectProposalGuardResult {
  const shape = validateDirectProposalShape(input.intent);
  if (!shape.ok) return shape;

  if (input.routeCommunityId !== input.intent.communityId) {
    return {
      ok: false,
      errorType: "context_mismatch",
      message: "Route community does not match proposal intent community."
    };
  }

  if (!input.resolvedGovernorAddress) {
    return {
      ok: false,
      errorType: "governor_missing",
      message: "Governor module is missing for this community."
    };
  }

  if (input.resolvedGovernorAddress.toLowerCase() !== input.intent.governorAddress.toLowerCase()) {
    return {
      ok: false,
      errorType: "context_mismatch",
      message: "Governor context mismatch for selected community."
    };
  }

  if (input.connectedChainId !== input.expectedChainId) {
    return {
      ok: false,
      errorType: "chain_mismatch",
      message: "Connected wallet network does not match the configured chain."
    };
  }

  return { ok: true };
}

export function validateComposerAllowlist(params: {
  intent: DirectProposalIntent;
  chainId: number;
  moduleAddressMap: CommunityModuleAddressMap;
  allowlistedSignaturesByTarget: Record<string, Set<string>>;
}): DirectProposalGuardResult {
  const { intent, chainId, moduleAddressMap, allowlistedSignaturesByTarget } = params;

  for (const action of intent.actions) {
    if (!action.targetId) {
      return {
        ok: false,
        errorType: "allowlist_violation",
        message: "Action target metadata missing. Rebuild actions using guided or expert composer."
      };
    }

    const allowlisted = allowlistedSignaturesByTarget[action.targetId]?.has(action.functionSignature);
    if (!allowlisted) {
      return {
        ok: false,
        errorType: "allowlist_violation",
        message: `Function ${action.functionSignature} is not allowlisted for ${action.targetId}.`
      };
    }

    const resolved = resolveTargetAddress(action.targetId, chainId, moduleAddressMap);
    if (!resolved || resolved.toLowerCase() !== action.target.toLowerCase()) {
      return {
        ok: false,
        errorType: "context_mismatch",
        message: `Resolved target mismatch for ${action.targetId}.`
      };
    }
  }

  return { ok: true };
}

type ModuleLike = Partial<Record<string, Address | undefined>> | null | undefined;

/**
 * Community module addresses the composer resolves targets with. The treasury Safe (`treasuryVault`), the community token, the project factory and
 * the access manager come from the module record; the TreasuryPolicyGuard is not a registry module, it is `TreasuryAdapter.guard()`
 * and is passed in (on-chain custody read). WorkOffers is an extension module and is passed in too (`useExtensionModule`).
 * The community token is an optional add-on: it is passed in when exactly one is installed (`useInstalledTokens`).
 */
export function buildModuleAddressMap(modules: ModuleLike, extras: { treasuryPolicyGuard?: Address | null; workOffers?: Address | null; communityToken?: Address | null } = {}): CommunityModuleAddressMap {
  const m = modules ?? {};
  return {
    membershipToken: m.membershipToken,
    draftsManager: m.draftsManager,
    engagements: m.engagementsManager,
    valuableActionRegistry: m.valuableActionRegistry,
    verifierPowerToken: m.verifierPowerToken,
    verifierElection: m.verifierElection,
    verifierManager: m.verifierManager,
    valuableActionSBT: m.valuableActionSBT,
    positionManager: m.positionManager,
    credentialManager: m.credentialManager,
    cohortRegistry: m.cohortRegistry,
    investmentCohortManager: m.investmentCohortManager,
    revenueRouter: m.revenueRouter,
    treasuryAdapter: m.treasuryAdapter,
    paramController: m.paramController,
    commerceDisputes: m.commerceDisputes,
    marketplace: m.marketplace,
    housingManager: m.housingManager,
    storeCatalog: nonZeroAddress(m.storeCatalog),
    sbtPermissions: nonZeroAddress(m.sbtPermissions),
    positionSanctions: nonZeroAddress(m.positionSanctions),
    projectFactory: nonZeroAddress(m.projectFactory),
    accessManager: m.accessManager,
    treasuryVault: m.treasuryVault,
    treasuryPolicyGuard: extras.treasuryPolicyGuard ?? undefined,
    workOffers: extras.workOffers ?? undefined,
    communityToken: extras.communityToken ?? undefined,
  };
}
