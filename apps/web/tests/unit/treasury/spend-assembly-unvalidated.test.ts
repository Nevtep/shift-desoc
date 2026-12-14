import { decodeFunctionData, getAddress } from "viem";
import { describe, expect, it } from "vitest";

import isafe from "../../../abis/ISafe.json" assert { type: "json" };
import { createSafeWrapReader } from "../../../lib/treasury/chain-readers";
import { assembleSpend, emptySpendForm, type SpendContext } from "../../../lib/treasury/spend-form";

const SAFE = getAddress("0x00000000000000000000000000000000000000a1");
const ADAPTER = getAddress("0x00000000000000000000000000000000000000a2");
const TIMELOCK = getAddress("0x00000000000000000000000000000000000000a4");
const USDC = getAddress("0x00000000000000000000000000000000000000c1");
const CTOKEN = getAddress("0x00000000000000000000000000000000000000c2");
const NEW_DEST = getAddress("0x00000000000000000000000000000000000000d9");

// TreasuryAdapter.buildSafeExecTx runs isSafeTxAllowed and reverts for anything not yet allowed. The wrap must not depend on it.
const ctx: SpendContext = { safe: SAFE, adapter: ADAPTER, communityToken: CTOKEN, router: null };
const reader = createSafeWrapReader({ safe: SAFE, timelock: TIMELOCK });

describe("spend assembly does not depend on the adapter's validating buildSafeExecTx", () => {
  it("payNew assembles allow-destination + pay for a recipient that is not allowed yet", async () => {
    const form = { ...emptySpendForm("payNew", ctx), token: USDC, rows: [{ to: NEW_DEST, amount: "5" }] };
    const out = await assembleSpend(reader, form, ctx);
    expect(out.actions.map((a) => a.kind)).toEqual(["allowDestination", "spend"]);
    const outer = decodeFunctionData({ abi: isafe.abi as never, data: out.actions[1].data }) as unknown as { functionName: string };
    expect(outer.functionName).toBe("execTransaction");
  });

  it("redeem assembles before setCallAllowed", async () => {
    const form = { ...emptySpendForm("redeem", ctx), amount: "7" };
    const out = await assembleSpend(reader, form, ctx);
    expect(out.actions).toHaveLength(1);
    expect(out.actions[0].target).toBe(SAFE);
  });
});
