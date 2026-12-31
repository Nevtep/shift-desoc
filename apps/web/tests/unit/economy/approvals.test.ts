import { describe, expect, it } from "vitest";

import investorApproval from "../../../abis/InvestorApproval.json" assert { type: "json" };
import { APPROVAL_KIND, approvalQuery, votableCohorts } from "../../../lib/economy/approvals";

describe("investor approvals (SHI-333 S21, SHI-331 S8)", () => {
  it("kind 1 is the revenue router and kind 2 the cohort manager, as in CohortRegistry", () => {
    expect(APPROVAL_KIND).toEqual({ router: 1, cohortManager: 2 });
  });

  it("asks the indexer only for a valid kind and address", () => {
    expect(approvalQuery(1, "0x00000000000000000000000000000000000000AB")).toBe("?kind=1&target=0x00000000000000000000000000000000000000ab");
    expect(approvalQuery(2, "nope")).toBeNull();
  });

  it("an investor votes once per owed cohort they invested in", () => {
    const owed = [{ cohortId: 1 }, { cohortId: 3 }];
    const mine = [{ cohortId: 1, amount: 5n }, { cohortId: 2, amount: 9n }];
    expect(votableCohorts(owed, mine)).toEqual([1]);
  });

  it("the InvestorApproval write functions exist with these arguments", () => {
    const fn = (name: string) => (investorApproval.abi as Array<{ name?: string; inputs?: Array<{ name: string }> }>).find((i) => i.name === name)!;
    expect(fn("approve").inputs!.map((i) => i.name)).toEqual(["cohortId", "kind", "target"]);
    expect(fn("object").inputs!.map((i) => i.name)).toEqual(["cohortId", "key"]);
  });
});
