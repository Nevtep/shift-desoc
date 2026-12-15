import { describe, expect, it } from "vitest";

import { PARAM_GROUPS, buildSetterArgs, mapGroupResult } from "../../../lib/params/groups";
import { getAllowlistedSignatureSet } from "../../../lib/actions/allowlist";
import paramController from "../../../abis/ParamController.json";

describe("param groups", () => {
  it("every group setter and getter exists in the ParamController ABI", () => {
    const names = new Set((paramController.abi as Array<{ name?: string }>).map((i) => i.name));
    for (const group of PARAM_GROUPS) {
      expect(names.has(group.getter)).toBe(true);
      expect(names.has(group.setter)).toBe(true);
    }
  });

  it("every group setter is allowlisted for governance proposals (SHI-102)", () => {
    const allowed = getAllowlistedSignatureSet("paramController");
    for (const group of PARAM_GROUPS) {
      expect([...allowed].some((sig) => sig.startsWith(`${group.setter}(`))).toBe(true);
    }
  });

  it("maps a getter tuple to named values and back to setter args", () => {
    const rev = PARAM_GROUPS.find((g) => g.id === "revenue")!;
    const values = mapGroupResult(rev, [1000, 1500, 2, 4000]);
    expect(values).toEqual({ minTreasuryBps: "1000", minPositionsBps: "1500", spilloverTarget: "2", spilloverSplitBpsToTreasury: "4000" });
    expect(
      buildSetterArgs(rev, 7, { minTreasuryBps: 1000, minPositionsBps: 1500, spilloverTarget: 2, spilloverSplitBpsToTreasury: 4000 }),
    ).toEqual([7n, 1000, 1500, 2, 4000]);
  });

  it("does not offer the unconsumed verifier panel params but passes their current values through (SHI-300)", () => {
    const ver = PARAM_GROUPS.find((g) => g.id === "verifier")!;
    expect(ver.fields.map((f) => f.name)).toEqual(["maxPanelsPerEpoch", "useVPTWeighting", "maxWeightPerVerifier", "cooldownAfterFraud"]);
    const values = mapGroupResult(ver, [3n, 2n, 5n, true, 100n, 600n]);
    expect(values).toMatchObject({ verifierPanelSize: "3", verifierMin: "2", maxPanelsPerEpoch: "5", cooldownAfterFraud: "600" });
    const args = buildSetterArgs(ver, 7, { maxPanelsPerEpoch: 6n, useVPTWeighting: false, maxWeightPerVerifier: 100n, cooldownAfterFraud: 600n }, values);
    expect(args).toEqual([7n, 3n, 2n, 6n, false, 100n, 600n]);
  });

  it("refuses to build setter args when a preserved value is unknown", () => {
    const ver = PARAM_GROUPS.find((g) => g.id === "verifier")!;
    expect(() => buildSetterArgs(ver, 7, {}, {})).toThrow("verifierPanelSize");
  });

  it("maps object-style results and booleans", () => {
    const ver = PARAM_GROUPS.find((g) => g.id === "verifier")!;
    const values = mapGroupResult(ver, [3n, 2n, 5n, true, 100n, 600n]);
    expect(values.useVPTWeighting).toBe("true");
  });
});
