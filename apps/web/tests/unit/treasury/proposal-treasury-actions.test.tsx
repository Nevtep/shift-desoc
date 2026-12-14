import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAddress } from "viem";

import adapterAbi from "../../../abis/TreasuryAdapter.json" assert { type: "json" };
import { ProposalTreasuryActions } from "../../../components/treasury/proposal-treasury-actions";
import isafe from "../../../abis/ISafe.json" assert { type: "json" };
import { buildPayActions } from "../../../lib/treasury/spend-builder";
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
    state.summary = { guard: TX_GUARD, policyGuard: GUARD, limits: [{ token: "0x00000000000000000000000000000000000000e1", capBps: null, windowActive: true, windowSpent: null, windowCap: null }] };
    const { container } = render(<ProposalTreasuryActions communityId={1} actions={[allowAlice]} locale="en" />);
    expect(container.querySelector("progress")).toBeNull();
  });

  const reader = {
    async buildSafeExecTx(to: `0x${string}`, value: bigint, data: `0x${string}`) {
      const z = "0x0000000000000000000000000000000000000000";
      return { target: SAFE, value: 0n, data: enc({ abi: isafe.abi as never, functionName: "execTransaction", args: [to, value, data, 0, 0n, 0n, 0n, z, z, "0x"] }) };
    },
  };
  const TOKEN = getAddress("0x00000000000000000000000000000000000000c1");

  it("projects the window usage when the token's window is active", async () => {
    state.summary = { guard: TX_GUARD, policyGuard: GUARD, limits: [{ token: TOKEN, capBps: null, windowActive: true, windowSpent: 200n, windowCap: 500n }] };
    const actions = await buildPayActions(reader, { adapter: ADAPTER, token: TOKEN, rows: [{ to: ALICE, amount: 100n }] });
    render(<ProposalTreasuryActions communityId={1} actions={actions} locale="en" />);
    expect(screen.getByText("Resulting window usage: 300 of 500")).toBeTruthy();
  });

  it("does not project usage when windowActive is false, even with historical spent and cap", async () => {
    state.summary = { guard: TX_GUARD, policyGuard: GUARD, limits: [{ token: TOKEN, capBps: 500, windowActive: false, windowSpent: 200n, windowCap: 500n }] };
    const actions = await buildPayActions(reader, { adapter: ADAPTER, token: TOKEN, rows: [{ to: ALICE, amount: 100n }] });
    render(<ProposalTreasuryActions communityId={1} actions={actions} locale="en" />);
    expect(screen.getByText(`Pay 100 of ${TOKEN} to ${ALICE}`)).toBeTruthy();
    expect(screen.queryByText(/Resulting window usage/)).toBeNull();
  });

  it("falls back to the on-chain guard and never throws when the indexer summary is missing", () => {
    state.summary = null;
    const guardCall = { target: GUARD, data: "0xdeadbeef" as const };
    render(<ProposalTreasuryActions communityId={1} actions={[guardCall]} locale="en" />);
    expect(screen.getByText(`Unrecognized action on ${GUARD}`)).toBeTruthy();
  });
});
