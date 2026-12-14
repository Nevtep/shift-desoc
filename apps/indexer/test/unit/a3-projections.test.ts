import { describe, expect, it } from "vitest";

import { buildAdminId, reduceAdmin, summarizeAdmins } from "../../src/communities/admins";
import { projectStatusLabel, summarizeProjects } from "../../src/commerce/projects";
import { buildPauseId, reducePause } from "../../src/economy/module-pause";
import { nextApplicationStatus } from "../../src/lifecycle/applications";

describe("community admins (SHI-286)", () => {
  it("builds a stable lowercase id", () => {
    expect(buildAdminId(3, "0xAB")).toBe("3:0xab");
  });

  it("grants then revokes, keeping who did it", () => {
    let a = reduceAdmin(null, { kind: "granted", communityId: 3, account: "0xAB", by: "0xCD", blockNumber: 10n });
    expect(a).toMatchObject({ account: "0xab", active: true, grantedBy: "0xcd", revokedBy: null });
    a = reduceAdmin(a, { kind: "revoked", communityId: 3, account: "0xab", by: "0xEF", blockNumber: 12n });
    expect(a).toMatchObject({ active: false, grantedBy: "0xcd", revokedBy: "0xef", updatedAtBlock: 12n });
  });

  it("re-granting an account that was revoked makes it active again and clears the revoker", () => {
    let a = reduceAdmin(null, { kind: "granted", communityId: 3, account: "0xab", by: "0xcd", blockNumber: 1n });
    a = reduceAdmin(a, { kind: "revoked", communityId: 3, account: "0xab", by: "0xef", blockNumber: 2n });
    a = reduceAdmin(a, { kind: "granted", communityId: 3, account: "0xab", by: "0x11", blockNumber: 3n });
    expect(a).toMatchObject({ active: true, grantedBy: "0x11", revokedBy: null });
  });

  it("lists the active admins only (the handoff leaves the timelock as the sole admin)", () => {
    const rows = [
      { account: "0xdeployer", active: false },
      { account: "0xtimelock", active: true },
    ];
    expect(summarizeAdmins(rows)).toEqual({ active: ["0xtimelock"], count: 1 });
  });
});

describe("projects (SHI-287)", () => {
  it("labels the ProjectFactory status enum", () => {
    expect([0, 1, 2, 3, 9].map(projectStatusLabel)).toEqual(["draft", "active", "completed", "cancelled", "unknown"]);
  });

  it("keeps the summary shape", () => {
    expect(summarizeProjects([{ creator: "a" }, { creator: "a" }])).toEqual({ total: 2, creators: 1 });
  });
});

describe("module pause (SHI-284)", () => {
  it("tracks paused state per community and module", () => {
    expect(buildPauseId(4, "MARKETPLACE")).toBe("4:MARKETPLACE");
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
