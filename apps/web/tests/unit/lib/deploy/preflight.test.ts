import { describe, expect, it } from "vitest";

import { buildPreflightAssessment, estimateFunding } from "../../../../lib/deploy/preflight";

describe("preflight", () => {
  it("calculates required funds with volatility buffer", () => {
    const funding = estimateFunding({
      estimatedTxCount: 10,
      estimatedGasPerTx: 100_000n,
      maxFeePerGasWei: 2_000_000_000n,
      currentBalanceWei: 1_000_000_000_000_000n,
      bufferMultiplierBps: 12500
    });

    expect(funding.requiredWei).toBeGreaterThan(0n);
    expect(funding.bufferMultiplierBps).toBe(12500);
  });

  it("blocks start when wallet/network/funds fail and avoids misleading infra error on wrong network", () => {
    const funding = estimateFunding({
      estimatedTxCount: 50,
      estimatedGasPerTx: 500_000n,
      maxFeePerGasWei: 10_000_000_000n,
      currentBalanceWei: 1n
    });

    const assessment = buildPreflightAssessment({
      walletConnected: false,
      chainId: 1,
      connectedAddress: undefined,
      supportedChainIds: [84532],
      sharedInfra: {
        addressesPresent: false,
        paramController: { hasCode: false, abiProbePassed: false },
        communityRegistry: { hasCode: false, abiProbePassed: false },
        governanceLayerFactory: { hasCode: false, abiProbePassed: false },
        verificationLayerFactory: { hasCode: false, abiProbePassed: false },
        economicLayerFactory: { hasCode: false, abiProbePassed: false },
        commerceLayerFactory: { hasCode: false, abiProbePassed: false },
        coordinationLayerFactory: { hasCode: false, abiProbePassed: false },
        isUsable: false
      },
      funding
    });

    expect(assessment.blockingReasons.length).toBeGreaterThanOrEqual(3);
    expect(assessment.blockingReasons.join(" ")).toContain("Connect wallet");
    expect(assessment.blockingReasons.join(" ")).toContain("supported network");
    expect(assessment.blockingReasons.join(" ")).not.toContain("Shared infrastructure");
  });

  it("SHI-348: blocks a supported network that has no Chainlink VRF wrapper", () => {
    const ok = { hasCode: true, abiProbePassed: true };
    const reasons = (chainId: number) =>
      buildPreflightAssessment({
        walletConnected: true,
        chainId,
        supportedChainIds: [84532, 10],
        sharedInfra: {
          addressesPresent: true, paramController: ok, communityRegistry: ok, governanceLayerFactory: ok,
          verificationLayerFactory: ok, economicLayerFactory: ok, commerceLayerFactory: ok, coordinationLayerFactory: ok, isUsable: true
        },
        funding: estimateFunding({ estimatedTxCount: 1, estimatedGasPerTx: 1n, maxFeePerGasWei: 1n, currentBalanceWei: 10n ** 18n })
      }).blockingReasons;
    expect(reasons(84532)).toEqual([]);
    expect(reasons(10)).toEqual([expect.stringMatching(/10 .*Chainlink VRF/)]);
  });
});
