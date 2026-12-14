import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const TOKEN = "0x00000000000000000000000000000000000000c1";
const USDC = "0x00000000000000000000000000000000000000d3";
const write = vi.hoisted(() => vi.fn().mockResolvedValue("0xhash"));
const holder = vi.hoisted(() => ({ paused: false, allowance: 0n, usdcBalance: 100n * 10n ** 18n }));
const waitReceipt = vi.hoisted(() => vi.fn());

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ address: "0x00000000000000000000000000000000000000a1" }),
  useWriteContract: () => ({ writeContractAsync: write }),
  usePublicClient: () => ({ waitForTransactionReceipt: waitReceipt }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({ useCommunityModules: () => ({ modules: { communityToken: TOKEN } }) }));
vi.mock("../../../hooks/useCommunityTokenData", () => ({
  useCommunityTokenOnchain: () => ({
    status: "ready",
    state: { decimals: 18, symbol: "CT", totalSupply: 0n, maxSupply: 10n ** 24n, paused: holder.paused, treasury: "0xT", redemptionFeeBps: 100n, usdc: USDC, reserve: 0n },
  }),
  useTokenHolder: () => ({ balance: 3n * 10n ** 18n, allowance: holder.allowance, usdcBalance: holder.usdcBalance }),
}));

import { TokenMemberPanel } from "../../../components/economy/token-member-panel";
import { getEconomyI18n } from "../../../lib/i18n-economy";

const t = getEconomyI18n().token;

beforeEach(() => {
  write.mockReset().mockResolvedValue("0xhash");
  waitReceipt.mockReset().mockResolvedValue({ status: "success" });
  holder.paused = false;
  holder.allowance = 0n;
  holder.usdcBalance = 100n * 10n ** 18n;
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

  it("says in text when the amount has more decimals than the token and never rounds it", () => {
    render(<TokenMemberPanel communityId={1} />);
    fireEvent.change(screen.getAllByLabelText(t.amountLabel)[0], { target: { value: "1.0000000000000000009" } });
    expect(screen.getByRole("alert").textContent).toContain(t.tooManyDecimals(18));
    expect(screen.getByRole("button", { name: t.mint })).toBeDisabled();
  });

  it("blocks minting when the wallet's USDC balance is below the amount", () => {
    holder.allowance = 10n ** 24n;
    holder.usdcBalance = 1n * 10n ** 18n;
    render(<TokenMemberPanel communityId={1} />);
    fireEvent.change(screen.getAllByLabelText(t.amountLabel)[0], { target: { value: "2" } });
    expect(screen.getByRole("button", { name: t.mint })).toBeDisabled();
    expect(screen.getByText(t.reasons["insufficient-usdc"])).toBeInTheDocument();
  });

  it("waits for the receipt before saying submitted, and disables the actions meanwhile", async () => {
    let mined!: (v: { status: string }) => void;
    waitReceipt.mockReturnValue(new Promise((r) => (mined = r)));
    holder.allowance = 10n ** 24n;
    render(<TokenMemberPanel communityId={1} />);
    fireEvent.change(screen.getAllByLabelText(t.amountLabel)[0], { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: t.mint }));
    await waitFor(() => expect(waitReceipt).toHaveBeenCalledWith({ hash: "0xhash" }));
    expect(screen.queryByText(t.submitted)).toBeNull();
    expect(screen.getByRole("button", { name: t.mint })).toBeDisabled();
    expect(screen.getByRole("button", { name: t.redeem })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: t.mint }));
    expect(write).toHaveBeenCalledTimes(1);
    await act(async () => mined({ status: "success" }));
    expect(await screen.findByText(t.submitted)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: t.mint })).toBeEnabled();
  });

  it("reports a failure when the mined transaction reverted", async () => {
    waitReceipt.mockResolvedValue({ status: "reverted" });
    holder.allowance = 10n ** 24n;
    render(<TokenMemberPanel communityId={1} />);
    fireEvent.change(screen.getAllByLabelText(t.amountLabel)[0], { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: t.mint }));
    expect(await screen.findByText(t.failed)).toBeInTheDocument();
  });
});
