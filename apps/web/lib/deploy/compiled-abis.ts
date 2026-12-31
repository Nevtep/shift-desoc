import type { Abi } from "viem";

import bootstrapCoordinatorArtifact from "../../abis/BootstrapCoordinator.json" assert { type: "json" };
import commerceDisputesArtifact from "../../abis/CommerceDisputes.json" assert { type: "json" };
import cohortRegistryArtifact from "../../abis/CohortRegistry.json" assert { type: "json" };
import engagementsArtifact from "../../abis/Engagements.json" assert { type: "json" };
import juryRandomnessArtifact from "../../abis/JuryRandomness.json" assert { type: "json" };
import draftsManagerArtifact from "../../abis/DraftsManager.json" assert { type: "json" };
import projectFactoryArtifact from "../../abis/ProjectFactory.json" assert { type: "json" };
import shiftGovernorArtifact from "../../abis/ShiftGovernor.json" assert { type: "json" };
import communityRegistryArtifact from "../../abis/CommunityRegistry.json" assert { type: "json" };
import housingManagerArtifact from "../../abis/HousingManager.json" assert { type: "json" };
import investmentCohortManagerArtifact from "../../abis/InvestmentCohortManager.json" assert { type: "json" };
import marketplaceArtifact from "../../abis/Marketplace.json" assert { type: "json" };
import storeCatalogArtifact from "../../abis/StoreCatalog.json" assert { type: "json" };
import membershipTokenArtifact from "../../abis/MembershipTokenERC20Votes.json" assert { type: "json" };
import paramControllerArtifact from "../../abis/ParamController.json" assert { type: "json" };
import treasuryPolicyGuardArtifact from "../../abis/TreasuryPolicyGuard.json" assert { type: "json" };
import revenueRouterArtifact from "../../abis/RevenueRouter.json" assert { type: "json" };
import safeHandoffHelperArtifact from "../../abis/SafeHandoffHelper.json" assert { type: "json" };
import shiftAccessManagerArtifact from "../../abis/ShiftAccessManager.json" assert { type: "json" };
import shiftTimelockArtifact from "../../abis/ShiftTimelockController.json" assert { type: "json" };
import treasuryAdapterArtifact from "../../abis/TreasuryAdapter.json" assert { type: "json" };
import valuableActionRegistryArtifact from "../../abis/ValuableActionRegistry.json" assert { type: "json" };
import verifierPowerTokenArtifact from "../../abis/VerifierPowerToken1155.json" assert { type: "json" };
import workOffersArtifact from "../../abis/WorkOffers.json" assert { type: "json" };

// Single ABI source for the deploy wizard: the artifacts generated from the Solidity
// sources by `pnpm forge:build` (scripts/copy-web-abis.js). Never declare an inline ABI.
export const COMMUNITY_REGISTRY_ABI = communityRegistryArtifact.abi as Abi;
export const MEMBERSHIP_TOKEN_ABI = membershipTokenArtifact.abi as Abi;
export const PARAM_CONTROLLER_ABI = paramControllerArtifact.abi as Abi;
export const SHIFT_ACCESS_MANAGER_ABI = shiftAccessManagerArtifact.abi as Abi;
export const SHIFT_GOVERNOR_ABI = shiftGovernorArtifact.abi as Abi;
export const SHIFT_TIMELOCK_ABI = shiftTimelockArtifact.abi as Abi;
export const VERIFIER_POWER_TOKEN_ABI = verifierPowerTokenArtifact.abi as Abi;
export const VALUABLE_ACTION_REGISTRY_ABI = valuableActionRegistryArtifact.abi as Abi;
export const REVENUE_ROUTER_ABI = revenueRouterArtifact.abi as Abi;
export const TREASURY_ADAPTER_ABI = treasuryAdapterArtifact.abi as Abi;
export const COHORT_REGISTRY_ABI = cohortRegistryArtifact.abi as Abi;
export const HOUSING_MANAGER_ABI = housingManagerArtifact.abi as Abi;
export const INVESTMENT_COHORT_MANAGER_ABI = investmentCohortManagerArtifact.abi as Abi;
export const TREASURY_POLICY_GUARD_ABI = treasuryPolicyGuardArtifact.abi as Abi;
export const SAFE_HANDOFF_HELPER_ABI = safeHandoffHelperArtifact.abi as Abi;
export const MARKETPLACE_ABI = marketplaceArtifact.abi as Abi;
export const STORE_CATALOG_ABI = storeCatalogArtifact.abi as Abi;
export const BOOTSTRAP_COORDINATOR_ABI = bootstrapCoordinatorArtifact.abi as Abi;
export const COMMERCE_DISPUTES_ABI = commerceDisputesArtifact.abi as Abi;
export const WORK_OFFERS_ABI = workOffersArtifact.abi as Abi;
export const ENGAGEMENTS_ABI = engagementsArtifact.abi as Abi;
export const JURY_RANDOMNESS_ABI = juryRandomnessArtifact.abi as Abi;
// Every AccessManaged module exposes `authority()`; ValuableActionRegistry is the one the wizard probes.
export const ACCESS_MANAGED_AUTHORITY_ABI = valuableActionRegistryArtifact.abi as Abi;

export const COMPILED_ABIS = {
  COMMUNITY_REGISTRY_ABI,
  MEMBERSHIP_TOKEN_ABI,
  PARAM_CONTROLLER_ABI,
  SHIFT_ACCESS_MANAGER_ABI,
  SHIFT_GOVERNOR_ABI,
  SHIFT_TIMELOCK_ABI,
  VERIFIER_POWER_TOKEN_ABI,
  VALUABLE_ACTION_REGISTRY_ABI,
  REVENUE_ROUTER_ABI,
  TREASURY_ADAPTER_ABI,
  COHORT_REGISTRY_ABI,
  HOUSING_MANAGER_ABI,
  INVESTMENT_COHORT_MANAGER_ABI,
  TREASURY_POLICY_GUARD_ABI,
  SAFE_HANDOFF_HELPER_ABI,
  MARKETPLACE_ABI,
  STORE_CATALOG_ABI,
  BOOTSTRAP_COORDINATOR_ABI,
  ACCESS_MANAGED_AUTHORITY_ABI,
  COMMERCE_DISPUTES_ABI,
  WORK_OFFERS_ABI,
  ENGAGEMENTS_ABI,
  JURY_RANDOMNESS_ABI,
} as const;
export const DRAFTS_MANAGER_ABI = draftsManagerArtifact.abi as Abi;
export const PROJECT_FACTORY_ABI = projectFactoryArtifact.abi as Abi;
