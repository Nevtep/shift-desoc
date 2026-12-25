import { describe, expect, it } from "vitest";

import { buildCommunityMetadata, cidToUri, validateParentId } from "../../../lib/settings/metadata";
import { getAllowlistedSignatureSet } from "../../../lib/actions/allowlist";

describe("community settings helpers", () => {
  it("builds the metadata JSON with only filled fields", () => {
    expect(buildCommunityMetadata({ name: " Shift ", description: "d", image: "" })).toEqual({ name: "Shift", description: "d" });
    expect(buildCommunityMetadata({ name: "", description: "", image: "ipfs://x" })).toEqual({ image: "ipfs://x" });
  });

  it("turns a CID into an ipfs URI and keeps URIs unchanged", () => {
    expect(cidToUri("bafy123")).toBe("ipfs://bafy123");
    expect(cidToUri("ipfs://bafy123")).toBe("ipfs://bafy123");
  });

  it("validates parent ids: integer, not the community itself, 0 means no parent", () => {
    expect(validateParentId("0", 5)).toEqual({ ok: true, value: 0n });
    expect(validateParentId("3", 5)).toEqual({ ok: true, value: 3n });
    expect(validateParentId("5", 5)).toMatchObject({ ok: false });
    expect(validateParentId("x", 5)).toMatchObject({ ok: false });
  });

  it("registry changes are allowlisted for governance proposals", () => {
    const allowed = getAllowlistedSignatureSet("communityRegistry");
    expect(allowed.has("updateCommunityMetadataURI(uint256,string)")).toBe(true);
    expect(allowed.has("updateParentCommunity(uint256,uint256)")).toBe(true);
    expect(allowed.has("setCommunityStatus(uint256,bool)")).toBe(true);
  });
});
