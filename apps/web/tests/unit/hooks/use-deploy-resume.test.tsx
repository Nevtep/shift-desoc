import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useDeployResume } from "../../../hooks/useDeployResume";
import { listSessions, saveSession } from "../../../lib/deploy/session-store";
import { createInitialSession, transitionStep } from "../../../lib/deploy/wizard-machine";
import { mockWagmiHooks, TestWrapper } from "../utils";

describe("useDeployResume", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("allows same wallet and blocks different wallet", async () => {
    const session = createInitialSession("0xabc1230000000000000000000000000000000000", 84532);
    session.status = "failed";
    saveSession(session);

    mockWagmiHooks({ connected: true, address: "0xabc1230000000000000000000000000000000000", chainId: 84532 });
    const { result: sameWallet } = renderHook(() => useDeployResume(), { wrapper: TestWrapper });
    const resumed = await sameWallet.current.resume();
    expect(resumed).not.toBeNull();

    mockWagmiHooks({ connected: true, address: "0xdef4560000000000000000000000000000000000", chainId: 84532 });
    const { result: differentWallet } = renderHook(() => useDeployResume(), { wrapper: TestWrapper });
    const blocked = await differentWallet.current.resume();
    expect(blocked).toBeNull();
  });

  it.each([
    ["its community", { communityId: 7 }, { communityId: 7 }],
    ["its session, before the community exists", {}, { sessionId: "started-by-a" }],
  ])("names the account that started the deployment, and recovers nothing for another one, from %s (SHI-353)", async (_, fields, target) => {
    const owner = "0xabc1230000000000000000000000000000000000";
    saveSession({ ...createInitialSession(owner, 84532), sessionId: "started-by-a", status: "failed", ...fields });
    mockWagmiHooks({ connected: true, address: "0xdef4560000000000000000000000000000000000", chainId: 84532 });
    const recover = vi.fn(async () => [7]);
    const { result } = renderHook(() => useDeployResume(undefined, recover), { wrapper: TestWrapper });

    let resumed: unknown;
    await act(async () => void (resumed = await result.current.resume(target)));
    expect(resumed).toBeNull();
    expect(result.current.error).toMatch(new RegExp(`not using the account ${owner}.*nothing was sent`, "i"));
    expect(recover).not.toHaveBeenCalled();
    expect(listSessions()).toHaveLength(1);
  });

  it("uses on-chain reader for registered communities and ignores local deployment json authority", async () => {
    const session = createInitialSession("0xabc1230000000000000000000000000000000000", 84532);
    session.status = "in-progress";
    session.communityId = 1;
    session.targetType = "registered";
    saveSession(session);

    mockWagmiHooks({ connected: true, address: "0xabc1230000000000000000000000000000000000", chainId: 84532 });

    const { result } = renderHook(
      () =>
        useDeployResume(async () => ({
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
            vaSbtManagerRegistry: true
          },
          marketplaceActive: true,
          revenueTreasurySet: true
        })),
      { wrapper: TestWrapper }
    );

    const resumed = await result.current.resume({ communityId: 1 });
    expect(resumed?.status).toBe("completed");
  });

  it("recovers first incomplete registered community when wallet has multiple communities", async () => {
    mockWagmiHooks({ connected: true, address: "0xabc1230000000000000000000000000000000000", chainId: 84532 });

    const { result } = renderHook(
      () =>
        useDeployResume(
          async (communityId) => {
            if (communityId === 4) {
              return {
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
                  vaSbtManagerRegistry: true
                },
                marketplaceActive: true,
                revenueTreasurySet: true
              };
            }

            return {
              modules: { valuableActionRegistryMatches: false },
              vptInitialized: false,
              roles: {
                rrPositionManager: false,
                verifierManagerCallerEngagements: false,
                rrDistributor: false,
                commerceDisputesCaller: false,
                cohortRevenueRouter: false,
                housingMarketplaceCaller: false,
                cohortInvestmentRecorder: false,
                vaIssuerPositionManager: false,
                vaIssuerInvestmentCohortManager: false,
                vaIssuerCredentialManager: false,
                membershipMinterEngagements: false,
                vaSbtManagerRegistry: false
              },
              marketplaceActive: false,
              revenueTreasurySet: false
            };
          },
          async () => [4, 3]
        ),
      { wrapper: TestWrapper }
    );

    const resumed = await result.current.resume();
    expect(resumed?.communityId).toBe(3);
    expect(resumed?.targetType).toBe("registered");
    expect(resumed?.status).toBe("in-progress");
    expect(resumed?.steps.find((step) => step.key === "PRECHECKS")?.status).toBe("succeeded");
    expect(resumed?.steps.find((step) => step.key === "DEPLOY_STACK")?.status).toBe("failed");
  });

  it("hydrates deployment config when resuming recovered on-chain community", async () => {
    mockWagmiHooks({ connected: true, address: "0xabc1230000000000000000000000000000000000", chainId: 84532 });

    const { result } = renderHook(
      () =>
        useDeployResume(
          async () => ({
            modules: { valuableActionRegistryMatches: false },
            vptInitialized: false,
            roles: {
              rrPositionManager: false,
              verifierManagerCallerEngagements: false,
              rrDistributor: false,
              commerceDisputesCaller: false,
              cohortRevenueRouter: false,
              housingMarketplaceCaller: false,
              cohortInvestmentRecorder: false,
              vaIssuerPositionManager: false,
              vaIssuerInvestmentCohortManager: false,
              vaIssuerCredentialManager: false,
              membershipMinterEngagements: false,
              vaSbtManagerRegistry: false
            },
            marketplaceActive: false,
            revenueTreasurySet: false
          }),
          async () => [3],
          async () => ({
            communityName: "Recovered Community",
            communityDescription: "Recovered description",
            communityMetadataUri: "ipfs://recovered",
            treasuryVault: "0x1111111111111111111111111111111111111111",
            treasuryStableToken: "0x2222222222222222222222222222222222222222",
            supportedTokensCsv: "0x2222222222222222222222222222222222222222",
            authorityMode: "governance_managed" as const
          })
        ),
      { wrapper: TestWrapper }
    );

    const resumed = await result.current.resume();
    expect(resumed?.deploymentConfig?.communityName).toBe("Recovered Community");
    expect(resumed?.deploymentConfig?.treasuryStableToken).toBe(
      "0x2222222222222222222222222222222222222222"
    );
  });

  it("does not inherit the authority mode of another community when recovering a registered one", async () => {
    mockWagmiHooks({ connected: true, address: "0xabc1230000000000000000000000000000000000", chainId: 84532 });

    const other = createInitialSession("0xabc1230000000000000000000000000000000000", 84532);
    other.communityId = 9;
    other.status = "completed";
    other.deploymentConfig = {
      communityName: "Other",
      communityDescription: "",
      communityMetadataUri: "",
      treasuryVault: "0x1111111111111111111111111111111111111111",
      treasuryStableToken: "0x2222222222222222222222222222222222222222",
      supportedTokensCsv: "0x2222222222222222222222222222222222222222",
      authorityMode: "governance_managed"
    };
    saveSession(other);

    const failing = {
      modules: { valuableActionRegistryMatches: false },
      vptInitialized: false,
      roles: {
        rrPositionManager: false,
        verifierManagerCallerEngagements: false,
        rrDistributor: false,
        commerceDisputesCaller: false,
        cohortRevenueRouter: false,
        housingMarketplaceCaller: false,
        cohortInvestmentRecorder: false,
        vaIssuerPositionManager: false,
        vaIssuerInvestmentCohortManager: false,
        vaIssuerCredentialManager: false,
        membershipMinterEngagements: false,
        vaSbtManagerRegistry: false
      },
      marketplaceActive: false,
      revenueTreasurySet: false
    };

    const { result } = renderHook(
      () => useDeployResume(async () => failing, async () => [3], async () => null),
      { wrapper: TestWrapper }
    );

    const resumed = await result.current.resume();
    expect(resumed?.communityId).toBe(3);
    expect(resumed?.deploymentConfig?.authorityMode).toBeUndefined();
    expect(resumed?.deploymentConfig?.communityName).not.toBe("Other");
  });

  const PASSING_SNAPSHOT = async () => ({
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
      vaSbtManagerRegistry: true
    },
    marketplaceActive: true,
    revenueTreasurySet: true
  });

  it("SHI-176: does not report completed when access is configured but authority was never finalized", async () => {
    const session = createInitialSession("0xabc1230000000000000000000000000000000000", 84532);
    session.status = "in-progress";
    session.communityId = 1;
    session.targetType = "registered";
    for (const key of ["PRECHECKS", "PROVISION_TREASURY_SAFE", "DEPLOY_STACK", "CONFIGURE_ACCESS_PERMISSIONS"] as const) {
      session.steps = transitionStep(session.steps, key, "succeeded");
    }
    saveSession(session);

    mockWagmiHooks({ connected: true, address: "0xabc1230000000000000000000000000000000000", chainId: 84532 });
    const { result } = renderHook(() => useDeployResume(PASSING_SNAPSHOT as never), { wrapper: TestWrapper });

    const resumed = await result.current.resume({ communityId: 1 });
    expect(resumed?.status).toBe("in-progress");
  });

  it("SHI-176: makes an interrupted (running) FINALIZE_AUTHORITY_MODE step runnable again", async () => {
    const session = createInitialSession("0xabc1230000000000000000000000000000000000", 84532);
    session.status = "in-progress";
    for (const key of ["PRECHECKS", "PROVISION_TREASURY_SAFE", "DEPLOY_STACK", "CONFIGURE_ACCESS_PERMISSIONS"] as const) {
      session.steps = transitionStep(session.steps, key, "succeeded");
    }
    session.steps = transitionStep(session.steps, "FINALIZE_AUTHORITY_MODE", "running");
    saveSession(session);

    mockWagmiHooks({ connected: true, address: "0xabc1230000000000000000000000000000000000", chainId: 84532 });
    const { result } = renderHook(() => useDeployResume(), { wrapper: TestWrapper });

    const resumed = await result.current.resume();
    const finalize = resumed?.steps.find((step) => step.key === "FINALIZE_AUTHORITY_MODE");
    expect(finalize?.status).toBe("pending");
  });
});
