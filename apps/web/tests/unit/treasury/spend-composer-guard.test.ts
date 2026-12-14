import { getAddress, type Address } from "viem";
import { describe, expect, it } from "vitest";

import { getAllowlistedSignatureSet } from "../../../lib/actions/allowlist";
import { buildModuleAddressMap, validateComposerAllowlist } from "../../../lib/governance/direct-proposal-guards";
import { createSafeWrapReader } from "../../../lib/treasury/chain-readers";
import { spendDraftToPreparedActions } from "../../../lib/treasury/prepared-actions";
import { assembleSpend, emptySpendForm, type SpendContext } from "../../../lib/treasury/spend-form";

const SAFE = getAddress("0x00000000000000000000000000000000000000a1");
const ADAPTER = getAddress("0x00000000000000000000000000000000000000a2");
const GUARD = getAddress("0x00000000000000000000000000000000000000a3");
const TIMELOCK = getAddress("0x00000000000000000000000000000000000000a4");
const USDC = getAddress("0x00000000000000000000000000000000000000c1");
const CTOKEN = getAddress("0x00000000000000000000000000000000000000c2");
const NEW_DEST = getAddress("0x00000000000000000000000000000000000000d9");
const GOVERNOR = getAddress("0x00000000000000000000000000000000000000f1");

const ctx: SpendContext = { safe: SAFE, adapter: ADAPTER, communityToken: CTOKEN, router: null };
const modules = { treasuryVault: SAFE, treasuryAdapter: ADAPTER, communityToken: CTOKEN, timelock: TIMELOCK };

function guardResult(map: ReturnType<typeof buildModuleAddressMap>, prepared: ReturnType<typeof spendDraftToPreparedActions>) {
  const sets: Record<string, Set<string>> = {};
  for (const p of prepared) sets[p.targetId as string] = getAllowlistedSignatureSet(p.targetId as never);
  return validateComposerAllowlist({
    intent: {
      communityId: 1,
      governorAddress: GOVERNOR,
      mode: "binary",
      targets: prepared.map((p) => p.target),
      values: prepared.map((p) => p.value),
      calldatas: prepared.map((p) => p.calldata),
      description: "x",
      actions: prepared,
    },
    chainId: 84532,
    moduleAddressMap: map,
    allowlistedSignaturesByTarget: sets,
  });
}

describe("a prepared treasury spend passes the REAL composer guard", () => {
  it("allow-destination + pay is accepted when the module map carries the Safe", async () => {
    const reader = createSafeWrapReader({ safe: SAFE, timelock: TIMELOCK });
    const form = { ...emptySpendForm("payNew", ctx), token: USDC, rows: [{ to: NEW_DEST, amount: "5" }] };
    const { actions } = await assembleSpend(reader, form, ctx);
    const prepared = spendDraftToPreparedActions(actions);
    expect(prepared.map((p) => p.functionSignature)).toEqual([
      "setDestinationAllowed(address,bool)",
      "execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)",
    ]);
    expect(guardResult(buildModuleAddressMap(modules, { treasuryPolicyGuard: GUARD }), prepared)).toEqual({ ok: true });
  });

  it("module map exposes the Safe, the guard, the community token and the access manager", () => {
    const map = buildModuleAddressMap({ ...modules, accessManager: GUARD as Address }, { treasuryPolicyGuard: GUARD });
    expect(map.treasuryVault).toBe(SAFE);
    expect(map.treasuryPolicyGuard).toBe(GUARD);
    expect(map.communityToken).toBe(CTOKEN);
    expect(map.accessManager).toBe(GUARD);
  });
});
