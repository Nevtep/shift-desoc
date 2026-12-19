import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const USDC = "0x00000000000000000000000000000000000000c1";
const EURC = "0x00000000000000000000000000000000000000e1";
const GBPT = "0x00000000000000000000000000000000000000e2";
const ZERO = "0x0000000000000000000000000000000000000000";

const state = vi.hoisted(() => ({
  currencies: null as unknown,
  orders: [] as unknown[],
  overdue: [] as unknown[],
  forms: [] as Array<{ functionName: string; targetId?: string; fields: Array<{ name: string; options?: unknown[] }>; buildArgs: (v: Record<string, unknown>) => unknown[] }>,
  buttons: [] as Array<{ functionName: string; args: readonly unknown[]; label: string }>,
}));

vi.mock("wagmi", () => ({ useChainId: () => 84532 }));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({ modules: { storeCatalog: "0xca", marketplace: "0xma", accessManager: "0xam" } }),
}));
vi.mock("../../../hooks/useStore", () => ({
  useStoreOffers: () => ({ data: { offers: [] }, refetch: vi.fn() }),
  useStoreOrders: () => ({ data: { orders: state.orders, overdue: state.overdue }, refetch: vi.fn() }),
  useMarketplaceCurrencies: () => ({ data: state.currencies, refetch: vi.fn() }),
}));
vi.mock("../../../hooks/useProjects", () => ({ useProjects: () => ({ data: { projects: [{ projectId: "4", cid: "ipfs://hens" }] } }) }));
vi.mock("../../../components/commerce/claims-panel", () => ({ ClaimsPanel: () => null }));
vi.mock("../../../components/admin/module-call-form", () => ({
  ModuleCallForm: (props: (typeof state.forms)[number]) => {
    state.forms.push(props);
    return <div data-testid={`form-${props.functionName}`} />;
  },
}));
vi.mock("../../../components/admin/direct-action-button", () => ({
  DirectActionButton: (props: (typeof state.buttons)[number]) => {
    state.buttons.push(props);
    return <button>{props.label}</button>;
  },
}));

import { StoreAdminPanel } from "../../../components/commerce/store-admin-panel";
import { getStoreI18n } from "../../../lib/i18n-commerce-store";

const t = getStoreI18n();
const now = Math.floor(Date.now() / 1000);
const form = (name: string) => state.forms.find((f) => f.functionName === name)!;

beforeEach(() => {
  state.forms = [];
  state.buttons = [];
  state.orders = [];
  state.overdue = [];
  state.currencies = {
    communityId: 1,
    investmentCurrency: USDC,
    accepted: [USDC, EURC],
    currencies: [
      { id: "a", communityId: 1, currency: EURC, status: "accepted", objectionKey: null, objectionEndsAt: null, updatedAt: "", blocked: false },
      { id: "b", communityId: 1, currency: GBPT, status: "pending", objectionKey: "0xk", objectionEndsAt: String(now - 10), updatedAt: "", blocked: false },
    ],
  };
});

describe("StoreAdminPanel refunds (SHI-336)", () => {
  it("offers the buyer refund only on orders past their delivery deadline", () => {
    const order = (orderId: string, status: string, deliverBy: string) => ({ id: orderId, orderId, offerId: "1", amount: "5", status, deliverBy });
    state.orders = [
      order("7", "escrowed", String(now - 100)),
      order("8", "escrowed", String(now + 1000)),
      order("9", "escrowed", "0"),
      order("10", "fulfilled", String(now - 100)),
    ];
    render(<StoreAdminPanel communityId={1} />);
    const refunds = state.buttons.filter((b) => b.functionName === "cancelUndeliveredOrder");
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ args: [7n], label: t.refundUndelivered });
  });

  it("lists overdue orders that are outside the page, each order once", () => {
    const order = (orderId: string) => ({ id: orderId, orderId, offerId: "1", amount: "5", status: "escrowed", deliverBy: String(now - 100) });
    state.orders = [order("90")];
    state.overdue = [order("90"), order("2")];
    render(<StoreAdminPanel communityId={1} />);
    expect(state.buttons.filter((b) => b.functionName === "cancelUndeliveredOrder").map((b) => b.args)).toEqual([[90n], [2n]]);
  });
});

describe("StoreAdminPanel (SHI-331)", () => {
  it("prices an offer in an accepted currency and tags it with a project; no cohort tag", () => {
    render(<StoreAdminPanel communityId={1} />);
    const create = form("createOffer");
    const names = create.fields.map((f) => f.name);
    expect(names).not.toContain("cohortTag");
    expect(create.fields.find((f) => f.name === "projectId")!.options).toEqual([
      { value: "0", label: t.wholeCommunity },
      { value: "4", label: "#4 ipfs://hens" },
    ]);
    expect(create.fields.find((f) => f.name === "currency")!.options).toEqual([
      { value: ZERO, label: `${t.investmentCurrency} (${USDC})` },
      { value: EURC, label: EURC },
    ]);
    const [params] = create.buildArgs({
      stockType: 0, provider: ZERO, productId: 0n, basePrice: 5n, stock: 1n, projectId: 4n, currency: EURC, deliveryRole: `0x${"0".repeat(64)}`, metadataURI: "ipfs://o", positionTokenId: 9n,
    }) as [Record<string, unknown>];
    expect(params).toMatchObject({ projectId: 4n, currency: EURC });
    expect(params).not.toHaveProperty("cohortTag");
  });

  it("lists currencies with their status and objection deadline; anyone accepts one whose window ended", () => {
    render(<StoreAdminPanel communityId={1} />);
    expect(screen.getByTestId(`currency-${EURC}`).textContent).toContain(t.currencyStates.accepted);
    expect(screen.getByTestId(`currency-${GBPT}`).textContent).toContain(t.currencyStates.ready);
    expect(state.buttons.find((b) => b.functionName === "acceptCurrency")).toMatchObject({ args: [GBPT] });
  });

  it("closes a currency investors blocked as rejected instead of accepting it", () => {
    (state.currencies as { currencies: Array<{ blocked: boolean }> }).currencies[1].blocked = true;
    render(<StoreAdminPanel communityId={1} />);
    expect(screen.getByTestId(`currency-${GBPT}`).textContent).toContain(t.currencyStates.blocked);
    const button = state.buttons.find((b) => b.functionName === "acceptCurrency");
    expect(button).toMatchObject({ args: [GBPT], label: t.closeRejectedCurrency });
  });

  it("proposes and removes currencies through the marketplace admin/governance forms", () => {
    render(<StoreAdminPanel communityId={1} />);
    expect(form("proposeCurrency")).toMatchObject({ targetId: "marketplace" });
    expect(form("proposeCurrency").buildArgs({ currency: GBPT })).toEqual([GBPT]);
    expect(form("removeCurrency").buildArgs({ currency: EURC })).toEqual([EURC]);
  });
});
