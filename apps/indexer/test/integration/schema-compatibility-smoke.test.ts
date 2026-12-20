import { expect, test } from "vitest";
import fs from "node:fs";
import path from "node:path";

test("schema-compatibility-smoke: keeps generated GraphQL schema and core query surfaces available", () => {
    const schemaPath = path.join(process.cwd(), "generated", "schema.graphql");
    const readmePath = path.join(process.cwd(), "README.md");

    expect(fs.existsSync(schemaPath)).toBe(true);
    expect(fs.existsSync(readmePath)).toBe(true);

    const schema = fs.readFileSync(schemaPath, "utf8");
    expect(schema.includes("type Query")).toBe(true);
    expect(schema.includes("communities")).toBe(true);
    expect(schema.includes("requests")).toBe(true);
    expect(schema.includes("proposals")).toBe(true);
});

test("schema-compatibility-smoke: exposes the tables of the merged contract areas (A1, A2, A3, Safe treasury)", () => {
  const schema = fs.readFileSync(path.join(process.cwd(), "generated", "schema.graphql"), "utf8");
  for (const type of [
    // A1
    "disputeEvidence",
    "disputeArbitrations",
    // A2 (SHI-333 rounds, SHI-331 currencies)
    "cohorts",
    "cohortInvestments",
    "cohortInvestors",
    "investmentRounds",
    "roundMilestones",
    "milestoneObjections",
    "roundDisputes",
    "cohortConfig",
    "investorApprovals",
    "investorObjectionWindows",
    "investorObjections",
    "marketplaceCurrencies",
    "marketplaceConfig",
    // A3
    "communityAdmins",
    "modulePauseState",
    "engagementVerificationEvents",
    // SHI-348
    "juryRequests",
    // Safe treasury (SHI-247 S3)
    "treasurySafe",
    "treasurySafeAddresses",
    "treasuryPolicyEvents",
    "treasurySpends",
    "treasuryInflows",
    "treasuryAdminOps",
    "treasuryPauses",
  ]) {
    expect(schema, `${type} is missing from generated/schema.graphql`).toContain(`type ${type} {`);
  }
  // Limits are optional: a spend row may carry no window cap.
  expect(schema).toMatch(/type treasurySpends \{[^}]*windowCap: BigInt\n/);
  // Removed tables stay removed.
  for (const removed of ["treasuryTxBuilds", "investorEntries", "capitalPlans", "capitalCommitments", "capitalMilestones"]) {
    expect(schema).not.toContain(`type ${removed} {`);
  }
});
