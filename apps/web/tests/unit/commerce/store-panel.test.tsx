import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const BUYER = "0x00000000000000000000000000000000000000a1";
const ARBITRATOR = "0x00000000000000000000000000000000000000b2";
const NONE = "0x0000000000000000000000000000000000000000";

const state = vi.hoisted(() => ({
  arbitrator: undefined as string | undefined,
  disputes: "0x00000000000000000000000000000000000000c3",
  query: undefined as { refetchInterval?: number } | undefined,
}));

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ address: "0x00000000000000000000000000000000000000a1" }),
  useReadContract: (args: { query?: { refetchInterval?: number } }) => {
    state.query = args.query;
    return { data: state.arbitrator };
  },
}));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({
    modules: {
      storeCatalog: "0x00000000000000000000000000000000000000c1",
      marketplace: "0x00000000000000000000000000000000000000c2",
      get commerceDisputes() {
        return state.disputes;
      },
    },
  }),
}));
vi.mock("../../../hooks/useStore", () => ({
  useStoreOffers: () => ({ data: { offers: [{ id: "1-1", offerId: "1", stockType: 1, active: true, basePrice: "1000000" }] } }),
  useStoreOrders: () => ({
    refetch: vi.fn(),
    data: { orders: [{ id: "1-2", orderId: "2", offerId: "1", amount: "1000000", status: "fulfilled", fulfilledAt: String(Math.floor(Date.now() / 1000)), claimWindow: "259200" }] },
  }),
}));
vi.mock("../../../hooks/usePurchase", () => ({
  usePurchase: () => ({ price: null, decimals: 6, symbol: "USDC", plan: { blocked: null, needsApproval: false }, status: { kind: "idle" } }),
}));
vi.mock("../../../components/admin/module-call-form", () => ({
  ModuleCallForm: ({ functionName }: { functionName: string }) => <div data-testid={`call-${functionName}`} />,
}));

import { StorePanel } from "../../../components/commerce/store-panel";
import { getStoreI18n } from "../../../lib/i18n-commerce-store";

const t = getStoreI18n();

beforeEach(() => {
  state.arbitrator = ARBITRATOR;
  state.disputes = "0x00000000000000000000000000000000000000c3";
});

describe("StorePanel appeals", () => {
  it("warns before buying and offers no claim when the community has no arbitrator", () => {
    state.arbitrator = NONE;
    render(<StorePanel communityId={1} />);
    expect(screen.getByTestId("offer-1").textContent).toContain(t.noAppeals);
    expect(screen.queryByTestId("call-claimOrder")).toBeNull();
  });

  it("sells nothing and offers no claim until the arbitrator is known", () => {
    state.arbitrator = undefined;
    render(<StorePanel communityId={1} />);
    expect(screen.getByTestId("offer-1").textContent).toContain(t.appealsUnknown);
    expect((screen.getByRole("button", { name: t.buy }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId("call-claimOrder")).toBeNull();
  });

  it("sells with the no-appeals warning when the community has no disputes module", () => {
    state.disputes = NONE;
    state.arbitrator = undefined;
    render(<StorePanel communityId={1} />);
    expect(screen.getByTestId("offer-1").textContent).toContain(t.noAppeals);
    expect((screen.getByRole("button", { name: t.buy }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps re-reading the arbitrator so a governance change reaches an open page", () => {
    render(<StorePanel communityId={1} />);
    expect(state.query?.refetchInterval).toBeGreaterThan(0);
  });

  it("offers the claim and no warning with an arbitrator", () => {
    render(<StorePanel communityId={1} />);
    expect(screen.getByTestId("offer-1").textContent).not.toContain(t.noAppeals);
    expect(screen.getByTestId("call-claimOrder")).toBeTruthy();
    expect(screen.queryByTestId("call-claimPolicyRefund")).toBeNull();
  });
});
