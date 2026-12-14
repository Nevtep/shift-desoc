import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const TOKEN = "0x00000000000000000000000000000000000000c1";
const USDC = "0x00000000000000000000000000000000000000d3";
const write = vi.hoisted(() => vi.fn().mockResolvedValue("0xhash"));
const holder = vi.hoisted(() => ({ paused: false }));

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ address: "0x00000000000000000000000000000000000000a1" }),
  useWriteContract: () => ({ writeContractAsync: write }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({ useCommunityModules: () => ({ modules: { communityToken: TOKEN } }) }));
vi.mock("../../../hooks/useCommunityTokenData", () => ({
  useCommunityTokenOnchain: () => ({
    status: "ready",
    state: { decimals: 18, symbol: "CT", totalSupply: 0n, maxSupply: 10n ** 24n, paused: holder.paused, treasury: "0xT", redemptionFeeBps: 100n, usdc: USDC, reserve: 0n },
  }),
  useTokenHolder: () => ({ balance: 3n * 10n ** 18n, allowance: 0n }),
}));

import { TokenMemberPanel } from "../../../components/economy/token-member-panel";
import { getEconomyI18n } from "../../../lib/i18n-economy";

const t = getEconomyI18n().token;

beforeEach(() => {
  write.mockClear();
  holder.paused = false;
});

describe("TokenMemberPanel", () => {
  it("shows the balance with the token's decimals and never the removed unbacked note", () => {
    render(<TokenMemberPanel communityId={1} />);
    expect(screen.getByText(new RegExp(`${t.balance}: 3 CT`))).toBeInTheDocument();
    expect(screen.queryByTestId("member-unbacked")).toBeNull();
  });

  it("previews the redemption fee and says it goes to the treasury", () => {
    render(<TokenMemberPanel communityId={1} />);
    fireEvent.change(screen.getAllByLabelText(t.amountLabel)[1], { target: { value: "2" } });
    expect(screen.getByTestId("redeem-preview").textContent).toContain("2 / 0.02 / 1.98");
    expect(screen.getByText(t.feeGoesToTreasury)).toBeInTheDocument();
  });

  it("disables redeem with a text reason when the amount exceeds the balance", () => {
    render(<TokenMemberPanel communityId={1} />);
    fireEvent.change(screen.getAllByLabelText(t.amountLabel)[1], { target: { value: "9" } });
    expect(screen.getByRole("button", { name: t.redeem })).toBeDisabled();
    expect(screen.getByText(t.reasons["insufficient-balance"])).toBeInTheDocument();
  });

  it("explains the pause instead of silently hiding the controls", () => {
    holder.paused = true;
    render(<TokenMemberPanel communityId={1} />);
    expect(screen.getAllByText(t.reasons.paused).length).toBeGreaterThan(0);
  });
});
