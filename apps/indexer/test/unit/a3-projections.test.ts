import { describe, expect, it } from "vitest";

import { projectStatusLabel, summarizeProjects } from "../../src/commerce/projects";
import { reducePause } from "../../src/economy/module-pause";
import { nextApplicationStatus } from "../../src/lifecycle/applications";

describe("projects (SHI-287)", () => {
  it("labels the ProjectFactory status enum", () => {
    expect([0, 1, 2, 3, 9].map(projectStatusLabel)).toEqual(["draft", "active", "completed", "cancelled", "unknown"]);
  });

  it("keeps the summary shape", () => {
    expect(summarizeProjects([{ creator: "a" }, { creator: "a" }])).toEqual({ total: 2, creators: 1 });
  });
});

describe("module pause (SHI-284)", () => {
  it("keeps the last state, with who set it", () => {
    let p = reducePause(null, { paused: true, account: "0xAB", blockNumber: 5n });
    expect(p).toEqual({ paused: true, by: "0xab", updatedAtBlock: 5n });
    p = reducePause(p, { paused: false, account: "0xCD", blockNumber: 9n });
    expect(p).toEqual({ paused: false, by: "0xcd", updatedAtBlock: 9n });
  });
});

describe("application outcomes (SHI-282)", () => {
  it("only a pending application can be rejected or withdrawn", () => {
    expect(nextApplicationStatus("pending", "rejected")).toBe("rejected");
    expect(nextApplicationStatus("pending", "withdrawn")).toBe("withdrawn");
    expect(nextApplicationStatus("approved", "rejected")).toBe("approved");
    expect(nextApplicationStatus("rejected", "withdrawn")).toBe("rejected");
  });
});
