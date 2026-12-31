import { describe, expect, it } from "vitest";
import { zeroAddress, type Address } from "viem";

import { SAFE_GUARD_SLOT, SAFE_MODULE_GUARD_SLOT } from "../../../lib/deploy/safe-treasury";
import { deriveCustodyAlerts, readCustody, type CustodyFacts } from "../../../lib/treasury/custody";

const SAFE = "0x00000000000000000000000000000000000000a1" as Address;
const ADAPTER = "0x00000000000000000000000000000000000000a2" as Address;
const GUARD = "0x00000000000000000000000000000000000000a3" as Address;
const TIMELOCK = "0x00000000000000000000000000000000000000a4" as Address;
const OTHER = "0x00000000000000000000000000000000000000b1" as Address;

const pad = (a: Address) => `0x${"00".repeat(12)}${a.slice(2)}` as `0x${string}`;

function fakeClient(over: Partial<Record<string, unknown>> = {}, slots: Record<string, `0x${string}`> = {}) {
  const values: Record<string, unknown> = {
    [`${SAFE}:getOwners`]: [TIMELOCK],
    [`${SAFE}:getThreshold`]: 1n,
    [`${SAFE}:getModulesPaginated`]: [[], "0x0000000000000000000000000000000000000001"],
    [`${ADAPTER}:guard`]: GUARD,
    [`${GUARD}:timelock`]: TIMELOCK,
    [`${GUARD}:pausedUntil`]: 0n,
    [`${GUARD}:repauseAvailableAt`]: 0n,
    ...over,
  };
  return {
    async readContract({ address, functionName }: { address: Address; functionName: string }) {
      const key = `${address}:${functionName}`;
      if (!(key in values)) throw new Error(`unexpected read ${key}`);
      const v = values[key];
      if (v instanceof Error) throw v;
      return v;
    },
    async getStorageAt({ slot }: { address: Address; slot: `0x${string}` }) {
      return slots[slot] ?? "0x" + "00".repeat(32);
    },
  };
}

describe("readCustody", () => {
  it("reads owners, threshold, both guard slots, modules and pause state on chain", async () => {
    const client = fakeClient({}, { [SAFE_GUARD_SLOT]: pad(GUARD), [SAFE_MODULE_GUARD_SLOT]: pad(GUARD) });
    const facts = await readCustody(client, { safe: SAFE, adapter: ADAPTER });
    expect(facts).toMatchObject({
      safe: SAFE,
      owners: [TIMELOCK],
      threshold: 1,
      txGuard: GUARD,
      moduleGuard: GUARD,
      policyGuard: GUARD,
      timelock: TIMELOCK,
      modules: [],
      paused: false,
    });
  });

  it("reports unreadable facts as null instead of a default", async () => {
    const client = fakeClient({ [`${SAFE}:getOwners`]: new Error("rpc down"), [`${ADAPTER}:guard`]: new Error("revert") });
    const facts = await readCustody(client, { safe: SAFE, adapter: ADAPTER });
    expect(facts.owners).toBeNull();
    expect(facts.policyGuard).toBeNull();
    expect(facts.threshold).toBe(1);
  });

  it("derives paused from pausedUntil against now", async () => {
    const client = fakeClient({ [`${GUARD}:pausedUntil`]: 5000n, [`${GUARD}:repauseAvailableAt`]: 9000n });
    const facts = await readCustody(client, { safe: SAFE, adapter: ADAPTER, now: 4000 });
    expect(facts).toMatchObject({ paused: true, pausedUntil: 5000, repauseAvailableAt: 9000 });
  });
});

function facts(over: Partial<CustodyFacts> = {}): CustodyFacts {
  return {
    safe: SAFE,
    owners: [TIMELOCK],
    threshold: 1,
    txGuard: GUARD,
    moduleGuard: GUARD,
    policyGuard: GUARD,
    timelock: TIMELOCK,
    modules: [],
    paused: false,
    pausedUntil: 0,
    repauseAvailableAt: 0,
    ...over,
  };
}

describe("deriveCustodyAlerts", () => {
  it("has no alerts for a healthy governed Safe", () => {
    expect(deriveCustodyAlerts(facts())).toEqual([]);
  });
  it("flags a tx guard slot different from the policy guard", () => {
    expect(deriveCustodyAlerts(facts({ txGuard: OTHER }))).toContain("guardMismatch");
    expect(deriveCustodyAlerts(facts({ txGuard: zeroAddress }))).toContain("guardMismatch");
  });
  it("flags a module guard slot different from the policy guard", () => {
    expect(deriveCustodyAlerts(facts({ moduleGuard: OTHER }))).toContain("moduleGuardMismatch");
  });
  it("flags enabled modules", () => {
    expect(deriveCustodyAlerts(facts({ modules: [OTHER] }))).toContain("modulesEnabled");
  });
  it("flags a paused guard", () => {
    expect(deriveCustodyAlerts(facts({ paused: true, pausedUntil: 10 }))).toContain("paused");
  });
  it("flags a Safe not owned solely by the timelock as not governed", () => {
    expect(deriveCustodyAlerts(facts({ owners: [OTHER] }))).toContain("notGoverned");
    expect(deriveCustodyAlerts(facts({ owners: [TIMELOCK, OTHER], threshold: 2 }))).toContain("notGoverned");
  });
  it("flags unreadable custody facts rather than assuming health", () => {
    expect(deriveCustodyAlerts(facts({ owners: null }))).toContain("unreadable");
    expect(deriveCustodyAlerts(facts({ policyGuard: null }))).toContain("unreadable");
  });
});
