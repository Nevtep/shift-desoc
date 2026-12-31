import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { USDC } from "./helpers";

const SAFE = "0x00000000000000000000000000000000000000f1";
const TIMELOCK = "0x00000000000000000000000000000000000000f2";
const WALLET = "0x00000000000000000000000000000000000000f3";
const GUARD = "0x00000000000000000000000000000000000000f4";

const net = vi.hoisted(() => ({ custody: null as unknown }));
vi.mock("wagmi", () => ({ useChainId: () => 84532, useAccount: () => ({}), usePublicClient: () => ({}) }));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({ modules: { treasuryVault: SAFE, timelock: TIMELOCK, treasuryAdapter: USDC } }),
}));
vi.mock("../../../hooks/useMembers", () => ({ useIsMember: () => ({ isMember: true }) }));
vi.mock("../../../hooks/useTreasuryCustody", () => ({ useTreasuryCustody: () => ({ data: net.custody }) }));

import { usePrepareTreasuryOffer } from "../../../hooks/usePublishOffer";

const governed = { owners: [TIMELOCK], threshold: 1, policyGuard: GUARD };
const status = () => renderHook(() => usePrepareTreasuryOffer(1)).result.current.status;

describe("usePrepareTreasuryOffer", () => {
  beforeEach(() => {
    net.custody = governed;
  });

  it("is ready when the Timelock alone controls the Safe", () => {
    expect(status()).toBe("ready");
    net.custody = { ...governed, owners: [TIMELOCK.toUpperCase().replace("0X", "0x")] };
    expect(status()).toBe("ready");
  });

  it.each([
    ["a wallet owns it (admin-managed)", { owners: [WALLET] }],
    ["the Timelock shares it", { owners: [TIMELOCK, WALLET] }],
    ["it asks for two signatures", { threshold: 2 }],
  ])("a proposal cannot move the money when %s", (_name, over) => {
    net.custody = { ...governed, ...over };
    expect(status()).toBe("notGoverned");
  });

  it.each([
    ["nothing was read", null],
    ["the owners were not read", { ...governed, owners: null }],
    ["the threshold was not read", { ...governed, threshold: null }],
    ["the guard was not read", { ...governed, policyGuard: null }],
  ])("claims nothing when %s", (_name, custody) => {
    net.custody = custody;
    expect(status()).toBe("unavailable");
  });
});
