import { decodeFunctionData, erc20Abi } from "viem";
import { describe, expect, it, vi } from "vitest";

import marketplace from "../../../abis/Marketplace.json" assert { type: "json" };
import { WriteFailedError } from "../../../lib/admin/write-surface";
import { buildCheckoutCalls, mapCheckoutError, planCheckout, sendBatchedCalls, supportsBatching, waitForCallsStatus } from "../../../lib/commerce/checkout";

const ready = { price: 5_000_000n, usdcBalance: 9_000_000n, allowance: 0n, offerActive: true, communityActive: true, tokenPaused: false, marketplacePaused: false, supplyRoom: 100_000_000n, walletConnected: true };

describe("planCheckout (S3)", () => {
  it("one approval then the single mint+pay call; mints and moves the same amount", () => {
    expect(planCheckout(ready)).toEqual({ needsApproval: true, mintedTokens: 5_000_000n, usdcToMove: 5_000_000n, blocked: null });
  });

  it("skips the approval when the allowance already covers the price", () => {
    expect(planCheckout({ ...ready, allowance: 5_000_000n }).needsApproval).toBe(false);
    expect(planCheckout({ ...ready, allowance: 4_999_999n }).needsApproval).toBe(true);
  });

  it("blocks with a typed reason (checked in this order)", () => {
    expect(planCheckout({ ...ready, walletConnected: false }).blocked).toBe("wallet-disconnected");
    expect(planCheckout({ ...ready, usdcBalance: null }).blocked).toBe("loading");
    expect(planCheckout({ ...ready, offerActive: false }).blocked).toBe("offer-inactive");
    expect(planCheckout({ ...ready, communityActive: false }).blocked).toBe("community-inactive");
    expect(planCheckout({ ...ready, tokenPaused: true }).blocked).toBe("paused");
    expect(planCheckout({ ...ready, marketplacePaused: true }).blocked).toBe("paused");
    expect(planCheckout({ ...ready, usdcBalance: 4_999_999n }).blocked).toBe("insufficient-usdc");
    expect(planCheckout({ ...ready, supplyRoom: 1n }).blocked).toBe("max-supply");
  });

  it("allows an exact-balance purchase", () => {
    expect(planCheckout({ ...ready, usdcBalance: 5_000_000n }).blocked).toBeNull();
  });
});

describe("buildCheckoutCalls", () => {
  const args = { usdc: "0x00000000000000000000000000000000000000c1" as const, marketplace: "0x00000000000000000000000000000000000000d2" as const, offerId: 7n, params: "0x" as const, price: 5_000_000n };

  it("encodes approve(USDC -> marketplace, price) then purchaseWithBacking(offerId, params, price)", () => {
    const calls = buildCheckoutCalls({ ...args, needsApproval: true });
    expect(calls).toHaveLength(2);
    expect(calls[0].to).toBe(args.usdc);
    const approve = decodeFunctionData({ abi: erc20Abi, data: calls[0].data });
    expect(approve.functionName).toBe("approve");
    expect(String(approve.args?.[0]).toLowerCase()).toBe(args.marketplace);
    expect(approve.args?.[1]).toBe(5_000_000n);
    expect(calls[1].to).toBe(args.marketplace);
    expect(decodeFunctionData({ abi: marketplace.abi as never, data: calls[1].data })).toEqual({ functionName: "purchaseWithBacking", args: [7n, "0x", 5_000_000n] });
  });

  it("is a single call when no approval is needed", () => {
    expect(buildCheckoutCalls({ ...args, needsApproval: false })).toHaveLength(1);
  });
});

describe("supportsBatching (EIP-5792, feature-detected)", () => {
  it("reads atomic support for the chain in both capability shapes", () => {
    expect(supportsBatching({ "0x14a34": { atomic: { status: "supported" } } }, 84532)).toBe(true);
    expect(supportsBatching({ "0x14a34": { atomic: { status: "ready" } } }, 84532)).toBe(true);
    expect(supportsBatching({ "0x14a34": { atomicBatch: { supported: true } } }, 84532)).toBe(true);
    expect(supportsBatching({ "0x14a34": { atomic: { status: "unsupported" } } }, 84532)).toBe(false);
    expect(supportsBatching({ "0x1": { atomic: { status: "supported" } } }, 84532)).toBe(false);
    expect(supportsBatching(null, 84532)).toBe(false);
    expect(supportsBatching(undefined, 84532)).toBe(false);
  });
});

