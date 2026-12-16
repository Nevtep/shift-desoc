import { toFunctionSelector, getAbiItem, type Abi } from "viem";
import { describe, expect, it } from "vitest";

import { getAllowlistedSignatures } from "../../../../lib/actions/allowlist";
import { getTargetAbi, listActionTargetIds } from "../../../../lib/actions/registry";
import { resolveTargetAddress } from "../../../../lib/actions/target-resolution";
import { buildModuleAddressMap } from "../../../../lib/governance/direct-proposal-guards";
import projectFactoryArtifact from "../../../../abis/ProjectFactory.json";

const FACTORY = "0x00000000000000000000000000000000000000f1" as const;

describe("ProjectFactory as a proposal-composer target (SHI-287)", () => {
  it("is a registered target backed by the ProjectFactory ABI", () => {
    expect(listActionTargetIds()).toContain("projectFactory");
    expect(getTargetAbi("projectFactory")).toBe(projectFactoryArtifact.abi);
  });

  it("allowlists the three restricted writes with the extended struct, sorted", () => {
    const sigs = getAllowlistedSignatures("projectFactory");
    expect(sigs).toEqual([
      "create(string,address,uint256,uint256,string[],uint8)",
      "setProjectStatus(uint256,uint8)",
      "updateProject(uint256,string,address,uint256,uint256,string[])"
    ]);
  });

  it("every allowlisted signature exists in the ABI", () => {
    const abi = projectFactoryArtifact.abi as Abi;
    for (const sig of getAllowlistedSignatures("projectFactory")) {
      const name = sig.slice(0, sig.indexOf("("));
      const item = getAbiItem({ abi, name } as never) as unknown as { inputs: { type: string }[] };
      expect(`${name}(${item.inputs.map((i) => i.type).join(",")})`).toBe(sig);
      expect(toFunctionSelector(sig)).toMatch(/^0x[0-9a-f]{8}$/);
    }
  });

  it("resolves the address from the community modules", () => {
    const map = buildModuleAddressMap({ projectFactory: FACTORY });
    expect(resolveTargetAddress("projectFactory", 84532, map)).toBe(FACTORY);
    expect(resolveTargetAddress("projectFactory", 84532, buildModuleAddressMap({}))).toBeNull();
    // The registry reports an unset module as the zero address: it is absent, not a target.
    const unset = buildModuleAddressMap({ projectFactory: "0x0000000000000000000000000000000000000000" });
    expect(resolveTargetAddress("projectFactory", 84532, unset)).toBeNull();
  });
});
