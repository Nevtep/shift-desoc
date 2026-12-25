import { describe, expect, it } from "vitest";

import {
  applyAuthorityModeToSteps,
  createInitialSession,
  createInitialSteps,
  firstIncompleteStep,
  getPlannedTransactions,
  isCreatedState,
  nextRunnableStep,
  recordStepTx,
  transitionStep
} from "../../../../lib/deploy/wizard-machine";

describe("wizard-machine", () => {
  it("creates deterministic default step order", () => {
    const steps = createInitialSteps();
    expect(steps.map((s) => s.key)).toEqual([
      "PRECHECKS",
      "PROVISION_TREASURY_SAFE",
      "DEPLOY_STACK",
      "CONFIGURE_ACCESS_PERMISSIONS",
      "FINALIZE_AUTHORITY_MODE",
      "VERIFY_DEPLOYMENT"
    ]);
  });

  it("sizes FINALIZE_AUTHORITY_MODE for the selected authority mode", () => {
    const find = (steps: ReturnType<typeof createInitialSteps>) =>
      steps.find((s) => s.key === "FINALIZE_AUTHORITY_MODE")!;
    const governance = find(createInitialSteps("governance_managed"));
    const admin = find(createInitialSteps("admin_managed"));
    expect(governance.expectedTxCount).toBe(9);
    expect(governance.name).toBe("Handoff Admin To Timelock");
    expect(admin.expectedTxCount).toBe(2);
    expect(admin.name).toBe("Keep Admin-Managed Authority");
    expect(find(createInitialSteps()).expectedTxCount).toBe(9);
  });

  it("re-applies the mode to existing steps without touching progress", () => {
    let steps = createInitialSteps();
    steps = transitionStep(steps, "PRECHECKS", "succeeded");
    const next = applyAuthorityModeToSteps(steps, "admin_managed");
    expect(next.find((s) => s.key === "PRECHECKS")?.status).toBe("succeeded");
    expect(next.find((s) => s.key === "FINALIZE_AUTHORITY_MODE")?.expectedTxCount).toBe(2);
  });

  it("tracks tx confirmations per step", () => {
    const steps = createInitialSteps();
    const updated = recordStepTx(steps, "DEPLOY_STACK", "0x123" as `0x${string}`);
    const deploy = updated.find((s) => s.key === "DEPLOY_STACK");
    expect(deploy?.confirmedTxCount).toBe(1);
    expect(deploy?.txHashes).toEqual(["0x123"]);
  });

  it("infers first incomplete step and next runnable step", () => {
    let steps = createInitialSteps();
    steps = transitionStep(steps, "PRECHECKS", "succeeded");
    expect(firstIncompleteStep(steps)).toBe("PROVISION_TREASURY_SAFE");
    expect(nextRunnableStep(steps)).toBe("PROVISION_TREASURY_SAFE");
    steps = transitionStep(steps, "PROVISION_TREASURY_SAFE", "succeeded");
    expect(firstIncompleteStep(steps)).toBe("DEPLOY_STACK");
    expect(nextRunnableStep(steps)).toBe("DEPLOY_STACK");
  });

  it("marks created state only after registration + verify success", () => {
    const session = createInitialSession("0xabc1230000000000000000000000000000000000", 84532);
    expect(isCreatedState(session)).toBe(false);

    session.communityId = 1;
    session.steps = transitionStep(session.steps, "VERIFY_DEPLOYMENT", "succeeded");
    expect(isCreatedState(session)).toBe(true);
  });
});

