import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const webRoot = path.resolve(__dirname, "../../../..");
const bundleDir = path.join(webRoot, "lib/deploy/bundled-contracts");
const executorPath = path.join(webRoot, "lib/deploy/factory-step-executor.ts");

const EXPECTED_CONTRACTS = [
  "SafeHandoffHelper",
  "TreasuryPolicyGuard",
  "GovernanceLayerFactory",
  "VerificationLayerFactory",
  "EconomicLayerFactory",
  "CommerceLayerFactory",
  "CoordinationLayerFactory",
  "MembershipTokenERC20Votes",
  "ShiftTimelockController",
  "ShiftGovernor",
  "VerifierPowerToken1155",
  "VerifierElection",
  "VerifierManager",
  "ValuableActionRegistry",
  "ValuableActionSBT",
  "Engagements",
  "PositionManager",
  "CredentialManager",
  "CohortRegistry",
  "InvestmentCohortManager",
  "RevenueRouter",
  "InvestorApproval",
  "StoreCatalog",
  "SBTPermissions",
  "PositionSanctions",
  "TreasuryAdapter",
  "CommerceDisputes",
  "Marketplace",
  "HousingManager",
  "ProjectFactory",
  "RequestHub",
  "DraftsManager",
  "MembershipInvites",
  "WorkOffers",
  "JuryRandomness",
  "ShiftAccessManager",
];

/** Bundled for the community settings, not for the wizard (SHI-330). */
const OPTIONAL_CONTRACTS = ["CommunityTokenAddon"];

describe("deploy artifacts bundle", () => {
  it("does not import the gitignored root Hardhat artifacts directory", () => {
    const source = fs.readFileSync(executorPath, "utf8");
    expect(source).not.toMatch(/artifacts\/contracts\//);
  });

  it("bundles exactly the contracts the executor imports and the optional ones", () => {
    const source = fs.readFileSync(executorPath, "utf8");
    const imported = [...source.matchAll(/import\("\.\/bundled-contracts\/([A-Za-z0-9_]+)\.json"\)/g)].map(
      (match) => match[1]
    );
    const bundled = fs
      .readdirSync(bundleDir)
      .filter((file) => file.endsWith(".json"))
      .map((file) => path.basename(file, ".json"));

    expect([...imported].sort()).toEqual([...EXPECTED_CONTRACTS].sort());
    expect(bundled.sort()).toEqual([...EXPECTED_CONTRACTS, ...OPTIONAL_CONTRACTS].sort());
  });

  it.each([...EXPECTED_CONTRACTS, ...OPTIONAL_CONTRACTS])("bundles abi and creation code for %s", (name) => {
    const file = path.join(bundleDir, `${name}.json`);
    expect(fs.existsSync(file)).toBe(true);

    const artifact = JSON.parse(fs.readFileSync(file, "utf8")) as {
      contractName: string;
      abi: unknown;
      bytecode: string;
    };
    expect(artifact.contractName).toBe(name);
    expect(Array.isArray(artifact.abi)).toBe(true);
    expect(artifact.bytecode).toMatch(/^0x[0-9a-f]{2,}$/);
  });
});
