import { describe, expect, it, vi } from "vitest";
import { getAddress, stringToHex } from "viem";

import { createPreflightChain, createSafeWrapReader, readAdminOpStatus, readWindowSeconds } from "../../../lib/treasury/chain-readers";

const ADAPTER = getAddress("0x00000000000000000000000000000000000000a2");
const GUARD = getAddress("0x00000000000000000000000000000000000000a3");
const PC = getAddress("0x00000000000000000000000000000000000000e1");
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
  it("maps TreasuryAdapter.buildSafeExecTx to a governor action", async () => {
    const c = client({ [`${ADAPTER}:buildSafeExecTx`]: [SAFE, 0n, "0x1234"] });
    const out = await createSafeWrapReader(c as never, ADAPTER).buildSafeExecTx(USDC, 0n, "0xa9");
    expect(out).toEqual({ target: SAFE, value: 0n, data: "0x1234" });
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
