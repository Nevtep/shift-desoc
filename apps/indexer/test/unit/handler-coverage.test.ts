import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

import { contractModuleKeyAllowlists } from "../../src/discovery/module-key-allowlists";
import { sharedEvents } from "../../src/discovery/shared-events";

// Events of the merged contract areas (A1, A2, A3, Safe) that the indexer must project. A new event added to this list
// without a handler, or a handler for a removed event, fails here before it fails the deployment.
const SRC = join(__dirname, "../../src");
const ABIS = join(__dirname, "../../abis");

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith(".ts") ? [full] : [];
  });

const registered = new Set(
  walk(SRC).flatMap((file) => [...readFileSync(file, "utf8").matchAll(/ponder\.on\("([A-Za-z0-9_]+:[A-Za-z0-9_]+)"/g)].map((m) => m[1]!))
);

const REQUIRED: Record<string, string[]> = {
  // A1: commerce and token
  Marketplace: [
    "OrderCreated",
    "OrderHeld",
    "OrderFulfilled",
    "OrderSettled",
    "OrderRefunded",
    "OrderCancelled",
    "Paused",
    "Unpaused",
    "CurrencyProposed",
    "CurrencyAccepted",
    "CurrencyRemoved",
    "RevenueRouterUpdated",
    "InvestorApprovalSet",
  ],
  StoreCatalog: ["OfferCreated", "OfferUpdated", "StockUpdated", "Paused", "Unpaused"],
  PositionSanctions: ["PositionSuspended", "SanctionLifted"],
  SBTPermissions: ["RequirementSet"],
  CommerceDisputes: ["DisputeRequest", "Ruling", "Evidence", "MetaEvidence", "OrderClaimed", "OrderClaimOffered", "OrderClaimClosed", "OrderDisputeCancelled", "Paused", "Unpaused"],
  HousingManager: ["Paused", "Unpaused"],
  // A2: economy
  RevenueRouter: ["TreasuryAllocated", "TreasuryWithdrawn", "ProjectRevenueRouted", "RevenueDistributed", "Paused", "Unpaused"],
  // SHI-333: one round is one cohort; milestones go to an ERC-792 jury
  InvestmentCohortManager: [
    "RoundCreated",
    "Invested",
    "TrancheReleased",
    "MilestoneSubmitted",
    "MilestoneObjected",
    "MilestoneDisputed",
    "MilestoneResolved",
    "RefundOpened",
    "Withdrawn",
    "ArbitratorUpdated",
    "DisputeRequest",
    "Ruling",
  ],
  CohortRegistry: [
    "CohortCreated",
    "InvestmentAdded",
    "RoundClosed",
    "RoundFailed",
    "ShareReleased",
    "ReleasesStopped",
    "CohortPaid",
    "CohortCompleted",
    "RevenueRouterUpdated",
    "CohortManagerUpdated",
    "InvestorApprovalSet",
    "Paused",
    "Unpaused",
  ],
  InvestorApproval: ["Approved", "ObjectionOpened", "Objected"],
  // A3: registry, projects, verifiers, credentials, engagements
  CommunityRegistry: ["CommunityAdminGranted", "CommunityAdminRevoked", "CommunityStatusChanged"],
  ProjectFactory: ["ProjectCreated", "ProjectDetailsSet", "ProjectStatusChanged"],
  VerifierElection: ["VerifierAdded", "VerifierRemoved"],
  CredentialManager: ["CourseVerifierUpdated", "CredentialRejected", "CredentialWithdrawn"],
  ValuableActionSBT: ["AddonAdded", "AddonRemoved", "AddonCallFailed"],
  PositionManager: ["PositionAppointed", "PositionRejected", "PositionWithdrawn"],
  Engagements: ["FraudReportOutcome", "VerificationCreditClaimed", "VerificationActionSet", "VerificationFinalized", "MembershipRewardSkipped", "JuryRequested"],
  // SHI-348: `AssignmentFailed` adds nothing to a number without a jury, and `JuryRequested` already names the provider
  JuryRandomness: ["NumberReceived"],
  // SHI-337: `Dispute`, `MetaEvidence` and `DisputeRequest` add nothing to `OfferDisputed`, and `arbitrator()` is readable
  WorkOffers: [
    "OfferPublished",
    "WorkerChosen",
    "OfferTaken",
    "OfferGivenBack",
    "OfferDelivered",
    "OfferReopened",
    "ReviewStarted",
    "OfferDisputed",
    "Evidence",
    "Ruling",
    "OfferRuled",
    "OfferClosed",
    "Paused",
    "Unpaused",
  ],
  // Safe treasury
  TreasuryAdapter: ["PolicyUpdated", "GuardSet", "Paused", "Unpaused"],
  TreasuryPolicyGuard: ["SpendExecuted", "TreasuryPaused", "TreasuryUnpaused", "AdminOpAnnounced", "AdminOpCancelled", "AdminOpExecuted", "AllowedModuleSet", "TimelockBound"],
  Safe: ["AddedOwner", "RemovedOwner", "ChangedThreshold", "ChangedGuard", "ChangedModuleGuard", "EnabledModule", "DisabledModule", "ExecutionSuccess", "ExecutionFailure", "SafeReceived"],
};

test("every required event exists in its ABI and has a handler", () => {
  const problems: string[] = [];
  for (const [contract, events] of Object.entries(REQUIRED)) {
    const abi = JSON.parse(readFileSync(join(ABIS, `${contract}.json`), "utf8")).abi as Array<{ type: string; name: string }>;
    const names = new Set(abi.filter((x) => x.type === "event").map((x) => x.name));
    for (const event of events) {
      if (!names.has(event)) problems.push(`${contract}:${event} is not in the ABI`);
      if (!registered.has(`${contract}:${event}`)) problems.push(`${contract}:${event} has no handler`);
    }
  }
  expect(problems).toEqual([]);
});

test("the removed events have no handler (no community token, housing does not stake, no commerce jury, no staged plans)", () => {
  for (const event of [
    "CommunityToken:Transfer",
    "Engagements:JurySeedCommitted", // SHI-348: juries are no longer drawn from a block hash
    "Marketplace:OrderDisputeOpened",
    "Marketplace:OfferCreated",
    "HousingManager:UnitStaked",
    "HousingManager:UnitUnstaked",
    "CommerceDisputes:DisputeJurorsAssigned",
    "CommerceDisputes:DisputeVoteCast",
    "TreasuryAdapter:TxBuilt",
    // SHI-333: staged plans, tag-first routing and direct investor entry are gone
    "InvestmentCohortManager:PlanCreated",
    "InvestmentCohortManager:Committed",
    "InvestmentCohortManager:CommitmentsClosed",
    "InvestmentCohortManager:MilestoneVoted",
    "InvestmentCohortManager:MilestoneAttested",
    "InvestmentCohortManager:MilestoneValidated",
    "InvestmentCohortManager:MilestoneFailed",
    "InvestmentCohortManager:RefundEnabled",
    "InvestmentCohortManager:RefundClaimed",
    "InvestmentCohortManager:InvestorEntered",
    "InvestmentCohortManager:InvestmentIssued",
    "InvestmentCohortManager:CohortActivationUpdated",
    "InvestmentCohortManager:CohortCreated",
    "RevenueRouter:TaggedRevenueRouted",
    "RevenueRouter:SpilloverAllocated",
  ]) {
    expect(registered.has(event)).toBe(false);
  }
});

test("sharedEvents has every event that a handler also receives from another module", () => {
  const modulesOf = new Map<string, Set<string>>();
  const handled = new Set<string>();
  for (const [contract, [moduleKey]] of Object.entries(contractModuleKeyAllowlists)) {
    const file = readdirSync(ABIS).find((name) => name === `${contract}.json`);
    if (!file) continue;
    for (const item of JSON.parse(readFileSync(join(ABIS, file), "utf8")).abi) {
      if (item.type !== "event") continue;
      const signature = `${item.name}(${item.inputs.map((input: any) => input.type)})`;
      modulesOf.set(signature, (modulesOf.get(signature) ?? new Set()).add(String(moduleKey)));
      if (registered.has(`${contract}:${item.name}`)) handled.add(signature);
    }
  }
  const shared = [...handled].filter((signature) => modulesOf.get(signature)!.size > 1).map((signature) => signature.split("(")[0]);
  expect([...sharedEvents].sort()).toEqual([...new Set(shared)].sort());
});
