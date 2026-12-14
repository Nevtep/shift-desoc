import { describe, expect, it } from "vitest";
import { enc } from "./helpers";
import { getAddress, type Address } from "viem";

import guardAbi from "../../../abis/TreasuryPolicyGuard.json" assert { type: "json" };
import isafe from "../../../abis/ISafe.json" assert { type: "json" };
import { preValidatedSignature } from "../../../lib/deploy/safe-treasury";
import { decodeTreasuryAction, projectWindowUsage } from "../../../lib/treasury/decode";
import { buildPayActions, buildRedeemAction, buildRouterWithdrawAction, buildVaultAction, type SafeWrapReader } from "../../../lib/treasury/spend-builder";

const SAFE = getAddress("0x00000000000000000000000000000000000000a1");
const TIMELOCK = getAddress("0x00000000000000000000000000000000000000a4");
const ADAPTER = getAddress("0x00000000000000000000000000000000000000a2");
const GUARD = getAddress("0x00000000000000000000000000000000000000a3");
const USDC = getAddress("0x00000000000000000000000000000000000000c1");
const CTOKEN = getAddress("0x00000000000000000000000000000000000000c2");
const ROUTER = getAddress("0x00000000000000000000000000000000000000c3");
const VAULT = getAddress("0x00000000000000000000000000000000000000c4");
const ALICE = getAddress("0x00000000000000000000000000000000000000d1");

const reader: SafeWrapReader = {
  async buildSafeExecTx(to, value, data) {
    const out = enc({
      abi: isafe.abi as never,
      functionName: "execTransaction",
      args: [to, value, data, 0, 0n, 0n, 0n, "0x0000000000000000000000000000000000000000", "0x0000000000000000000000000000000000000000", preValidatedSignature(TIMELOCK)],
    });
    return { target: SAFE, value: 0n, data: out };
  },
};
const ctx = { safe: SAFE, adapter: ADAPTER, guard: GUARD, communityToken: CTOKEN };

describe("decodeTreasuryAction round trip", () => {
  it("decodes a pay action back to token, recipient and amount", async () => {
    const [a] = await buildPayActions(reader, { adapter: ADAPTER, token: USDC, rows: [{ to: ALICE, amount: 1234n }] });
    expect(decodeTreasuryAction(a, ctx)).toEqual({ kind: "pay", token: USDC, to: ALICE, amount: 1234n });
  });
  it("decodes setDestinationAllowed", async () => {
    const [a] = await buildPayActions(reader, { adapter: ADAPTER, token: USDC, rows: [{ to: ALICE, amount: 1n }], newDestinations: [ALICE] });
    expect(decodeTreasuryAction(a, ctx)).toEqual({ kind: "allowDestination", destination: ALICE, allowed: true });
  });
  it("decodes a community-token redeem", async () => {
    const a = await buildRedeemAction(reader, { communityToken: CTOKEN, amount: 50n });
    expect(decodeTreasuryAction(a, ctx)).toEqual({ kind: "redeem", communityToken: CTOKEN, amount: 50n });
  });
  it("decodes a router withdrawal to the Safe", async () => {
    const a = await buildRouterWithdrawAction(reader, { router: ROUTER, token: CTOKEN, amount: 8n, safe: SAFE });
    expect(decodeTreasuryAction(a, ctx)).toEqual({ kind: "routerWithdraw", router: ROUTER, token: CTOKEN, amount: 8n, to: SAFE });
  });
  it("decodes vault deposit and withdraw", async () => {
    const d = await buildVaultAction(reader, { mode: "deposit", adapter: VAULT, token: USDC, amount: 3n, params: "0x" });
    const w = await buildVaultAction(reader, { mode: "withdraw", adapter: VAULT, token: USDC, amount: 4n, to: SAFE, params: "0x" });
    expect(decodeTreasuryAction(d, ctx)).toMatchObject({ kind: "vaultDeposit", adapter: VAULT, token: USDC, amount: 3n });
    expect(decodeTreasuryAction(w, ctx)).toMatchObject({ kind: "vaultWithdraw", adapter: VAULT, token: USDC, amount: 4n, to: SAFE });
  });
  it("decodes the guard emergency calls", () => {
    expect(decodeTreasuryAction({ target: GUARD, data: enc({ abi: guardAbi.abi as never, functionName: "unpause" }) }, ctx)).toEqual({ kind: "unpause" });
    const hash = `0x${"11".repeat(32)}` as const;
    expect(decodeTreasuryAction({ target: GUARD, data: enc({ abi: guardAbi.abi as never, functionName: "announceAdminOp", args: [hash] }) }, ctx)).toEqual({ kind: "announceAdminOp", opHash: hash });
  });
  it("returns unknown for calldata it cannot decode instead of guessing", () => {
    expect(decodeTreasuryAction({ target: ALICE, data: "0xdeadbeef" }, ctx)).toEqual({ kind: "unknown", target: ALICE, selector: "0xdeadbeef" });
    expect(decodeTreasuryAction({ target: ALICE, data: "0x" }, ctx)).toEqual({ kind: "unknown", target: ALICE, selector: null });
  });
});

describe("projectWindowUsage", () => {
  it("returns null when the window is off (no resulting usage to show)", () => {
    expect(projectWindowUsage({ kind: "off" }, 10n)).toBeNull();
    expect(projectWindowUsage({ kind: "unknown" }, 10n)).toBeNull();
  });
  it("projects resulting spent against the cap when active", () => {
    const state = { kind: "active", started: true, expired: false, spent: 200n, cap: 500n, remaining: 300n, percentUsed: 40, startedAt: 1, resetAt: 9 } as const;
    expect(projectWindowUsage(state, 100n)).toEqual({ resultingSpent: 300n, cap: 500n, exceeds: false });
    expect(projectWindowUsage(state, 400n)).toEqual({ resultingSpent: 600n, cap: 500n, exceeds: true });
  });
  it("returns null when the window will re-baseline", () => {
    expect(projectWindowUsage({ kind: "active", started: false, expired: false, spent: 0n, cap: 0n, remaining: null, percentUsed: 0, startedAt: 0, resetAt: null }, 1n)).toBeNull();
  });
});

describe("decodeTreasuryAction only trusts plain zero-value Calls", () => {
  const outer = (operation: number, value: bigint, inner: `0x${string}`) =>
    ({
      target: SAFE,
      data: enc({
        abi: isafe.abi as never,
        functionName: "execTransaction",
        args: [USDC, value, inner, operation, 0n, 0n, 0n, "0x0000000000000000000000000000000000000000", "0x0000000000000000000000000000000000000000", preValidatedSignature(TIMELOCK)],
      }),
    }) as { target: Address; data: `0x${string}` };
  const transfer = enc({ abi: [{ type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] }], functionName: "transfer", args: [ALICE, 5n] });

  it("shows a DelegateCall to a token as a generic Safe call, not as a pay", () => {
    expect(decodeTreasuryAction(outer(1, 0n, transfer), ctx).kind).toBe("safeCall");
  });
  it("shows a value-carrying call as a generic Safe call, not as a pay", () => {
    expect(decodeTreasuryAction(outer(0, 1n, transfer), ctx).kind).toBe("safeCall");
  });
  it("still decodes the plain zero-value Call as a pay", () => {
    expect(decodeTreasuryAction(outer(0, 0n, transfer), ctx)).toEqual({ kind: "pay", token: USDC, to: ALICE, amount: 5n });
  });
});
