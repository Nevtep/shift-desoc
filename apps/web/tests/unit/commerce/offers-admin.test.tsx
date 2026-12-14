import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const A = "0x00000000000000000000000000000000000000a1";
const forms = vi.hoisted(() => ({ props: {} as Record<string, Record<string, unknown>>, decimals: 6 as number | null }));

vi.mock("wagmi", () => ({ useAccount: () => ({ address: "0x00000000000000000000000000000000000000a1" }) }));
vi.mock("../../../hooks/useCommunityTokenData", () => ({
  useCommunityTokenOnchain: () => ({ status: "ready", state: { decimals: forms.decimals, symbol: "CT" } }),
}));
vi.mock("../../../hooks/useMarketplaceData", () => ({
  useMarketplaceOffers: () => ({ offers: [{ id: "1", offerId: "1", seller: "0xS", kind: 0, productContract: "0x0", productId: "0", active: true, basePrice: "1" }], refetch: vi.fn() }),
}));
vi.mock("../../../components/admin/module-call-form", () => ({
  ModuleCallForm: (props: { functionName: string }) => {
    forms.props[props.functionName] = props as never;
    return <div data-testid={`form-${props.functionName}`} />;
  },
}));

import { OffersAdmin } from "../../../components/commerce/offers-admin";
import { getMarketplaceAdminI18n } from "../../../lib/i18n-commerce-marketplace-admin";

const t = getMarketplaceAdminI18n();
const modules = { marketplace: "0x00000000000000000000000000000000000000b1", communityToken: "0x00000000000000000000000000000000000000c1", accessManager: "0x00000000000000000000000000000000000000d1" } as never;

describe("OffersAdmin (S1)", () => {
  it("creates and updates offers through the marketplace proposal target (write surface decides direct/proposal/disabled)", () => {
    render(<OffersAdmin communityId={1} modules={modules} />);
    expect(forms.props.createOffer.targetId).toBe("marketplace");
    expect(forms.props.updateOffer.targetId).toBe("marketplace");
  });

  it("has no stablecoin address and no accept-stablecoin toggle", () => {
    render(<OffersAdmin communityId={1} modules={modules} />);
    const fields = forms.props.createOffer.fields as Array<{ name: string; kind: string; label: string }>;
    expect(fields.map((f) => f.name)).toEqual(["price", "operator", "metadataURI", "cohortTag"]);
    expect(fields.some((f) => f.kind === "bool" || /stable/i.test(f.name + f.label))).toBe(false);
    expect(screen.getByText(t.paymentNote)).toBeInTheDocument();
  });

  it("builds the 7-argument createOffer call with the price in the token's decimals", () => {
    render(<OffersAdmin communityId={1} modules={modules} />);
    const build = forms.props.createOffer.buildArgs as (v: Record<string, unknown>) => unknown[];
    expect(build({ price: "2.5", operator: A, metadataURI: "ipfs://m" })).toEqual([0, "0x0000000000000000000000000000000000000000", 0n, 2_500_000n, 0n, A, "ipfs://m"]);
    expect(() => build({ price: "", operator: A, metadataURI: "" })).toThrow(t.invalidPrice);
    expect(() => build({ price: "1", operator: "nope", metadataURI: "" })).toThrow(t.invalidOperator);
  });

  it("passes the optional cohortTag to createOffer and rejects a non-integer one", () => {
    render(<OffersAdmin communityId={1} modules={modules} />);
    const build = forms.props.createOffer.buildArgs as (v: Record<string, unknown>) => unknown[];
    expect(build({ price: "1", operator: A, metadataURI: "", cohortTag: "7" })[4]).toBe(7n);
    expect(() => build({ price: "1", operator: A, metadataURI: "", cohortTag: "x" })).toThrow(t.invalidCohortTag);
  });

  it("exposes setRefundPolicy on the marketplace target", () => {
    render(<OffersAdmin communityId={1} modules={modules} />);
    expect(forms.props.setRefundPolicy.targetId).toBe("marketplace");
    const build = forms.props.setRefundPolicy.buildArgs as (v: Record<string, unknown>) => unknown[];
    expect(build({ offerId: 2n, refundBps: 5000n, feePayer: 1n, buyerFeeShareBps: 0n })).toEqual([2n, 5000, 1, 0]);
    expect(() => build({ offerId: 2n, refundBps: 20_000n, feePayer: 1n, buyerFeeShareBps: 0n })).toThrow(t.invalidRefundPolicy);
  });

  it("builds updateOffer (take down = active false)", () => {
    render(<OffersAdmin communityId={1} modules={modules} />);
    const build = forms.props.updateOffer.buildArgs as (v: Record<string, unknown>) => unknown[];
    expect(build({ offerId: 3n, active: false, price: "0" })).toEqual([3n, false, 0n]);
    expect(build({ offerId: 3n, active: true, price: "4" })).toEqual([3n, true, 4_000_000n]);
  });

  it("refuses to offer the create form when the token decimals cannot be read", () => {
    forms.decimals = null;
    render(<OffersAdmin communityId={1} modules={modules} />);
    expect(screen.getByRole("alert").textContent).toContain(t.decimalsUnavailable);
    forms.decimals = 6;
  });

  it("lists existing offers with their state", () => {
    render(<OffersAdmin communityId={1} modules={modules} />);
    expect(screen.getByTestId("admin-offer-1")).toBeInTheDocument();
  });
});
