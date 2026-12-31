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
    expect(governance.expectedTxCount).toBe(1);
    expect(governance.name).toBe("Handoff Admin To Timelock");
    expect(admin.expectedTxCount).toBe(0);
    expect(admin.name).toBe("Keep Admin-Managed Authority");
    expect(find(createInitialSteps()).expectedTxCount).toBe(1);
  });

  it("re-applies the mode to existing steps without touching progress", () => {
    let steps = createInitialSteps();
    steps = transitionStep(steps, "PRECHECKS", "succeeded");
    const next = applyAuthorityModeToSteps(steps, "admin_managed");
    expect(next.find((s) => s.key === "PRECHECKS")?.status).toBe("succeeded");
    expect(next.find((s) => s.key === "FINALIZE_AUTHORITY_MODE")?.expectedTxCount).toBe(0);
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

  it("SHI-443: plans the calls of each step", () => {
    expect(sig("PROVISION_TREASURY_SAFE")).toEqual(["BootstrapCoordinator.prepareCommunity"]);
    expect(sig("CONFIGURE_ACCESS_PERMISSIONS")).toEqual([
      "CommunityRegistry.bootstrapCommunity",
      "Safe.execTransaction",
      "BootstrapCoordinator.multicall",
    ]);
    expect(sig("FINALIZE_AUTHORITY_MODE", "governance_managed")).toEqual(["BootstrapCoordinator.finishGovernanceManaged"]);
    expect(sig("FINALIZE_AUTHORITY_MODE", "admin_managed")).toEqual([]);
  });

  it("SHI-443: a community takes 10 signatures, 11 when governance manages it", () => {
    const signatures = (mode: "admin_managed" | "governance_managed") =>
      createInitialSteps(mode).reduce((total, step) => total + step.expectedTxCount, 0);
    expect(signatures("admin_managed")).toBe(10);
    expect(signatures("governance_managed")).toBe(11);
  });

  it("SHI-303: the explicit EOA treasury flow plans no guard transaction", () => {
    const ids = (step: "PROVISION_TREASURY_SAFE" | "CONFIGURE_ACCESS_PERMISSIONS") =>
      getPlannedTransactions(step, undefined, { eoaTreasury: true }).map((tx) => tx.id);
    expect(ids("PROVISION_TREASURY_SAFE")).toEqual(["prepareCommunity"]);
    expect(ids("CONFIGURE_ACCESS_PERMISSIONS")).toEqual(["bootstrapCommunity", "setUpCommunity"]);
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
