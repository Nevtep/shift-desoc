import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useDeployResume } from "../../../hooks/useDeployResume";
import { readVerificationSnapshot } from "../../../lib/deploy/onchain";
import { saveSession } from "../../../lib/deploy/session-store";
import type { VerificationSnapshot } from "../../../lib/deploy/types";
import { createInitialSession } from "../../../lib/deploy/wizard-machine";
import { mockWagmiHooks, TestWrapper } from "../utils";

vi.mock("../../../lib/deploy/onchain", () => ({ readVerificationSnapshot: vi.fn() }));
vi.mock("../../../hooks/useCachedPublicClient", () => {
  const client = { raw: {} };
  return { useCachedPublicClient: () => client };
});

const WALLET = "0xabc1230000000000000000000000000000000000";
const TIMELOCK = "0x1000000000000000000000000000000000000005";

const snapshot = (held?: boolean): VerificationSnapshot => ({
  communityId: 1,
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
    vaIssuerRequestHub: true,
    vaIssuerPositionManager: true,
    vaIssuerInvestmentCohortManager: true,
    vaIssuerCredentialManager: true,
    membershipMinterEngagements: true,
    vaSbtManagerRegistry: true
  },
  marketplaceActive: true,
  revenueTreasurySet: true,
  authority: { deployer: true, timelock: false, bootstrapCoordinator: false },
  membership: { typeDefined: true, deployerIsMember: true },
  treasuryExpected: false,
  ...(held === undefined ? {} : { adminApprover: { held, accessManager: TIMELOCK, account: WALLET } })
});

function saveAdminSession() {
  const session = createInitialSession(WALLET, 84532);
  session.communityId = 1;
  session.targetType = "registered";
  session.status = "in-progress";
  session.deploymentConfig = { authorityMode: "admin_managed", allowEoaTreasury: true } as never;
  session.deploymentAddresses = { timelock: TIMELOCK } as never;
  saveSession(session);
}

describe("useDeployResume and the admin approver role (SHI-327)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.mocked(readVerificationSnapshot).mockReset();
    mockWagmiHooks({ connected: true, address: WALLET, chainId: 84532 });
  });

  it("probes the deployer on chain so role 16 is read", async () => {
    saveAdminSession();
    vi.mocked(readVerificationSnapshot).mockResolvedValue(snapshot(true));
    const { result } = renderHook(() => useDeployResume(), { wrapper: TestWrapper });

    const resumed = await result.current.resume({ communityId: 1 });

    expect(vi.mocked(readVerificationSnapshot).mock.calls[0][4]).toMatchObject({ deployer: WALLET });
    expect(resumed?.status).toBe("completed");
  });

  it.each([
    ["is missing", false],
    ["was not read", undefined]
  ])("does not report completed when role 16 %s", async (_label, held) => {
    saveAdminSession();
    vi.mocked(readVerificationSnapshot).mockResolvedValue(snapshot(held));
    const onchain = renderHook(() => useDeployResume(), { wrapper: TestWrapper });
    expect((await onchain.result.current.resume({ communityId: 1 }))?.status).toBe("in-progress");

    const custom = renderHook(() => useDeployResume(async () => snapshot(held)), { wrapper: TestWrapper });
    expect((await custom.result.current.resume({ communityId: 1 }))?.status).toBe("in-progress");
  });
});
