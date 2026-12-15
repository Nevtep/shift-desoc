import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ctl = vi.hoisted(() => ({ value: {} as Record<string, unknown>, approve: vi.fn(), buy: vi.fn() }));
vi.mock("../../../hooks/useCheckout", () => ({ useCheckout: () => ({ ...ctl.value, approve: ctl.approve, buy: ctl.buy }) }));

import { CheckoutButton } from "../../../components/commerce/checkout-button";
import { getCheckoutI18n } from "../../../lib/i18n-commerce-checkout";
import { getWriteSurfaceI18n } from "../../../lib/i18n-write-surface";

const t = getCheckoutI18n();
const plan = (over: Record<string, unknown> = {}) => ({ needsApproval: true, mintedTokens: 5_000_000n, usdcToMove: 5_000_000n, blocked: null, ...over });
const base = { ready: true, readError: false, decimals: 6, symbol: "CT", usdcBalance: 9_000_000n, batching: false, status: { kind: "idle" }, plan: plan() };

beforeEach(() => {
  ctl.approve.mockClear();
  ctl.buy.mockClear();
});

describe("CheckoutButton (S3)", () => {
  it("shows what moves and what is minted, then asks for the single approval first", () => {
    ctl.value = base;
    render(<CheckoutButton communityId={1} offerId="3" price={5_000_000n} />);
    expect(screen.getByTestId("checkout-pay").textContent).toContain("5");
    expect(screen.getByTestId("checkout-mint").textContent).toContain("5");
    expect(screen.getByText(t.stepsApprove)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: t.approve }));
    expect(ctl.approve).toHaveBeenCalledTimes(1);
    expect(ctl.buy).not.toHaveBeenCalled();
  });

  it("is one Buy button when the allowance is enough", () => {
    ctl.value = { ...base, plan: plan({ needsApproval: false }) };
    render(<CheckoutButton communityId={1} offerId="3" price={5_000_000n} />);
    expect(screen.getByText(t.stepsDirect)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: t.buy }));
    expect(ctl.buy).toHaveBeenCalledTimes(1);
  });

  it("folds approve and purchase into one confirmation when the wallet batches calls", () => {
    ctl.value = { ...base, batching: true };
    render(<CheckoutButton communityId={1} offerId="3" price={5_000_000n} />);
    expect(screen.getByText(t.stepsBatch)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: t.buyBatch }));
    expect(ctl.buy).toHaveBeenCalledTimes(1);
    expect(ctl.approve).not.toHaveBeenCalled();
  });

  it("disables the button and says why, in text", () => {
    ctl.value = { ...base, plan: plan({ blocked: "insufficient-usdc" }) };
    render(<CheckoutButton communityId={1} offerId="3" price={5_000_000n} />);
    expect(screen.getByRole("button", { name: t.approve })).toBeDisabled();
    expect(screen.getByText(t.blocked["insufficient-usdc"])).toBeInTheDocument();
  });

  it("says 'waiting for your signature' while the wallet prompt is open, and keeps the button disabled", () => {
    ctl.value = { ...base, status: { kind: "awaiting_signature" } };
    render(<CheckoutButton communityId={1} offerId="3" price={5_000_000n} />);
    expect(screen.getByRole("status").textContent).toBe(getWriteSurfaceI18n().awaitingSignature);
    expect(screen.getByRole("button", { name: t.approve })).toBeDisabled();
  });

  it("maps a failed simulation to a readable reason", () => {
    ctl.value = { ...base, status: { kind: "error", key: "paused" } };
    render(<CheckoutButton communityId={1} offerId="3" price={5_000_000n} />);
    expect(screen.getByRole("alert").textContent).toContain(t.errors.paused);
  });

  it("shows a loading state, and unavailable (not a purchase) when the reads failed", () => {
    ctl.value = { ...base, ready: false, plan: plan({ blocked: "loading" }) };
    const { unmount } = render(<CheckoutButton communityId={1} offerId="3" price={5_000_000n} />);
    expect(screen.getByText(t.loading)).toBeInTheDocument();
    unmount();
    ctl.value = { ...base, ready: false, readError: true };
    render(<CheckoutButton communityId={1} offerId="3" price={5_000_000n} />);
    expect(screen.getByRole("alert").textContent).toContain(t.unavailable);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
