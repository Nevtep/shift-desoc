import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAddress } from "viem";

import adapterAbi from "../../../abis/TreasuryAdapter.json" assert { type: "json" };
import { ProposalTreasuryActions } from "../../../components/treasury/proposal-treasury-actions";
import { enc } from "./helpers";

const SAFE = getAddress("0x00000000000000000000000000000000000000a1");
const ADAPTER = getAddress("0x00000000000000000000000000000000000000a2");
const GUARD = getAddress("0x00000000000000000000000000000000000000a3");
const TX_GUARD = getAddress("0x00000000000000000000000000000000000000a9");
const ALICE = getAddress("0x00000000000000000000000000000000000000d1");
const OTHER = getAddress("0x00000000000000000000000000000000000000f1");

const state = vi.hoisted(() => ({
  modules: null as null | Record<string, string | undefined>,
  summary: null as null | { guard: string | null; policyGuard: string | null; limits: unknown },
  custody: null as null | { policyGuard: string | null },
}));

vi.mock("wagmi", () => ({ useChainId: () => 84532 }));
vi.mock("../../../hooks/useCommunityModules", () => ({ useCommunityModules: () => ({ modules: state.modules }) }));
vi.mock("../../../hooks/useTreasury", () => ({ useTreasury: () => ({ data: state.summary, isLoading: false, isError: false }) }));
vi.mock("../../../hooks/useTreasuryCustody", () => ({ useTreasuryCustody: () => ({ data: state.custody, isLoading: false, isError: false }) }));

const allowAlice = { target: ADAPTER, data: enc({ abi: adapterAbi.abi as never, functionName: "setDestinationAllowed", args: [ALICE, true] }) };

beforeEach(() => {
  state.modules = { treasuryVault: SAFE, treasuryAdapter: ADAPTER };
  state.summary = { guard: TX_GUARD, policyGuard: GUARD, limits: "off" };
  state.custody = { policyGuard: GUARD };
});

describe("ProposalTreasuryActions", () => {
  it("renders decoded lines for a proposal that touches the treasury adapter", () => {
    render(<ProposalTreasuryActions communityId={1} actions={[allowAlice]} locale="en" />);
    expect(screen.getByText(`Allow destination ${ALICE}`)).toBeTruthy();
  });

  it("renders nothing for a proposal that does not touch the treasury", () => {
    const { container } = render(<ProposalTreasuryActions communityId={1} actions={[{ target: OTHER, data: "0x12345678" }]} locale="en" />);
    expect(container.innerHTML).toBe("");
  });

  it("renders nothing when the community modules are missing, without throwing", () => {
    state.modules = null;
    const { container } = render(<ProposalTreasuryActions communityId={1} actions={[allowAlice]} locale="en" />);
    expect(container.innerHTML).toBe("");
  });

  it("decodes against the policy guard, not the Safe transaction guard slot", () => {
    render(<ProposalTreasuryActions communityId={1} actions={[{ target: GUARD, data: "0xdeadbeef" }]} locale="en" />);
    expect(screen.getByText(`Unrecognized action on ${GUARD}`)).toBeTruthy();
  });

  it("projects the window only from real per-token usage (spent and cap both known)", () => {
    state.summary = { guard: TX_GUARD, policyGuard: GUARD, limits: [{ token: "0x00000000000000000000000000000000000000e1", windowActive: true, windowSpent: null, windowCap: null }] };
    const { container } = render(<ProposalTreasuryActions communityId={1} actions={[allowAlice]} locale="en" />);
    expect(container.querySelector("progress")).toBeNull();
  });

  it("falls back to the on-chain guard and never throws when the indexer summary is missing", () => {
    state.summary = null;
    const guardCall = { target: GUARD, data: "0xdeadbeef" as const };
    render(<ProposalTreasuryActions communityId={1} actions={[guardCall]} locale="en" />);
    expect(screen.getByText(`Unrecognized action on ${GUARD}`)).toBeTruthy();
  });
});