describe("sendBatchedCalls", () => {
  it("sends one wallet_sendCalls with atomicRequired and returns its id", async () => {
    const request = vi.fn().mockResolvedValue({ id: "0xabc" });
    const id = await sendBatchedCalls(request, { from: "0x00000000000000000000000000000000000000a1", chainId: 84532, calls: [{ to: "0x00000000000000000000000000000000000000c1", data: "0x01" }] });
    expect(id).toBe("0xabc");
    expect(request).toHaveBeenCalledWith({
      method: "wallet_sendCalls",
      params: [{ version: "2.0.0", from: "0x00000000000000000000000000000000000000a1", chainId: "0x14a34", atomicRequired: true, calls: [{ to: "0x00000000000000000000000000000000000000c1", data: "0x01", value: "0x0" }] }],
    });
  });

  it("accepts the legacy string result", async () => {
    const request = vi.fn().mockResolvedValue("0xdef");
    expect(await sendBatchedCalls(request, { from: "0x00000000000000000000000000000000000000a1", chainId: 1, calls: [] })).toBe("0xdef");
  });
});

describe("mapCheckoutError", () => {
  it("keeps the failure phase: a non-signing failure whose text says 'User rejected' is not 'rejected'", () => {
    const cause = Object.assign(new Error("x"), { shortMessage: "User rejected the request." });
    expect(mapCheckoutError(new WriteFailedError("User rejected the request.", { cause }))).toBe("unknown");
  });

  const err = (over: Record<string, unknown>) => Object.assign(new Error(String(over.message ?? "x")), over);
  it("maps contract reverts and wallet outcomes to reasons", () => {
    expect(mapCheckoutError(err({ message: 'reverted with custom error OfferNotActive(3)' }))).toBe("offer-inactive");
    expect(mapCheckoutError(err({ cause: { data: { errorName: "CommunityNotActive" } } }))).toBe("community-inactive");
    expect(mapCheckoutError(err({ message: "EnforcedPause()" }))).toBe("paused");
    expect(mapCheckoutError(err({ message: "ERC20InsufficientBalance" }))).toBe("insufficient-usdc");
    expect(mapCheckoutError(err({ message: "PriceAboveMax" }))).toBe("price-changed");
    expect(mapCheckoutError(err({ message: "MaxSupplyExceeded" }))).toBe("max-supply");
    expect(mapCheckoutError(err({ name: "UserRejectedRequestError", message: "User rejected the request" }))).toBe("rejected");
    expect(mapCheckoutError(err({ message: "boom" }))).toBe("unknown");
    expect(mapCheckoutError("weird")).toBe("unknown");
  });
});

describe("waitForCallsStatus (EIP-5792 receipt wait)", () => {
  const sleep = async () => undefined;
  it("polls wallet_getCallsStatus until the batch is confirmed", async () => {
    const request = vi.fn().mockResolvedValueOnce({ status: 100 }).mockResolvedValueOnce({ status: 200, receipts: [{ status: "0x1" }] });
    await expect(waitForCallsStatus(request, "0xid", { sleep })).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][0]).toEqual({ method: "wallet_getCallsStatus", params: ["0xid"] });
  });

  it("accepts the legacy string status", async () => {
    const request = vi.fn().mockResolvedValueOnce({ status: "PENDING" }).mockResolvedValueOnce({ status: "CONFIRMED", receipts: [{ status: "0x1" }] });
    await expect(waitForCallsStatus(request, "0xid", { sleep })).resolves.toBeUndefined();
  });

  it("rejects when the batch failed or a receipt reverted", async () => {
    await expect(waitForCallsStatus(vi.fn().mockResolvedValue({ status: 500 }), "0xid", { sleep })).rejects.toThrow();
    await expect(waitForCallsStatus(vi.fn().mockResolvedValue({ status: 200, receipts: [{ status: "0x0" }] }), "0xid", { sleep })).rejects.toThrow();
  });

  it("gives up after the attempt budget", async () => {
    await expect(waitForCallsStatus(vi.fn().mockResolvedValue({ status: 100 }), "0xid", { sleep, maxAttempts: 3 })).rejects.toThrow();
  });
});
