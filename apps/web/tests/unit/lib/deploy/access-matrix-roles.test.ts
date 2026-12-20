import { describe, expect, it } from "vitest";

import { ACCESS_MATRIX, accessMatrixRows, accessRoleId } from "../../../../lib/deploy/access-matrix";

/**
 * Hand-written, independent expectation of every non-ADMIN role assignment: `target.signature -> role`, with the role
 * written by name from the contract design (who is allowed to call what), not derived from the matrix file. A wrong role
 * on a row, a row moved to ADMIN, or a new role-gated selector without a reviewed entry here fails this test.
 */
const EXPECTED_NON_ADMIN_ROLES: Record<string, string> = {
  "valuableActionRegistry.setModerator(address,bool)": "VALUABLE_ACTION_REGISTRY_MODERATOR_ROLE",
  "valuableActionRegistry.issueEngagement(address,uint8,bytes32,bytes)": "VALUABLE_ACTION_REGISTRY_ISSUER_ROLE",
  "valuableActionRegistry.issuePosition(address,bytes32,uint32,bytes)": "VALUABLE_ACTION_REGISTRY_ISSUER_ROLE",
  "valuableActionRegistry.issueInvestment(address,uint256,uint128,bytes)": "VALUABLE_ACTION_REGISTRY_ISSUER_ROLE",
  "valuableActionRegistry.closePositionToken(uint256,uint8)": "VALUABLE_ACTION_REGISTRY_ISSUER_ROLE",
  "valuableActionRegistry.issueRoleFromPosition(address,bytes32,uint32,uint64,uint64,uint8,bytes)": "VALUABLE_ACTION_REGISTRY_ISSUER_ROLE",
  "valuableActionRegistry.issueVerifiedEngagement(address,uint8,bytes32,bytes)": "VALUABLE_ACTION_REGISTRY_ISSUER_ROLE",
  // SHI-348: Engagements freezes the candidates, asks for the number, and only the provider may answer
  "verifierManager.freezeJury(uint256,uint256,address[])": "VERIFIER_MANAGER_CALLER_ROLE",
  "verifierManager.drawJury(uint256,uint256)": "VERIFIER_MANAGER_CALLER_ROLE",
  "juryRandomness.request(uint256,uint256)": "JURY_RANDOMNESS_CALLER_ROLE",
  "engagements.assignJury(uint256,uint256)": "ENGAGEMENTS_JURY_ASSIGNER_ROLE",
  "verifierManager.reportFraud(uint256,address[],string)": "VERIFIER_MANAGER_CALLER_ROLE",
  "verifierPowerToken.mint(address,uint256,string)": "VPT_ELECTION_POWER_ROLE",
  "verifierPowerToken.burn(address,uint256,string)": "VPT_ELECTION_POWER_ROLE",
  "verifierPowerToken.batchMint(address[],uint256[],string)": "VPT_ELECTION_POWER_ROLE",
  "verifierPowerToken.batchBurn(address[],uint256[],string)": "VPT_ELECTION_POWER_ROLE",
  "revenueRouter.registerPosition(uint256)": "REVENUE_ROUTER_POSITION_MANAGER_ROLE",
  "revenueRouter.unregisterPosition(uint256)": "REVENUE_ROUTER_POSITION_MANAGER_ROLE",
  "revenueRouter.routeRevenue(address,uint256,uint256)": "REVENUE_ROUTER_DISTRIBUTOR_ROLE",
  "cohortRegistry.markRecovered(uint256,uint256)": "COHORT_REVENUE_ROUTER_ROLE",
  // SHI-333: only the cohort manager opens, funds, closes, fails and releases a cohort's round
  "cohortRegistry.createCohort(uint256,uint16,uint16,uint256,uint256,bytes32)": "COHORT_INVESTMENT_RECORDER_ROLE",
  "cohortRegistry.addInvestment(uint256,address,uint256,uint256)": "COHORT_INVESTMENT_RECORDER_ROLE",
  "cohortRegistry.closeRound(uint256)": "COHORT_INVESTMENT_RECORDER_ROLE",
  "cohortRegistry.failRound(uint256)": "COHORT_INVESTMENT_RECORDER_ROLE",
  "cohortRegistry.release(uint256,uint256)": "COHORT_INVESTMENT_RECORDER_ROLE",
  "cohortRegistry.stopReleases(uint256)": "COHORT_INVESTMENT_RECORDER_ROLE",
  // SHI-333: the Marketplace opens the investor objection window for a proposed currency
  "investorApproval.openObjection(bytes32,uint64)": "INVESTOR_APPROVAL_OBJECTION_ROLE",
  "credentialManager.approveApplication(uint256)": "CREDENTIAL_MANAGER_APPROVER_ROLE",
  "credentialManager.grantCredential(bytes32,address)": "CREDENTIAL_MANAGER_APPROVER_ROLE",
  "membershipToken.mint(address,uint256,string)": "MEMBERSHIP_TOKEN_MINTER_ROLE",
  "membershipToken.batchMint(address[],uint256[],string)": "MEMBERSHIP_TOKEN_MINTER_ROLE",
  "membershipToken.emergencyBurn(address,uint256)": "MEMBERSHIP_TOKEN_GOVERNANCE_ROLE",
  "valuableActionSBT.mintEngagement(address,uint8,bytes32,bytes)": "VALUABLE_ACTION_SBT_MANAGER_ROLE",
  "valuableActionSBT.mintPosition(address,bytes32,uint32,bytes)": "VALUABLE_ACTION_SBT_MANAGER_ROLE",
  "valuableActionSBT.mintRoleFromPosition(address,bytes32,uint32,uint64,uint64,uint8,bytes)": "VALUABLE_ACTION_SBT_MANAGER_ROLE",
  "valuableActionSBT.mintInvestment(address,uint256,uint128,bytes)": "VALUABLE_ACTION_SBT_MANAGER_ROLE",
  "valuableActionSBT.setEndedAt(uint256,uint64)": "VALUABLE_ACTION_SBT_MANAGER_ROLE",
  "valuableActionSBT.closePositionToken(uint256,uint8)": "VALUABLE_ACTION_SBT_MANAGER_ROLE",
  "valuableActionSBT.updateTokenURI(uint256,string)": "VALUABLE_ACTION_SBT_MANAGER_ROLE",
  "marketplace.holdOrder(uint256)": "COMMERCE_DISPUTES_HOLDER_ROLE",
  "marketplace.onDisputeResolved(uint256,uint256)": "COMMERCE_DISPUTES_RESOLVER_ROLE",
  "storeCatalog.takeUnit(uint256)": "STORE_CHECKOUT_CALLER_ROLE",
  "storeCatalog.restoreUnit(uint256)": "STORE_CHECKOUT_CALLER_ROLE",
  "revenueRouter.suspendPosition(uint256)": "REVENUE_ROUTER_SANCTIONS_ROLE",
  "revenueRouter.resumePosition(uint256)": "REVENUE_ROUTER_SANCTIONS_ROLE",
  "housingManager.consume(uint256,address,bytes,uint256,uint256)": "HOUSING_MARKETPLACE_CALLER_ROLE",
  "housingManager.onOrderSettled(uint256,uint256,uint8)": "HOUSING_MARKETPLACE_CALLER_ROLE",
};

