import { encodeFunctionData, getAddress, type Abi } from "viem";
import { describe, expect, it } from "vitest";

import adapterArtifact from "../../../abis/TreasuryAdapter.json";
import { spendDraftToPreparedActions } from "../../../lib/treasury/prepared-actions";

const ADAPTER = getAddress("0x00000000000000000000000000000000000000a1");
const TOKEN = getAddress("0x00000000000000000000000000000000000000b2");

describe("spendDraftToPreparedActions", () => {
  it("keeps order, target, value and calldata and labels the call", () => {
    const data = encodeFunctionData({ abi: adapterArtifact.abi as Abi, functionName: "setDestinationAllowed", args: [TOKEN, true] });
    const rows = spendDraftToPreparedActions([{ kind: "allowDestination", target: ADAPTER, value: 0n, data, summary: "allow" }]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ target: ADAPTER, value: 0n, calldata: data, targetId: "treasuryAdapter", functionSignature: "setDestinationAllowed(address,bool)" });
    expect(rows[0].argsPreview).toEqual([TOKEN, "true"]);
  });

  it("falls back to a generic label for undecodable calldata without dropping it", () => {
    const rows = spendDraftToPreparedActions([{ kind: "spend", target: ADAPTER, value: 0n, data: "0xdeadbeef", summary: "x" }]);
    expect(rows[0].calldata).toBe("0xdeadbeef");
    expect(rows[0].functionSignature).toBe("execTransaction(...)");
  });
});
