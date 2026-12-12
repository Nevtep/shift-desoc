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
    const gov = PARAM_GROUPS.find((g) => g.id === "governance")!;
    const values = mapGroupResult(gov, [172800n, 259200n, 86400n]);
    expect(values).toEqual({ debateWindow: "172800", voteWindow: "259200", executionDelay: "86400" });
    expect(buildSetterArgs(gov, 7, { debateWindow: 1n, voteWindow: 2n, executionDelay: 3n })).toEqual([7n, 1n, 2n, 3n]);
  });

  it("maps object-style results and booleans", () => {
    const ver = PARAM_GROUPS.find((g) => g.id === "verifier")!;
    const values = mapGroupResult(ver, [3n, 2n, 5n, true, 100n, 600n]);
    expect(values.useVPTWeighting).toBe("true");
  });
});