/** The role ids are part of the on-chain contract with the deployed AccessManagers (Roles.sol). */
const EXPECTED_ROLE_IDS: Record<string, number> = {
  VALUABLE_ACTION_REGISTRY_ISSUER_ROLE: 3,
  VALUABLE_ACTION_REGISTRY_MODERATOR_ROLE: 17,
  TREASURY_GUARDIAN_ROLE: 18,
  COMMERCE_DISPUTES_HOLDER_ROLE: 13,
  STORE_CHECKOUT_CALLER_ROLE: 19,
  COMMERCE_DISPUTES_RESOLVER_ROLE: 20,
  REVENUE_ROUTER_SANCTIONS_ROLE: 21,
  INVESTOR_APPROVAL_OBJECTION_ROLE: 22,
  JURY_RANDOMNESS_CALLER_ROLE: 23,
  ENGAGEMENTS_JURY_ASSIGNER_ROLE: 24,
  VERIFIER_MANAGER_CALLER_ROLE: 15,
  VPT_ELECTION_POWER_ROLE: 1001,
};

describe("access matrix: explicit role per non-ADMIN selector", () => {
  const actual = Object.fromEntries(
    accessMatrixRows()
      .filter((row) => row.role !== "ADMIN")
      .map((row) => [`${row.targetKey}.${row.signature}`, row.role]),
  );

  it("assigns exactly the reviewed role to every role-gated selector (no extra, no missing)", () => {
    expect(actual).toEqual(EXPECTED_NON_ADMIN_ROLES);
  });

  it("keeps the numeric ids of the roles the wizard and Hardhat both grant", () => {
    for (const [role, id] of Object.entries(EXPECTED_ROLE_IDS)) expect(accessRoleId(role)).toBe(BigInt(id));
  });

  it("every role name used by a row is a defined role", () => {
    for (const role of new Set(Object.values(actual))) expect(Object.keys(ACCESS_MATRIX.roles)).toContain(role);
  });
});
