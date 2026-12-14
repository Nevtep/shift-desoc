import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  now: 1_800_000_000,
  write: vi.fn().mockResolvedValue("0xhash"),
  reservations: [] as Array<Record<string, unknown>>,
  offerCount: 2n,
  multicalls: 0,
  reads: [] as string[],
  client: {
    multicall: async ({ contracts }: { contracts: Array<{ functionName: string; args: bigint[] }> }) => {
      state.multicalls += 1;
      // Offer 1 is the only housing offer, for unit 1 (an old unit, far below the newest ids).
      return contracts.map((c) => ({ status: "success", result: c.args[0] === 1n ? { kind: 1, productContract: "0x00000000000000000000000000000000000000e1", productId: 1n, active: true } : { kind: 0, productContract: "0x0", productId: 0n, active: true } }));
    },
    readContract: async ({ functionName }: { functionName: string }) => {
      state.reads.push(functionName);
      if (functionName === "getReservation") return { totalPrice: 10_000_000n };
      if (functionName === "getCancellationRefundBps") return 5_000n;
      if (functionName === "nextOfferId") return state.offerCount;
      if (functionName === "getOffer") return { kind: 1, productContract: "0x00000000000000000000000000000000000000e1", productId: 1n, active: true };
      return 0n;
    },
    waitForTransactionReceipt: async () => ({}),
  },
  account: { address: "0x00000000000000000000000000000000000000a1" },
  modules: { modules: { housingManager: "0x00000000000000000000000000000000000000e1", marketplace: "0x00000000000000000000000000000000000000b1", communityToken: "0x00000000000000000000000000000000000000c1" } },
  token: { status: "ready", state: { decimals: 6, symbol: "CT" } },
  data: { current: null as unknown },
}));

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => state.account,
  usePublicClient: () => state.client,
  useWriteContract: () => ({ writeContractAsync: state.write }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({ useCommunityModules: () => state.modules }));
vi.mock("../../../hooks/useCommunityTokenData", () => ({ useCommunityTokenOnchain: () => state.token }));
vi.mock("../../../hooks/useHousingData", () => ({ useHousingData: () => ({ data: state.data.current, refetch: vi.fn() }) }));
vi.mock("../../../components/commerce/checkout-button", () => ({ CheckoutButton: (p: { offerId: string }) => <div data-testid={`checkout-${p.offerId}`} /> }));

import { HousingPanel } from "../../../components/commerce/housing-panel";
import { getHousingI18n } from "../../../lib/i18n-commerce-housing";

const t = getHousingI18n();
const GUEST = "0x00000000000000000000000000000000000000a1";
const data = (reservations: Array<Record<string, unknown>>, units: Array<Record<string, unknown>> = []) => ({
  communityId: 1,
  summary: { units: units.length, activeUnits: units.length, reservations: {} },
  units,
  reservations,
});
const res = (over: Record<string, unknown>) => ({ id: "r1", reservationId: "1", unitId: "1", orderId: "1", guest: GUEST, checkInDate: String(Math.floor(Date.now() / 1000) + 10 * 86400), checkOutDate: String(Math.floor(Date.now() / 1000) + 12 * 86400), status: "pending", ...over });

beforeEach(() => {
  state.write.mockClear();
  state.offerCount = 2n;
  state.multicalls = 0;
  state.reads.length = 0;
});

describe("HousingPanel (S7: guest cancel before check-in)", () => {
  it("lets the guest cancel a pending reservation before check-in and calls cancelReservation", async () => {
    state.data.current = data([res({})]);
    render(<HousingPanel communityId={1} />);
    fireEvent.click(await screen.findByRole("button", { name: t.cancel }));
    await waitFor(() => expect(state.write).toHaveBeenCalledTimes(1));
    expect(state.write.mock.calls[0][0]).toMatchObject({ functionName: "cancelReservation", args: [1n] });
  });

  it("shows the refund preview next to the cancel button", async () => {
    state.data.current = data([res({})]);
    render(<HousingPanel communityId={1} />);
    expect(await screen.findByTestId("refund-preview-1")).toHaveTextContent("5");
  });

  it("disables cancel with a text reason once check-in started", async () => {
    state.data.current = data([res({ status: "checked_in", checkInDate: String(Math.floor(Date.now() / 1000) - 86400) })]);
    render(<HousingPanel communityId={1} />);
    const button = await screen.findByRole("button", { name: t.cancel });
    expect(button).toBeDisabled();
    expect(screen.getByText(t.cancelReasons["check-in-started"])).toBeInTheDocument();
  });

  it("has no stake, unstake or owner-pause controls any more", async () => {
    state.data.current = data([], [{ id: "u1", unitId: "1", owner: "0x00000000000000000000000000000000000000e9", basePrice: "1000000", active: true }]);
    render(<HousingPanel communityId={1} />);
    await screen.findByTestId("unit-1");
    expect(screen.queryByPlaceholderText(/./)).toBeNull();
    expect(screen.queryByText(/stake/i)).toBeNull();
  });

  it("finds the offer of an old unit among 200 offers with one multicall and no getOffer RPC loop", async () => {
    state.offerCount = 201n;
    state.data.current = data([], [{ id: "u1", unitId: "1", owner: "0x00000000000000000000000000000000000000e9", basePrice: "1000000", active: true }]);
    render(<HousingPanel communityId={1} />);
    fireEvent.change(await screen.findByLabelText(t.checkIn), { target: { value: "2099-01-01" } });
    fireEvent.change(screen.getByLabelText(t.checkOut), { target: { value: "2099-01-03" } });
    expect(await screen.findByTestId("checkout-1")).toBeInTheDocument();
    expect(state.reads).not.toContain("getOffer");
    expect(state.multicalls).toBe(1);
  });
});
