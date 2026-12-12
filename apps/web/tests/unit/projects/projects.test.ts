import { describe, expect, it } from "vitest";

import { validateProjectInput } from "../../../lib/projects/projects";

const TOKEN = "0x00000000000000000000000000000000000000a1";

describe("project shell input", () => {
  it("requires a cid", () => {
    expect(validateProjectInput({ cid: "  ", token1155: TOKEN })).toBe("missing-cid");
  });

  it("requires a valid ERC1155 address", () => {
    expect(validateProjectInput({ cid: "ipfs://x", token1155: "nope" })).toBe("invalid-token");
  });

  it("accepts valid input", () => {
    expect(validateProjectInput({ cid: "ipfs://x", token1155: TOKEN })).toBeNull();
  });
});
