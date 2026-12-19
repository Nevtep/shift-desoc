import { describe, expect, it, vi } from "vitest";
import { decodeFunctionData, getAddress, stringToHex } from "viem";

import isafe from "../../../abis/ISafe.json" assert { type: "json" };
import { preValidatedSignature } from "../../../lib/deploy/safe-treasury";

import { createPreflightChain, createSafeWrapReader, readAdminOpStatus, readWindowSeconds } from "../../../lib/treasury/chain-readers";

const ADAPTER = getAddress("0x00000000000000000000000000000000000000a2");
const GUARD = getAddress("0x00000000000000000000000000000000000000a3");
const PC = getAddress("0x00000000000000000000000000000000000000e1");
const TIMELOCK = getAddress("0x00000000000000000000000000000000000000a4");
const SAFE = getAddress("0x00000000000000000000000000000000000000a1");
const USDC = getAddress("0x00000000000000000000000000000000000000c1");

function client(values: Record<string, unknown>) {
  const calls: string[] = [];
  return {
    calls,
    async readContract({ address, functionName }: { address: string; functionName: string; args?: readonly unknown[] }) {
      const key = `${address}:${functionName}`;
      calls.push(key);
      if (!(key in values)) throw new Error(`unexpected ${key}`);
      const v = values[key];
      if (v instanceof Error) throw v;
      return v;
    },
  };
}

describe("createSafeWrapReader", () => {
  it("wraps locally with the Timelock pre-validated signature and never reads TreasuryAdapter (which validates and reverts)", async () => {
    const out = await createSafeWrapReader({ safe: SAFE, timelock: TIMELOCK }).buildSafeExecTx(USDC, 0n, "0xa9059cbb");
    expect(out.target).toBe(SAFE);
    expect(out.value).toBe(0n);
    const outer = decodeFunctionData({ abi: isafe.abi as never, data: out.data }) as unknown as { functionName: string; args: readonly unknown[] };
    expect(outer.functionName).toBe("execTransaction");
    expect(outer.args[0]).toBe(USDC);
    expect(outer.args[1]).toBe(0n);
    expect(outer.args[2]).toBe("0xa9059cbb");
    expect(outer.args[3]).toBe(0);
    expect(outer.args[9]).toBe(preValidatedSignature(TIMELOCK));
  });
});

describe("createPreflightChain", () => {
  it("reads isSafeTxAllowed on the adapter and window/pause state on the guard", async () => {
    const reason = stringToHex("OK", { size: 32 });
    const c = client({
      [`${ADAPTER}:isSafeTxAllowed`]: [true, reason],
      [`${ADAPTER}:capBps`]: 1000,
      [`${ADAPTER}:maxSpendPerTx`]: 5n,
      [`${GUARD}:windowStatus`]: [true, 10n, 20n, 5n],
      [`${GUARD}:isPaused`]: false,
    });
    const chain = createPreflightChain(c as never, ADAPTER, GUARD);
    expect(await chain.isSafeTxAllowed(USDC, 0n, "0xa9", 0)).toEqual({ ok: true, reason });
    expect(await chain.capBps(USDC)).toBe(1000);
    expect(await chain.maxSpendPerTx(USDC)).toBe(5n);
    expect(await chain.windowStatus(USDC)).toEqual({ active: true, windowStart: 10n, windowCap: 20n, windowSpent: 5n });
    expect(await chain.isPaused()).toBe(false);
  });
});

describe("createPreflightChain projection reads", () => {
  it("reads the Safe balance of the token and the guard window policy (absolute cap and bps)", async () => {
    const c = client({
      [`${GUARD}:safe`]: SAFE,
      [`${USDC}:balanceOf`]: 1000n,
      [`${GUARD}:paramController`]: PC,
      [`${GUARD}:communityId`]: 4n,
      [`${GUARD}:KEY_WINDOW_BPS`]: `0x${"22".repeat(32)}`,
      [`${GUARD}:windowAbsKey`]: `0x${"33".repeat(32)}`,
      [`${PC}:getUint256`]: 7n,
    });
    const chain = createPreflightChain(c as never, ADAPTER, GUARD);
    expect(await chain.balanceOf!(USDC)).toBe(1000n);
    expect(await chain.windowPolicy!(USDC)).toEqual({ abs: 7n, bps: 7n });
  });
});

describe("readWindowSeconds", () => {
  it("uses the community parameter when set, the guard default otherwise, null when unreadable", async () => {
    const set = client({ [`${PC}:getUint256`]: 7200n, [`${GUARD}:DEFAULT_WINDOW_SECONDS`]: 86400n });
    expect(await readWindowSeconds(set as never, { guard: GUARD, paramController: PC, communityId: 4 })).toBe(7200);
    const unset = client({ [`${PC}:getUint256`]: 0n, [`${GUARD}:DEFAULT_WINDOW_SECONDS`]: 86400n });
    expect(await readWindowSeconds(unset as never, { guard: GUARD, paramController: PC, communityId: 4 })).toBe(86400);
    const broken = client({ [`${PC}:getUint256`]: new Error("x"), [`${GUARD}:DEFAULT_WINDOW_SECONDS`]: new Error("x") });
    expect(await readWindowSeconds(broken as never, { guard: GUARD, paramController: PC, communityId: 4 })).toBeNull();
  });
});

describe("readAdminOpStatus", () => {
  it("derives the status from adminOpEta and ADMIN_GRACE", async () => {
    const hash = `0x${"11".repeat(32)}` as const;
    const c = client({ [`${GUARD}:adminOpEta`]: 10_090n, [`${GUARD}:ADMIN_GRACE`]: 3600n });
    expect(await readAdminOpStatus(c as never, GUARD, hash, 10_000)).toEqual({ kind: "waiting", remaining: 90 });
  });
  it("returns null when the reads fail", async () => {
    const c = client({ [`${GUARD}:adminOpEta`]: new Error("x"), [`${GUARD}:ADMIN_GRACE`]: 1n });
    expect(await readAdminOpStatus(c as never, GUARD, `0x${"11".repeat(32)}`, 10_000)).toBeNull();
  });
});
void vi;
