import { describe, expect, it } from "vitest";
import { enc } from "./helpers";
import { decodeFunctionData, getAddress, parseAbi, type Address, type Hex } from "viem";

import isafe from "../../../abis/ISafe.json" assert { type: "json" };
import treasuryAdapter from "../../../abis/TreasuryAdapter.json" assert { type: "json" };
import { preValidatedSignature } from "../../../lib/deploy/safe-treasury";
import {
  MAX_PAY_ROWS,
  buildPayActions,
  buildRedeemAction,
  buildRouterWithdrawAction,
  buildVaultAction,
  type SafeWrapReader,
} from "../../../lib/treasury/spend-builder";

const SAFE = getAddress("0x00000000000000000000000000000000000000a1");
const TIMELOCK = getAddress("0x00000000000000000000000000000000000000a4");
const ADAPTER = getAddress("0x00000000000000000000000000000000000000a2");
const USDC = getAddress("0x00000000000000000000000000000000000000c1");
const CTOKEN = getAddress("0x00000000000000000000000000000000000000c2");
const ROUTER = getAddress("0x00000000000000000000000000000000000000c3");
const VAULT = getAddress("0x00000000000000000000000000000000000000c4");
const ALICE = getAddress("0x00000000000000000000000000000000000000d1");
const BOB = getAddress("0x00000000000000000000000000000000000000d2");

/** Mirrors TreasuryAdapter._buildSafeExecTx: Safe.execTransaction(to, value, data, Call, 0, 0, 0, 0, 0, preValidated(timelock)). */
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

const erc20 = parseAbi(["function transfer(address to, uint256 amount) returns (bool)"]);

function innerOf(data: Hex) {
  const outer = decodeFunctionData({ abi: isafe.abi as never, data }) as unknown as { functionName: string; args: readonly unknown[] };
  expect(outer.functionName).toBe("execTransaction");
  return { to: outer.args[0] as Address, value: outer.args[1] as bigint, data: outer.args[2] as Hex, operation: outer.args[3] as number };
}

describe("buildPayActions", () => {
  it("builds one Governor action per recipient: the Safe execTransaction wrapping an ERC-20 transfer", async () => {
    const actions = await buildPayActions(reader, { adapter: ADAPTER, token: USDC, rows: [{ to: ALICE, amount: 100n }] });
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ kind: "spend", target: SAFE, value: 0n, row: 0 });
    const inner = innerOf(actions[0].data);
    expect(inner).toMatchObject({ to: USDC, value: 0n, operation: 0 });
    expect(inner.data).toBe(enc({ abi: erc20, functionName: "transfer", args: [ALICE, 100n] }));
    expect(actions[0].inner).toEqual({ to: USDC, data: inner.data });
  });

  it("builds up to 20 recipients, each its own action, and refuses more", async () => {
    const rows = Array.from({ length: MAX_PAY_ROWS }, (_, i) => ({ to: ALICE, amount: BigInt(i + 1) }));
    expect(await buildPayActions(reader, { adapter: ADAPTER, token: USDC, rows })).toHaveLength(20);
    await expect(buildPayActions(reader, { adapter: ADAPTER, token: USDC, rows: [...rows, { to: BOB, amount: 1n }] })).rejects.toThrow(/20/);
  });

  it("rejects empty batches and non-positive amounts", async () => {
    await expect(buildPayActions(reader, { adapter: ADAPTER, token: USDC, rows: [] })).rejects.toThrow();
    await expect(buildPayActions(reader, { adapter: ADAPTER, token: USDC, rows: [{ to: ALICE, amount: 0n }] })).rejects.toThrow();
  });

  it("batches 'allow destination + pay' as two ordered actions: setDestinationAllowed first, then the spend", async () => {
    const actions = await buildPayActions(reader, { adapter: ADAPTER, token: USDC, rows: [{ to: BOB, amount: 5n }], newDestinations: [BOB] });
    expect(actions.map((a) => a.kind)).toEqual(["allowDestination", "spend"]);
    expect(actions[0].target).toBe(ADAPTER);
    expect(actions[0].data).toBe(enc({ abi: treasuryAdapter.abi as never, functionName: "setDestinationAllowed", args: [BOB, true] }));
  });

  it("emits a single allow action when several rows pay the same new destination", async () => {
    const actions = await buildPayActions(reader, {
      adapter: ADAPTER,
      token: USDC,
      rows: [{ to: BOB, amount: 1n }, { to: BOB, amount: 2n }],
      newDestinations: [BOB],
    });
    expect(actions.filter((a) => a.kind === "allowDestination")).toHaveLength(1);
    expect(actions.filter((a) => a.kind === "spend")).toHaveLength(2);
  });

  it("refuses a new destination that no row pays", async () => {
    await expect(buildPayActions(reader, { adapter: ADAPTER, token: USDC, rows: [{ to: ALICE, amount: 1n }], newDestinations: [BOB] })).rejects.toThrow();
  });
});

describe("buildRedeemAction", () => {
  it("wraps CommunityToken.redeem(amount) in a Safe execution", async () => {
    const action = await buildRedeemAction(reader, { communityToken: CTOKEN, amount: 7n });
    const inner = innerOf(action.data);
    expect(inner.to).toBe(CTOKEN);
    expect(inner.data).toBe(enc({ abi: parseAbi(["function redeem(uint256 tokenAmount) returns (uint256)"]), functionName: "redeem", args: [7n] }));
    expect(action.target).toBe(SAFE);
  });
});

describe("buildRouterWithdrawAction", () => {
  it("fixes the receiver to the Safe", async () => {
    const action = await buildRouterWithdrawAction(reader, { router: ROUTER, token: CTOKEN, amount: 9n, safe: SAFE });
    const inner = innerOf(action.data);
    expect(inner.to).toBe(ROUTER);
    expect(inner.data).toBe(
      enc({ abi: parseAbi(["function withdrawTreasury(address token, uint256 amount, address to)"]), functionName: "withdrawTreasury", args: [CTOKEN, 9n, SAFE] })
    );
  });
});

describe("buildVaultAction", () => {
  it("wraps deposit and withdraw on a vault adapter", async () => {
    const dep = await buildVaultAction(reader, { mode: "deposit", adapter: VAULT, token: USDC, amount: 3n, params: "0x" });
    const wd = await buildVaultAction(reader, { mode: "withdraw", adapter: VAULT, token: USDC, amount: 3n, to: SAFE, params: "0x" });
    expect(innerOf(dep.data).to).toBe(VAULT);
    expect(innerOf(wd.data).to).toBe(VAULT);
    expect(innerOf(dep.data).data).not.toBe(innerOf(wd.data).data);
  });
});
