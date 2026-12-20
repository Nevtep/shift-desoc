/**
 * Mock step executor for design/demo mode.
 * Simulates deployment progress without executing real transactions.
 * Use when wallet has insufficient balance to test the full wizard flow.
 */

import type { CommunityDeploymentConfig } from "./config";
import type { AuthorityAdminHolders, AuthorityMode, DeploymentWizardSession, PreflightAssessment, StepKey, VerificationSnapshot } from "./types";
import type { StepExecutionResult } from "./step-executor-types";
import { getStepMeta, STEP_META } from "./wizard-machine";

const MOCK_DELAY_MS = 1800;
const MOCK_COMMUNITY_ID = 99999;

function fakeTxHash(step: StepKey, index: number): `0x${string}` {
  const str = `${step}-${index}-${Date.now()}`;
  const hex = Array.from(str)
    .map((c) => c.charCodeAt(0).toString(16).padStart(2, "0"))
    .join("")
    .padEnd(64, "0")
    .slice(0, 64);
  return `0x${hex}` as `0x${string}`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createMockStepExecutor(): (
  step: StepKey,
  session: DeploymentWizardSession,
  context: { config: CommunityDeploymentConfig; chainId: number; preflight: PreflightAssessment }
) => Promise<StepExecutionResult> {
  return async (step, session, _context) => {
    await delay(MOCK_DELAY_MS);

    if (step === "PRECHECKS") {
      return {};
    }

    if (step === "DEPLOY_STACK") {
      const expectedTxCount = STEP_META.DEPLOY_STACK.expectedTxCount;
      const txHashes = Array.from({ length: expectedTxCount }, (_, i) =>
        fakeTxHash("DEPLOY_STACK", i)
      );
      return { txHashes, communityId: MOCK_COMMUNITY_ID };
    }

    if (step === "CONFIGURE_ACCESS_PERMISSIONS") {
      const expectedTxCount = STEP_META.CONFIGURE_ACCESS_PERMISSIONS.expectedTxCount;
      const txHashes = Array.from({ length: expectedTxCount }, (_, i) =>
        fakeTxHash("CONFIGURE_ACCESS_PERMISSIONS", i)
      );
      return { txHashes };
    }

    if (step === "FINALIZE_AUTHORITY_MODE") {
      const expectedTxCount = getStepMeta("FINALIZE_AUTHORITY_MODE", session.deploymentConfig?.authorityMode).expectedTxCount;
      const txHashes = Array.from({ length: expectedTxCount }, (_, i) =>
        fakeTxHash("FINALIZE_AUTHORITY_MODE", i)
      );
      return { txHashes };
    }

    if (step === "VERIFY_DEPLOYMENT") {
      return {};
    }

    return {};
  };
}

/**
 * Mock verification snapshot reader for design mode.
 * Returns all checks as passed so the wizard completes successfully.
 */
export async function mockReadVerificationSnapshot(
  _communityId: number,
  _chainId: number
): Promise<VerificationSnapshot> {
  return {
    communityId: _communityId,
    communityBinding: { ok: true },
    modules: { valuableActionRegistryMatches: true },
    vptInitialized: true,
    roles: {
      rrPositionManager: true,
      verifierManagerCallerEngagements: true,
      rrDistributor: true,
      commerceDisputesCaller: true,
      cohortRevenueRouter: true,
      housingMarketplaceCaller: true,
      cohortInvestmentRecorder: true,
      vaIssuerPositionManager: true,
      vaIssuerInvestmentCohortManager: true,
      vaIssuerCredentialManager: true,
      membershipMinterEngagements: true,
      vaSbtManagerRegistry: true,
      storeCheckoutCaller: true,
      positionSanctionsRole: true
    },
    marketplaceActive: true,
    revenueTreasurySet: true,
    commerce: { paymentTokenSet: true, paymentTokenRoutable: true, treasuryCanCollect: true, housingStockProvider: true, disputeReceiverSet: true },
    workOffers: { registered: true, treasuryCallAllowed: true },
    juryRandomness: { provider: [], network: [], roles: [], fullHistory: true },
    otherAuthority: { problems: [], fullHistory: true },
    adminApprover: { held: true, accessManager: "0x0000000000000000000000000000000000000000", account: "0x0000000000000000000000000000000000000000" },
    membershipTokenSupply: 10n ** 18n
  };
}

/** Design-mode ADMIN holders consistent with the selected authority mode. */
export function mockAuthorityHolders(mode: AuthorityMode): AuthorityAdminHolders {
  return mode === "admin_managed"
    ? { deployer: true, timelock: false, bootstrapCoordinator: false }
    : {
        deployer: false,
        timelock: true,
        bootstrapCoordinator: false,
        timelockRoles: {
          deployerOtherRoles: [],
          governorProposer: true,
          governorExecutor: true,
          governorCanceller: true,
          deployerTimelockAdmin: false
        }
      };
}
