import { describe, expect, it } from "vitest";
import { enc } from "./helpers";
import { decodeFunctionData, getAddress, type Address } from "viem";

import isafe from "../../../abis/ISafe.json" assert { type: "json" };
import { preValidatedSignature } from "../../../lib/deploy/safe-treasury";
import { assembleSpend, emptySpendForm, type SpendContext } from "../../../lib/treasury/spend-form";
import type { SafeWrapReader } from "../../../lib/treasury/spend-builder";

const SAFE = getAddress("0x00000000000000000000000000000000000000a1");
const TIMELOCK = getAddress("0x00000000000000000000000000000000000000a4");
const ADAPTER = getAddress("0x00000000000000000000000000000000000000a2");
const USDC = getAddress("0x00000000000000000000000000000000000000c1");
const CTOKEN = getAddress("0x00000000000000000000000000000000000000c2");
const ROUTER = getAddress("0x00000000000000000000000000000000000000c3");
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
const ctx: SpendContext = { safe: SAFE, adapter: ADAPTER, communityToken: CTOKEN, router: ROUTER, usdc: USDC };

describe("assembleSpend", () => {
  it("pay: one spend action and one pre-flight row carrying token, amount and recipient", async () => {
    const form = { ...emptySpendForm("pay", ctx), token: USDC, rows: [{ to: ALICE, amount: "100" }] };
    const out = await assembleSpend(reader, form, ctx);
    expect(out.actions).toHaveLength(1);
    expect(out.rows).toEqual([{ inner: out.actions[0].inner, spend: { token: USDC, amount: 100n, recipient: ALICE } }]);
    expect(out.pendingDestinations).toEqual([]);
  });

  it("payNew: allowlist action first, the pre-flight skips it and treats the destination as pending", async () => {
    const form = { ...emptySpendForm("payNew", ctx), token: USDC, rows: [{ to: ALICE, amount: "5" }] };
    const out = await assembleSpend(reader, form, ctx);
    expect(out.actions.map((a) => a.kind)).toEqual(["allowDestination", "spend"]);
    expect(out.rows).toHaveLength(1);
    expect(out.pendingDestinations).toEqual([ALICE]);
  });

  it("offramp: USDC from the context to the operator account, as a pay of one row", async () => {
    const form = { ...emptySpendForm("offramp", ctx), rows: [{ to: ALICE, amount: "9" }] };
    expect(form.token).toBe(USDC);
    const out = await assembleSpend(reader, form, ctx);
    expect(out.rows[0].spend).toMatchObject({ token: USDC, amount: 9n });
  });

  it("redeem: the burned community tokens are the outflow", async () => {
    const form = { ...emptySpendForm("redeem", ctx), amount: "7" };
    const out = await assembleSpend(reader, form, ctx);
    expect(out.rows[0].spend).toEqual({ token: CTOKEN, amount: 7n });
  });

  it("router: the Safe is the receiver and nothing counts as outflow", async () => {
    const form = { ...emptySpendForm("router", ctx), token: CTOKEN, amount: "3" };
    const out = await assembleSpend(reader, form, ctx);
    const outer = decodeFunctionData({ abi: isafe.abi as never, data: out.actions[0].data }) as unknown as { args: unknown[] };
    expect(outer.args[0]).toBe(ROUTER);
    expect(out.rows[0].spend).toBeUndefined();
  });

  it("vault: deposit counts as outflow, withdraw does not", async () => {
    const vault = getAddress("0x00000000000000000000000000000000000000c4");
    const dep = await assembleSpend(reader, { ...emptySpendForm("vault", ctx), vaultAdapter: vault, token: USDC, amount: "2", vaultMode: "deposit" }, ctx);
    const wd = await assembleSpend(reader, { ...emptySpendForm("vault", ctx), vaultAdapter: vault, token: USDC, amount: "2", vaultMode: "withdraw" }, ctx);
    expect(dep.rows[0].spend).toMatchObject({ token: USDC, amount: 2n });
    expect(wd.rows[0].spend).toBeUndefined();
  });

  it("rejects invalid addresses and amounts with a readable message", async () => {
    await expect(assembleSpend(reader, { ...emptySpendForm("pay", ctx), token: "nope", rows: [{ to: ALICE, amount: "1" }] }, ctx)).rejects.toThrow(/address/i);
    await expect(assembleSpend(reader, { ...emptySpendForm("pay", ctx), token: USDC, rows: [{ to: ALICE, amount: "-1" }] }, ctx)).rejects.toThrow(/amount/i);
    await expect(assembleSpend(reader, { ...emptySpendForm("redeem", ctx), amount: "" }, ctx)).rejects.toThrow(/amount/i);
  });

  it("redeem and router need their module addresses", async () => {
    await expect(assembleSpend(reader, { ...emptySpendForm("redeem", { ...ctx, communityToken: null }), amount: "1" }, { ...ctx, communityToken: null })).rejects.toThrow(/community token/i);
    await expect(assembleSpend(reader, { ...emptySpendForm("router", { ...ctx, router: null }), token: CTOKEN, amount: "1" }, { ...ctx, router: null })).rejects.toThrow(/router/i);
  });
});
