import { describe, expect, it } from "vitest";
import { toFunctionSelector, getAbiItem, type Abi } from "viem";

import {
  TREASURY_COMPOSER_TARGETS,
  requiredTreasuryAllowlistSignatures,
} from "../../../../lib/actions/templates/treasury-targets";
import { getTargetDefinition } from "../../../../lib/actions/registry";
import { selectorFromSignature } from "../../../../lib/actions/permission-matrix";

function abiHasSignature(abi: Abi, signature: string): boolean {
  const name = signature.slice(0, signature.indexOf("("));
  const items = (abi as Abi).filter((i) => i.type === "function" && i.name === name);
  return items.some((item) => {
    if (item.type !== "function") return false;
    const sig = `${item.name}(${item.inputs.map((i) => i.type).join(",")})`;
    return sig === signature;
  });
}

describe("treasury composer targets", () => {
  it("every required signature exists in the target ABI", () => {
    for (const target of TREASURY_COMPOSER_TARGETS) {
      for (const signature of target.signatures) {
        expect(abiHasSignature(target.abi, signature), `${target.targetId} ${signature}`).toBe(true);
        expect(selectorFromSignature(signature)).toMatch(/^0x[0-9a-f]{8}$/);
      }
    }
  });

  it("lists the Safe execution, the guard emergency calls and the adapter allowlist setters", () => {
    const sigs = requiredTreasuryAllowlistSignatures();
    expect(sigs.treasuryVault).toEqual(["execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)"]);
    expect(sigs.treasuryPolicyGuard).toEqual(expect.arrayContaining(["announceAdminOp(bytes32)", "cancelAdminOp(bytes32)", "unpause()"]));
    expect(sigs.treasuryAdapter).toEqual(expect.arrayContaining(["setCallAllowed(address,bytes4,bool)", "setDestinationAllowed(address,bool)"]));
    expect(sigs.paramController).toEqual(["setUint256(uint256,bytes32,uint256)"]);
  });

  it("keeps the existing treasuryAdapter registry definition untouched", () => {
    expect(getTargetDefinition("treasuryAdapter").label).toBe("TreasuryAdapter");
  });

  it("does not require pause(): guardians call it directly, it is never a proposal action", () => {
    expect(requiredTreasuryAllowlistSignatures().treasuryPolicyGuard).not.toContain("pause()");
    void toFunctionSelector; void getAbiItem;
  });
});
