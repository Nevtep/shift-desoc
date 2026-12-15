import { describe, expect, it } from "vitest";

import { buildCreateArgs, nextStatuses, parseLinks, type ProjectForm } from "../../../lib/projects/projects";

const TOKEN = "0x00000000000000000000000000000000000000a1";
const ZERO = "0x0000000000000000000000000000000000000000";
const form = (over: Partial<ProjectForm> = {}): ProjectForm => ({ cid: "ipfs://x", token1155: "", cohortId: "", goal: "", links: "", active: false, ...over });

describe("ProjectFactory.create arguments", () => {
  it("builds the six contract arguments with defaults for the optional ones", () => {
    expect(buildCreateArgs(form(), 6)).toEqual(["ipfs://x", ZERO, 0n, 0n, [], 0]);
  });

  it("converts the goal to payment-token base units and marks Active", () => {
    expect(buildCreateArgs(form({ token1155: TOKEN, cohortId: "3", goal: "1500.5", links: "https://a.org, ipfs://b", active: true }), 6)).toEqual([
      "ipfs://x", TOKEN, 3n, 1_500_500_000n, ["https://a.org", "ipfs://b"], 1,
    ]);
  });

  it("takes the goal in base units when the token decimals are unknown", () => {
    expect(buildCreateArgs(form({ goal: "25" }), null)[3]).toBe(25n);
    expect(() => buildCreateArgs(form({ goal: "2.5" }), null)).toThrow("invalid-goal");
  });

  it.each([
    [{ cid: "  " }, "missing-cid"],
    [{ token1155: "nope" }, "invalid-token"],
    [{ cohortId: "-1" }, "invalid-cohort"],
    [{ goal: "abc" }, "invalid-goal"],
    [{ goal: "1.0000001" }, "invalid-goal"],
    [{ links: Array(9).fill("x").join(",") }, "too-many-links"],
    [{ links: "x".repeat(257) }, "link-too-long"],
  ])("rejects %o", (over, code) => {
    expect(() => buildCreateArgs(form(over), 6)).toThrow(code);
  });

  it("splits links on commas and new lines", () => {
    expect(parseLinks(" a,\n\nb ")).toEqual(["a", "b"]);
  });
});

describe("project status transitions (ProjectFactory.setProjectStatus)", () => {
  it("allows only the contract transitions", () => {
    expect(nextStatuses("draft")).toEqual(["active", "cancelled"]);
    expect(nextStatuses("active")).toEqual(["completed", "cancelled"]);
    expect(nextStatuses("completed")).toEqual([]);
    expect(nextStatuses("cancelled")).toEqual([]);
    expect(nextStatuses(null)).toEqual([]);
  });
});
