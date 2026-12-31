import { render, screen } from "@testing-library/react";
import { encodeFunctionData, getAddress, type Abi, type Address } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";

import sbtArtifact from "../../abis/ValuableActionSBT.json";
import { getCommunityTokenI18n } from "../../lib/i18n-community-token";
import { ProposalAddonActions } from "./proposal-addon-actions";

const SBT: Address = "0x00000000000000000000000000000000000000b7";
const AM: Address = "0x00000000000000000000000000000000000000a2";
const ADDON: Address = "0x00000000000000000000000000000000000000c1";
const state = vi.hoisted(() => ({ check: {} as Record<string, unknown>, asked: [] as unknown[][] }));

vi.mock("wagmi", () => ({ useChainId: () => 84532 }));
vi.mock("../../hooks/useCommunityModules", () => ({ useCommunityModules: () => ({ modules: { valuableActionSBT: SBT, accessManager: AM } }) }));
vi.mock("../../hooks/useCommunityToken", () => ({
  useTokenCheck: (...args: unknown[]) => (state.asked.push(args), { isFetching: false, isError: false, ...state.check }),
}));

const t = getCommunityTokenI18n("en");
const call = (functionName: string) => encodeFunctionData({ abi: sbtArtifact.abi as Abi, functionName, args: [ADDON] });
const show = (target: Address, data: `0x${string}`) => render(<ProposalAddonActions communityId={1} actions={[{ target, data }]} />);
const token = { address: ADDON, name: "Harvest", symbol: "HRV", supply: 0n };

beforeEach(() => {
  state.asked = [];
  state.check = { data: { problems: [], token } };
});

describe("ProposalAddonActions (SHI-330)", () => {
  it("tells the voter that the add-on is the original token of the community, and its warning", () => {
    show(SBT.toLowerCase() as Address, call("addAddon"));
    expect(state.asked[0]).toEqual([getAddress(ADDON), { sbt: SBT, accessManager: AM }]);
    const text = screen.getByTestId("proposal-addons").textContent;
    expect(text).toContain("Harvest (HRV)");
    expect(text).toContain(t.checkPassed);
    expect(text).toContain(t.warning);
  });

  it.each([
    ["another contract", { data: { problems: ["code"], token: null } }, t.proposalOther],
    ["an address without a contract", { data: { problems: ["missing"], token: null } }, t.proposalOther],
    ["a token created in another way", { data: { problems: ["origin"], token } }, t.problems.origin],
    ["a failed read", { data: undefined, isError: true }, t.proposalUnknown],
  ])("warns the voter about %s", (_name, check, text) => {
    state.check = check;
    show(SBT, call("addAddon"));
    expect(screen.getByRole("alert").textContent).toBe(text);
    expect(screen.queryByText(new RegExp(t.checkPassed))).toBeNull();
  });

  it("says nothing while it checks", () => {
    state.check = { data: { problems: [], token }, isFetching: true };
    show(SBT, call("addAddon"));
    expect(screen.getByRole("status").textContent).toBe(t.proposalChecking);
    expect(screen.queryByText(new RegExp(t.checkPassed))).toBeNull();
  });

  it.each([
    ["a removal", SBT, call("removeAddon")],
    ["a call to another contract", AM, call("addAddon")],
    ["data that cannot be read", SBT, "0x12345678"],
  ] as const)("shows nothing for %s", (_name, target, data) => {
    show(target, data);
    expect(screen.queryByTestId("proposal-addons")).toBeNull();
  });
});
