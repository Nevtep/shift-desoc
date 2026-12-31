import { describe, expect, it } from "vitest";

import { getAllowlistedSignatureSet } from "../../../../lib/actions/allowlist";
import { getTargetAbi, getTargetDefinition, listActionTargetIds } from "../../../../lib/actions/registry";
import { resolveFunctionSelector } from "../../../../lib/admin/module-call";
import { buildTargetAvailability, resolveTargetAddress } from "../../../../lib/actions/target-resolution";
import { buildModuleAddressMap } from "../../../../lib/governance/direct-proposal-guards";

const AM = "0x00000000000000000000000000000000000000a2";
const SC = "0x00000000000000000000000000000000000000c1";

describe("store, permission, sanction and accessManager proposal targets", () => {
  it("registers the targets with their compiled ABIs", () => {
    expect(listActionTargetIds()).toEqual(expect.arrayContaining(["storeCatalog", "sbtPermissions", "positionSanctions", "accessManager"]));
    expect(getTargetDefinition("storeCatalog").label).toBe("StoreCatalog");
    expect(getTargetDefinition("accessManager").label).toBe("ShiftAccessManager");
    expect(resolveFunctionSelector(getTargetAbi("storeCatalog"), "pause")).toMatch(/^0x[0-9a-f]{8}$/);
    expect(resolveFunctionSelector(getTargetAbi("positionSanctions"), "lift")).toMatch(/^0x[0-9a-f]{8}$/);
    expect(resolveFunctionSelector(getTargetAbi("accessManager"), "grantRole")).toMatch(/^0x[0-9a-f]{8}$/);
  });

  it("SHI-337: offers WorkOffers as a target, with the address read from the extension registry", () => {
    expect(listActionTargetIds()).toContain("workOffers");
    expect(resolveFunctionSelector(getTargetAbi("workOffers"), "setArbitrator")).toMatch(/^0x[0-9a-f]{8}$/);
    expect(resolveTargetAddress("workOffers", 84532, buildModuleAddressMap({}, { workOffers: SC }))).toBe(SC);
    expect(resolveTargetAddress("workOffers", 84532, buildModuleAddressMap({}))).toBeNull();
    expect([...getAllowlistedSignatureSet("workOffers")].sort()).toEqual(["pause()", "setArbitrator(address,bytes)", "unpause()"]);
  });

  it("SHI-330: offers the community token as a target only with the address of an installed one, and only to set amounts", () => {
    expect(listActionTargetIds()).toContain("communityToken");
    expect(resolveFunctionSelector(getTargetAbi("communityToken"), "setAmount")).toMatch(/^0x[0-9a-f]{8}$/);
    expect(resolveTargetAddress("communityToken", 84532, buildModuleAddressMap({}, { communityToken: SC }))).toBe(SC);
    expect(resolveTargetAddress("communityToken", 84532, buildModuleAddressMap({}))).toBeNull();
    expect([...getAllowlistedSignatureSet("communityToken")]).toEqual(["setAmount(uint256,uint208)"]);
  });

  it("resolves their addresses from the community module map", () => {
    expect(resolveTargetAddress("storeCatalog", 84532, { storeCatalog: SC })).toBe(SC);
    expect(resolveTargetAddress("accessManager", 84532, { accessManager: AM })).toBe(AM);
    expect(resolveTargetAddress("storeCatalog", 84532, {})).toBeNull();
  });

  it("keeps them visible but disabled until the allowlist has signatures", () => {
    const availability = buildTargetAvailability(["accessManager"], 84532, { accessManager: AM }, () => []);
    expect(availability[0]?.enabled).toBe(false);
    expect(availability[0]?.disabledReason).toBe("No timelock-allowlisted functions available");
  });
});