describe("planned transactions for steps 3 and 4", () => {
  const sig = (key: Parameters<typeof getPlannedTransactions>[0], mode?: Parameters<typeof getPlannedTransactions>[1]) =>
    getPlannedTransactions(key, mode).map((tx) => `${tx.contract}.${tx.functionName}`);

  it("SHI-245: step 3 deploys and installs the treasury guard right after the registry bootstrap, then wires policy readers last", () => {
    expect(sig("CONFIGURE_ACCESS_PERMISSIONS")).toEqual([
      "CommunityRegistry.bootstrapCommunity",
      "TreasuryPolicyGuard.constructor",
      "Safe.setModuleGuard",
      "Safe.setGuard",
      "TreasuryAdapter.setGuard",
      "TreasuryPolicyGuard.bindTimelock",
      "BootstrapCoordinator.bootstrapAccessAndRuntime",
      "BootstrapCoordinator.bootstrapMembership",
      "CommunityRegistry.setExtensionModule",
      "CohortRegistry.setParamController",
      "HousingManager.setParamController",
      "HousingManager.setCommunityTreasury",
      "RevenueRouter.setSupportedToken",
      "TreasuryAdapter.setCallAllowed",
      "StoreCatalog.setStockProvider",
      "CommerceDisputes.setDisputeReceiver",
      "CohortRegistry.setInvestorApproval",
      "CohortRegistry.setRevenueRouter",
      "CohortRegistry.setCohortManager",
      "Marketplace.setInvestorApproval",
      "Engagements.setJuryRandomness",
      "CommunityRegistry.setExtensionModule",
      "TreasuryAdapter.setCallAllowed"
    ]);
  });

  it("SHI-303: the explicit EOA treasury flow plans no Safe or guard transaction", () => {
    const legacy = getPlannedTransactions("CONFIGURE_ACCESS_PERMISSIONS", undefined, { eoaTreasury: true }).map(
      (tx) => `${tx.contract}.${tx.functionName}`,
    );
    expect(legacy).toEqual([
      "CommunityRegistry.bootstrapCommunity",
      "BootstrapCoordinator.bootstrapAccessAndRuntime",
      "BootstrapCoordinator.bootstrapMembership",
      "CommunityRegistry.setExtensionModule",
      "CohortRegistry.setParamController",
      "HousingManager.setParamController",
      "HousingManager.setCommunityTreasury",
      "RevenueRouter.setSupportedToken",
      "TreasuryAdapter.setCallAllowed",
      "StoreCatalog.setStockProvider",
      "CommerceDisputes.setDisputeReceiver",
      "CohortRegistry.setInvestorApproval",
      "CohortRegistry.setRevenueRouter",
      "CohortRegistry.setCohortManager",
      "Marketplace.setInvestorApproval",
      "Engagements.setJuryRandomness",
      "CommunityRegistry.setExtensionModule",
      "TreasuryAdapter.setCallAllowed"
    ]);
    expect(getPlannedTransactions("PROVISION_TREASURY_SAFE", undefined, { eoaTreasury: true })).toEqual([]);
    expect(getPlannedTransactions("PROVISION_TREASURY_SAFE").map((tx) => tx.functionName)).toEqual(["createProxyWithNonce"]);
  });

  it("SHI-333: plans the investment arbitrator right after the investor wiring, only when one is configured", () => {
    const plan = (investmentArbitrator?: boolean) =>
      getPlannedTransactions("CONFIGURE_ACCESS_PERMISSIONS", undefined, { eoaTreasury: true, investmentArbitrator }).map(
        (tx) => `${tx.contract}.${tx.functionName}`,
      );
    expect(plan(true).at(plan(true).indexOf("Marketplace.setInvestorApproval") + 1)).toBe("InvestmentCohortManager.setArbitrator");
    expect(plan(true)).toHaveLength(plan(false).length + 1);
    expect(plan(false)).not.toContain("InvestmentCohortManager.setArbitrator");
  });

  it("SHI-348: plans the jury randomness provider once, before the work offers", () => {
    const plan = getPlannedTransactions("CONFIGURE_ACCESS_PERMISSIONS", undefined, { eoaTreasury: true }).map((tx) => tx.id);
    expect(plan.filter((id) => id === "setJuryRandomness")).toHaveLength(1);
    expect(plan.indexOf("setJuryRandomness")).toBe(plan.indexOf("registerWorkOffers") - 1);
  });

  it("SHI-337: plans the work offers arbitrator last, only when one is configured", () => {
    const plan = (workOffersArbitrator?: boolean) =>
      getPlannedTransactions("CONFIGURE_ACCESS_PERMISSIONS", undefined, { eoaTreasury: true, workOffersArbitrator }).map(
        (tx) => `${tx.contract}.${tx.functionName}`,
      );
    expect(plan(true).slice(-3)).toEqual([
      "CommunityRegistry.setExtensionModule",
      "TreasuryAdapter.setCallAllowed",
      "WorkOffers.setArbitrator"
    ]);
    expect(plan(false)).not.toContain("WorkOffers.setArbitrator");
  });

  it("SHI-236: plans one extra bootstrapMembership per additional founder, right after the first", () => {
    expect(
      getPlannedTransactions("CONFIGURE_ACCESS_PERMISSIONS", undefined, { founderAdmissions: 2, eoaTreasury: true }).map((tx) => tx.functionName)
    ).toEqual([
      "bootstrapCommunity",
      "bootstrapAccessAndRuntime",
      "bootstrapMembership",
      "bootstrapMembership",
      "bootstrapMembership",
      "setExtensionModule",
      "setParamController",
      "setParamController",
      "setCommunityTreasury",
      "setSupportedToken",
      "setCallAllowed",
      "setStockProvider",
      "setDisputeReceiver",
      "setInvestorApproval",
      "setRevenueRouter",
      "setCohortManager",
      "setInvestorApproval",
      "setJuryRandomness",
      "setExtensionModule",
      "setCallAllowed"
    ]);
  });

  it("lists the Governor timelock roles, the timelock admin renounce, then grant, coordinator revoke and deployer revoke for governance-managed step 4", () => {
    expect(sig("FINALIZE_AUTHORITY_MODE", "governance_managed")).toEqual([
      "TimelockController.grantRole",
      "TimelockController.grantRole",
      "TimelockController.grantRole",
      "TimelockController.renounceRole",
      "Safe.execTransaction",
      "CommunityRegistry.transferCommunityAdmin",
      "AccessManager.grantRole",
      "AccessManager.revokeRole",
      "AccessManager.revokeRole"
    ]);
  });

  it("lists the coordinator revoke and the approver grant for admin-managed step 4", () => {
    expect(sig("FINALIZE_AUTHORITY_MODE", "admin_managed")).toEqual(["AccessManager.revokeRole", "AccessManager.grantRole"]);
  });

  it("keeps expectedTxCount equal to the planned list length and never plans other steps", () => {
    for (const mode of ["governance_managed", "admin_managed"] as const) {
      for (const step of createInitialSteps(mode)) {
        const planned = getPlannedTransactions(step.key, mode);
        if (
          step.key === "PROVISION_TREASURY_SAFE" ||
          step.key === "CONFIGURE_ACCESS_PERMISSIONS" ||
          step.key === "FINALIZE_AUTHORITY_MODE"
        ) {
          expect(step.expectedTxCount).toBe(planned.length);
        } else {
          expect(planned).toEqual([]);
        }
      }
    }
  });
});

describe("admin-managed finalization plan (SHI-327)", () => {
  it("keeps the credential approver role on the admin wallet after revoking the coordinator", () => {
    expect(
      getPlannedTransactions("FINALIZE_AUTHORITY_MODE", "admin_managed").map((tx) => tx.functionName)
    ).toEqual(["revokeRole", "grantRole"]);
    expect(
      getPlannedTransactions("FINALIZE_AUTHORITY_MODE", "governance_managed").map((tx) => tx.id)
    ).not.toContain("keepCredentialApprover");
  });
});
