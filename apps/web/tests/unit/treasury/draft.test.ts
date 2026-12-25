import { describe, expect, it } from "vitest";
import { enc } from "./helpers";
import { getAddress, type Address } from "viem";

import isafe from "../../../abis/ISafe.json" assert { type: "json" };
import adapterAbi from "../../../abis/TreasuryAdapter.json" assert { type: "json" };
import { moduleCallDraftKey, parseCallDraft } from "../../../lib/admin/module-call";
import { actionToModuleCallDraft, parseSpendDraft, persistGuardCallDraft, persistSpendDraft, spendDraftKey, validateSpendDraftTargets } from "../../../lib/treasury/draft";

const SAFE = getAddress("0x00000000000000000000000000000000000000a1");
const ADAPTER = getAddress("0x00000000000000000000000000000000000000a2");
const GUARD = getAddress("0x00000000000000000000000000000000000000a3");
const USDC = getAddress("0x00000000000000000000000000000000000000c1");

function memory() {
  const map = new Map<string, string>();
  return { map, setItem: (k: string, v: string) => void map.set(k, v) };
}

const execData = enc({
  abi: isafe.abi as never,
  functionName: "execTransaction",
  args: [USDC, 0n, "0xa9059cbb", 0, 0n, 0n, 0n, "0x0000000000000000000000000000000000000000", "0x0000000000000000000000000000000000000000", "0x"],
});

describe("treasury spend drafts", () => {
  it("round-trips an ordered action list with bigint values", () => {
    const storage = memory();
    const actions = [
      { kind: "allowDestination" as const, target: ADAPTER, value: 0n, data: enc({ abi: adapterAbi.abi as never, functionName: "setDestinationAllowed", args: [USDC, true] }), summary: "allow" },
      { kind: "spend" as const, target: SAFE, value: 0n, data: execData, summary: "pay", row: 0, inner: { to: USDC, data: "0xa9059cbb" as const } },
    ];
    expect(persistSpendDraft(7, actions, storage)).toBe(true);
    const back = parseSpendDraft(storage.map.get(spendDraftKey(7)) ?? null);
    expect(back).toHaveLength(2);
    expect(back?.[1]).toMatchObject({ target: SAFE, value: 0n, data: execData });
  });

  it("returns false when storage is unavailable and null for a corrupt draft", () => {
    expect(persistSpendDraft(7, [], null)).toBe(false);
    expect(parseSpendDraft("{not json")).toBeNull();
    expect(parseSpendDraft(null)).toBeNull();
  });

  it("maps a Safe spend to a composer module-call draft on the treasury vault target", () => {
    const draft = actionToModuleCallDraft({ kind: "spend", target: SAFE, value: 0n, data: execData, summary: "pay" });
    expect(draft).toMatchObject({ targetId: "treasuryVault", functionName: "execTransaction", summary: "pay" });
    expect(draft?.args[0]).toBe(USDC);
  });

  it("maps allowDestination to the treasury adapter target", () => {
    const data = enc({ abi: adapterAbi.abi as never, functionName: "setDestinationAllowed", args: [USDC, true] });
    expect(actionToModuleCallDraft({ kind: "allowDestination", target: ADAPTER, value: 0n, data, summary: "allow" })).toMatchObject({
      targetId: "treasuryAdapter",
      functionName: "setDestinationAllowed",
      args: [USDC, true],
    });
  });

  it("stores a guard call (unpause) through the existing module-call draft plumbing", () => {
    const storage = memory();
    expect(persistGuardCallDraft(7, { functionName: "unpause", args: [], summary: "Unpause" }, storage)).toBe(true);
    const parsed = parseCallDraft(storage.map.get(moduleCallDraftKey(7)) ?? null);
    expect(parsed).toMatchObject({ targetId: "treasuryPolicyGuard", functionName: "unpause", args: [] });
    void GUARD;
  });

  it("rejects a stored draft whose entries are malformed (schema)", () => {
    const bad = (entry: unknown) => parseSpendDraft(JSON.stringify([entry]));
    const ok = { kind: "spend", target: SAFE, value: { $bigint: "0" }, data: execData, summary: "pay" };
    expect(bad(ok)).toHaveLength(1);
    expect(bad({ ...ok, kind: "selfdestruct" })).toBeNull();
    expect(bad({ ...ok, target: "0x1234" })).toBeNull();
    expect(bad({ ...ok, data: "not hex" })).toBeNull();
    expect(bad({ ...ok, value: "1" })).toBeNull();
    expect(bad({ ...ok, summary: 5 })).toBeNull();
    expect(bad(null)).toBeNull();
  });

  it("re-checks every target against the community module map before the draft is used", () => {
    const spend = { kind: "spend" as const, target: SAFE, value: 0n, data: execData, summary: "pay" };
    const allow = { kind: "allowDestination" as const, target: ADAPTER, value: 0n, data: "0x" as const, summary: "allow" };
    expect(validateSpendDraftTargets([allow, spend], { safe: SAFE, adapter: ADAPTER })).toBe(true);
    expect(validateSpendDraftTargets([spend], { safe: GUARD, adapter: ADAPTER })).toBe(false);
    expect(validateSpendDraftTargets([allow], { safe: SAFE, adapter: GUARD })).toBe(false);
    expect(validateSpendDraftTargets([spend], { safe: undefined, adapter: ADAPTER })).toBe(false);
    expect(validateSpendDraftTargets([{ ...spend, value: 1n }], { safe: SAFE, adapter: ADAPTER })).toBe(false);
  });
});
