import { describe, expect, it } from "vitest";

import { buildParameterSummaryItems } from "../../../hooks/useCommunityOverview";

describe("community overview parameter summary", () => {
  it("builds deterministic parameter rows", () => {
    const rows = buildParameterSummaryItems({
      governance: {
        debateWindow: 600n,
        voteWindow: 1200n,
        executionDelay: 1800n
      },
      revenue: {
        investorShareCapBps: 5000,
        workShareBps: 7000
      }
    });

    expect(rows.map((row) => row.id)).toEqual([
      "governance.debateWindow",
      "governance.votingWindow",
      "governance.executionDelay",
      "economics.investorShareCapBps",
      "economics.revenueSplit.workBps",
      "economics.revenueSplit.treasuryBps"
    ]);
    const byId = Object.fromEntries(rows.map((row) => [row.id, row.rawValue]));
    expect(byId["economics.investorShareCapBps"]).toBe("5000");
    expect(byId["economics.revenueSplit.workBps"]).toBe("7000");
    expect(byId["economics.revenueSplit.treasuryBps"]).toBe("3000");
  });

  it("marks unavailable values without hiding rows", () => {
    const rows = buildParameterSummaryItems(null);
    expect(rows).toHaveLength(6);
    expect(rows.every((row) => row.value === "unavailable")).toBe(true);
  });
});
