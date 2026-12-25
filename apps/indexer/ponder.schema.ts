import { onchainSchema } from "@ponder/core";

// Onchain schema for the Shift indexer. All tables are prefixed by the Ponder instance id automatically.
export const schema = onchainSchema("shift");

export const communities = schema.table("communities", (t) => ({
  id: t.integer().primaryKey(),
  chainId: t.integer().notNull(),
  name: t.text().notNull(),
  metadataUri: t.text(),
  parentCommunityId: t.integer().notNull(),
  creator: t.text().notNull(),
  /** `CommunityStatusChanged`; null until the registry reports a change (a new community is active). */
  active: t.boolean(),
  createdAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Per-community registry admins (SHI-286 grant/revoke/handoff); one row per (community, account). */
export const communityAdmins = schema.table("community_admins", (t) => ({
  id: t.text().primaryKey(), // communityId:account
  communityId: t.integer().notNull(),
  account: t.text().notNull(),
  active: t.boolean().notNull(),
  grantedBy: t.text(),
  revokedBy: t.text(),
  updatedAtBlock: t.bigint().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/**
 * Pause state of every pausable fund module (SHI-284), by the contract that emitted it: a replacement starts with its
 * own. Which contracts a community uses now is in `emitter_mapping_active`.
 */
export const modulePauseState = schema.table("module_pause_state", (t) => ({
  moduleAddress: t.text().primaryKey(),
  paused: t.boolean().notNull(),
  by: t.text().notNull(),
  updatedAtBlock: t.bigint().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Verification credits, fraud outcomes and other engagement-side events that have no table of their own. */
export const engagementVerificationEvents = schema.table("engagement_verification_events", (t) => ({
  id: t.text().primaryKey(), // txHash:logIndex
  communityId: t.integer().notNull(),
  kind: t.text().notNull(), // credit_claimed | action_set | finalized | fraud_outcome | reward_skipped
  engagementId: t.bigint(),
  account: t.text(),
  actionId: t.bigint(),
  tokenId: t.bigint(),
  amount: t.bigint(),
  flag: t.boolean(),
  status: t.integer(),
  detail: t.text(), // JSON: offenders, evidence cid, previous action id
  txHash: t.text().notNull(),
  at: t.timestamp({ withTimezone: true }).notNull(),
}));

export const requests = schema.table("requests", (t) => ({
  id: t.text().primaryKey(),
  requestId: t.integer().notNull(),
  communityId: t.integer().notNull(),
  author: t.text().notNull(),
  status: t.text().notNull(),
  cid: t.text().notNull(),
  tags: t.jsonb().$type<string[]>().notNull(),
  createdAt: t.timestamp({ withTimezone: true }).notNull(),
}));

export const comments = schema.table("comments", (t) => ({
  id: t.text().primaryKey(),
  commentId: t.integer().notNull(),
  communityId: t.integer().notNull(),
  requestId: t.integer().notNull(),
  author: t.text().notNull(),
  cid: t.text().notNull(),
  parentId: t.integer(),
  createdAt: t.timestamp({ withTimezone: true }).notNull(),
  isModerated: t.boolean().notNull(),
}));

export const drafts = schema.table("drafts", (t) => ({
  id: t.text().primaryKey(),
  draftId: t.integer().notNull(),
  communityId: t.integer().notNull(),
  requestId: t.integer().notNull(),
  status: t.text().notNull(),
  targets: t.jsonb().$type<string[]>().notNull(),
  values: t.jsonb().$type<string[]>().notNull(),
  calldatas: t.jsonb().$type<string[]>().notNull(),
  actionsHash: t.text().notNull(),
  latestVersionCid: t.text(),
  escalatedProposalId: t.text(),
  createdAt: t.timestamp({ withTimezone: true }).notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

export const draftVersions = schema.table("draft_versions", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  draftId: t.integer().notNull(),
  versionNumber: t.integer().notNull(),
  cid: t.text().notNull(),
  contributor: t.text().notNull(),
  createdAt: t.timestamp({ withTimezone: true }).notNull(),
}));

export const draftReviews = schema.table("draft_reviews", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  draftId: t.integer().notNull(),
  reviewer: t.text().notNull(),
  stance: t.text().notNull(),
  commentCid: t.text(),
  createdAt: t.timestamp({ withTimezone: true }).notNull(),
}));

export const proposals = schema.table("proposals", (t) => ({
  id: t.text().primaryKey(),
  proposalId: t.text().notNull(),
  communityId: t.integer().notNull(),
  proposer: t.text().notNull(),
  descriptionCid: t.text(),
  descriptionHash: t.text(),
  targets: t.jsonb().$type<string[]>().notNull(),
  values: t.jsonb().$type<string[]>().notNull(),
  calldatas: t.jsonb().$type<string[]>().notNull(),
  state: t.text().notNull(),
  createdAt: t.timestamp({ withTimezone: true }).notNull(),
  queuedAt: t.timestamp({ withTimezone: true }),
  executedAt: t.timestamp({ withTimezone: true }),
  multiChoiceOptions: t.jsonb().$type<number[] | null>(),
  /** Nested option bundles (one { targets, values, calldatas } per option); null for binary proposals. */
  multiChoiceBundles: t.jsonb().$type<Array<{ targets: string[]; values: string[]; calldatas: string[] }> | null>(),
  multiChoiceOptionsHash: t.text(),
  multiChoiceWinner: t.integer(),
}));

export const proposalVotes = schema.table("proposal_votes", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  proposalId: t.text().notNull(),
  voter: t.text().notNull(),
  weight: t.bigint().notNull(),
  optionIndex: t.integer(),
  castAt: t.timestamp({ withTimezone: true }).notNull(),
}));

export const engagements = schema.table("engagements", (t) => ({
  id: t.text().primaryKey(),
  engagementId: t.integer().notNull(),
  communityId: t.integer().notNull(),
  valuableActionId: t.integer().notNull(),
  participant: t.text().notNull(),
  status: t.text().notNull(),
  evidenceManifestCid: t.text(),
  submittedAt: t.timestamp({ withTimezone: true }).notNull(),
  resolvedAt: t.timestamp({ withTimezone: true }),
  // Lifecycle evidence (SHI-19): vote tallies from EngagementResolved and the last on-chain event.
  approvalsCount: t.integer(),
  rejectionsCount: t.integer(),
  // Tx of EngagementResolved; the engagement SBT is minted in the same tx (see sbt-correlation.ts).
  resolvedTxHash: t.text(),
  lastEventName: t.text(),
  lastEventTxHash: t.text(),
  lastEventBlock: t.bigint(),
}));

export const engagementAppeals = schema.table("engagement_appeals", (t) => ({
  id: t.text().primaryKey(),
  appealId: t.integer().notNull(),
  communityId: t.integer().notNull(),
  engagementId: t.integer().notNull(),
  appellant: t.text().notNull(),
  reason: t.text().notNull(),
  status: t.text().notNull(),
  submittedAt: t.timestamp({ withTimezone: true }).notNull(),
  resolvedAt: t.timestamp({ withTimezone: true }),
  txHash: t.text().notNull(),
  blockNumber: t.bigint().notNull(),
  // Appeal panel (SHI-309). The voting deadline is not projected: the Manager reads it from the chain.
  panelDrawnAt: t.timestamp({ withTimezone: true }),
  panelTxHash: t.text(),
  approvalsCount: t.integer().notNull(),
  rejectionsCount: t.integer().notNull(),
  /** Tx of the last `AppealVoted`: a resolution in another tx is an expiry. */
  lastVoteTxHash: t.text(),
}));

/**
 * The random number requested to draw each jury (SHI-348), one per engagement and one per appeal. `status` comes from
 * the three dates below, so it does not depend on the order in which they arrive (see jury-requests.ts).
 */
export const juryRequests = schema.table("jury_requests", (t) => ({
  id: t.text().primaryKey(), // engagementsAddress:engagement|appeal:subjectId
  communityId: t.integer().notNull(),
  engagementsAddress: t.text().notNull(),
  engagementKey: t.text().notNull(), // engagements.id
  engagementId: t.integer().notNull(),
  appealId: t.integer(), // null for the first jury
  /** WAITING_NUMBER | NUMBER_RECEIVED | ASSIGNED | CLOSED_WITHOUT_JURY */
  status: t.text().notNull(),
  /** The JuryRandomness that was asked, also after the community replaces it: `finishAssignment(requestId)` goes there. */
  randomness: t.text().notNull(),
  requestId: t.bigint().notNull(),
  price: t.bigint().notNull(), // wei of the native currency
  requestedAt: t.timestamp({ withTimezone: true }).notNull(),
  requestedAtBlock: t.bigint().notNull(),
  requestTxHash: t.text().notNull(),
  numberReceivedAt: t.timestamp({ withTimezone: true }),
  /** The time to vote starts here. */
  assignedAt: t.timestamp({ withTimezone: true }),
  assignedTxHash: t.text(),
  /** First resolution of the engagement, or resolution of the appeal. */
  resolvedAt: t.timestamp({ withTimezone: true }),
}));

/** Provider request -> juries that named it, so `NumberReceived` can find its jury without a scan. */
export const juryRequestRefs = schema.table("jury_request_refs", (t) => ({
  id: t.text().primaryKey(), // randomness:requestId
  juryIds: t.jsonb().$type<string[]>().notNull(),
}));

/** Appeal panel members and their votes (SHI-309); `appealId` is the small id, never the 2^128 selection id. */
export const appealJurors = schema.table("appeal_jurors", (t) => ({
  id: t.text().primaryKey(), // communityId:appealId:juror
  communityId: t.integer().notNull(),
  appealId: t.integer().notNull(),
  juror: t.text().notNull(),
  decision: t.text(), // null | APPROVE | REJECT | NO_VOTE
  decidedAt: t.timestamp({ withTimezone: true }),
}));

/** Who sits on each engagement or appeal panel (SHI-302): the scoring walks this list by primary key. */
export const verifierPanels = schema.table("verifier_panels", (t) => ({
  id: t.text().primaryKey(), // communityId:engagement|appeal:subjectId
  communityId: t.integer().notNull(),
  kind: t.text().notNull(),
  subjectId: t.integer().notNull(),
  jurors: t.jsonb().$type<string[]>().notNull(),
}));

/** Cumulative accuracy per (community, verifier); no decay. */
export const verifierReputation = schema.table("verifier_reputation", (t) => ({
  id: t.text().primaryKey(), // communityId:verifier
  communityId: t.integer().notNull(),
  verifier: t.text().notNull(),
  votes: t.integer().notNull(),
  matches: t.integer().notNull(),
  missed: t.integer().notNull(),
  accuracyBps: t.integer(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** What each juror was scored on each panel, so replays and flipped outcomes never count twice. */
export const verifierReputationVotes = schema.table("verifier_reputation_votes", (t) => ({
  id: t.text().primaryKey(), // communityId:engagement|appeal:subjectId:juror
  communityId: t.integer().notNull(),
  matched: t.boolean(), // null = missed
}));

export const engagementSbts = schema.table("engagement_sbts", (t) => ({
  id: t.text().primaryKey(),
  tokenId: t.integer().notNull(),
  kind: t.text().notNull(),
  communityId: t.integer().notNull(),
  subject: t.text().notNull(),
  txHash: t.text().notNull(),
  blockNumber: t.bigint().notNull(),
  issuedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Add-ons told about the community's SBTs (SHI-329). A removed add-on keeps its row. */
export const sbtAddons = schema.table("sbt_addons", (t) => ({
  id: t.text().primaryKey(), // communityId:addon
  communityId: t.integer().notNull(),
  addon: t.text().notNull(), // lowercase
  active: t.boolean().notNull(),
  /** Notices it did not process; the SBT was issued or ended anyway. */
  failedCalls: t.integer().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Each notice an add-on did not process. Notices are not sent again, so a community repairs them from this list. */
export const sbtAddonFailures = schema.table("sbt_addon_failures", (t) => ({
  id: t.text().primaryKey(), // txHash:logIndex
  communityId: t.integer().notNull(),
  addon: t.text().notNull(), // lowercase
  tokenId: t.text().notNull(),
  notice: t.text().notNull(), // issued | ended
  txHash: t.text().notNull(),
  blockNumber: t.bigint().notNull(),
  logIndex: t.integer().notNull(),
  failedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

export const valuableActions = schema.table("valuable_actions", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  actionId: t.integer().notNull(),
  titleTemplate: t.text(),
  evidenceSpecCid: t.text(),
  metadataSchemaId: t.text(),
  isActive: t.boolean().notNull(),
  // pending | active | inactive | cancelled | rejected (SHI-238); expiry is read from the registry on chain.
  status: t.text().notNull(),
  proposer: t.text(),
  createdAtBlock: t.bigint().notNull(),
  updatedAtBlock: t.bigint().notNull(),
  activatedAtBlock: t.bigint(),
  deactivatedAtBlock: t.bigint(),
  cancelledAtBlock: t.bigint(),
  rejectedAtBlock: t.bigint(),
  lastEventTxHash: t.text().notNull(),
  lastEventName: t.text().notNull(),
  createdAt: t.timestamp({ withTimezone: true }).notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

export const verifiers = schema.table("verifiers", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  verifier: t.text().notNull(),
  // Net VPT balance derived from VerifierGranted/VerifierRevoked (the token roster is canonical, SHI-135).
  power: t.bigint().notNull(),
  isBanned: t.boolean().notNull(),
  banReasonCid: t.text(),
  lastEventName: t.text().notNull(),
  lastEventTxHash: t.text().notNull(),
  lastEventBlock: t.bigint().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

export const verifierEvents = schema.table("verifier_events", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  // Null for community-wide events (SET_UPDATED).
  verifier: t.text(),
  kind: t.text().notNull(),
  amount: t.bigint(),
  oldPower: t.bigint(),
  newPower: t.bigint(),
  verifierCount: t.bigint(),
  totalPower: t.bigint(),
  reasonCid: t.text(),
  txHash: t.text().notNull(),
  logIndex: t.integer().notNull(),
  blockNumber: t.bigint().notNull(),
  occurredAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/**
 * Investor cohorts (CohortRegistry, SHI-333): one cohort is one round. `status` mirrors the contract enum
 * (OPEN | COLLECTING | ENDED | FAILED); `reservedBps` and `collectingBps` are recomputed with the contract formulas.
 */
export const cohorts = schema.table("cohorts", (t) => ({
  id: t.text().primaryKey(), // communityId:cohortId
  communityId: t.integer().notNull(),
  cohortId: t.integer().notNull(),
  /** ProjectFactory project id; 0 = the cohort collects from every sale. */
  projectId: t.bigint().notNull(),
  /** Cohort manager that created the cohort and finishes it. */
  manager: t.text(),
  shareBps: t.integer().notNull(),
  targetRoiBps: t.integer().notNull(),
  targetAmount: t.bigint().notNull(),
  minAmount: t.bigint().notNull(),
  termsHash: t.text().notNull(),
  status: t.text().notNull(),
  raised: t.bigint().notNull(),
  /** Money already delivered to the community (released tranches). */
  released: t.bigint().notNull(),
  /** Paid to investors so far. */
  recovered: t.bigint().notNull(),
  /** A milestone failed: what was not released went back to investors. */
  releasesStopped: t.boolean().notNull(),
  /** Share held against the community cap. */
  reservedBps: t.integer().notNull(),
  /** Share collected from sales now (shareBps * released / targetAmount). */
  collectingBps: t.integer().notNull(),
  investors: t.integer().notNull(),
  createdAtBlock: t.bigint().notNull(),
  updatedAtBlock: t.bigint().notNull(),
  lastEventName: t.text().notNull(),
  lastEventTxHash: t.text().notNull(),
  createdAt: t.timestamp({ withTimezone: true }).notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** One row per investment SBT minted by the round (`Invested`); `endedAt` is set when a failed round refunded it. */
export const cohortInvestments = schema.table("cohort_investments", (t) => ({
  id: t.text().primaryKey(), // communityId:tokenId
  communityId: t.integer().notNull(),
  cohortId: t.integer().notNull(),
  tokenId: t.text().notNull(),
  investor: t.text().notNull(),
  amount: t.bigint().notNull(),
  txHash: t.text().notNull(),
  blockNumber: t.bigint().notNull(),
  issuedAt: t.timestamp({ withTimezone: true }).notNull(),
  endedAt: t.timestamp({ withTimezone: true }),
}));

/** What each investor put into a cohort (its approval and objection weight) and what they withdrew. */
export const cohortInvestors = schema.table("cohort_investors", (t) => ({
  id: t.text().primaryKey(), // communityId:cohortId:investor
  communityId: t.integer().notNull(),
  cohortId: t.integer().notNull(),
  investor: t.text().notNull(),
  invested: t.bigint().notNull(),
  tokenIds: t.text().notNull(), // JSON array of decimal strings
  /** Null until the investor withdrew (failed round or refund of the unreleased part). */
  withdrawn: t.bigint(),
  withdrawnAt: t.timestamp({ withTimezone: true }),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Round terms and escrow progress (InvestmentCohortManager); the round id is the cohort id. */
export const investmentRounds = schema.table("investment_rounds", (t) => ({
  id: t.text().primaryKey(), // communityId:cohortId
  communityId: t.integer().notNull(),
  cohortId: t.integer().notNull(),
  manager: t.text().notNull(),
  termsHash: t.text().notNull(),
  /** Plain-language investment terms. */
  documentHash: t.text().notNull(),
  /** Target reached or deadline passed: anyone closes the round. */
  deadline: t.bigint().notNull(),
  /** Per milestone, in seconds. */
  objectionWindow: t.bigint().notNull(),
  tranches: t.integer().notNull(),
  trancheBps: t.text().notNull(), // JSON array; tranche 0 is released at close
  /** Jury captured at creation; null for a one-tranche round. */
  arbitrator: t.text(),
  releasedTranches: t.integer().notNull(),
  releasedTotal: t.bigint().notNull(),
  withdrawnTotal: t.bigint().notNull(),
  refundOpen: t.boolean().notNull(),
  /** Seconds earlier milestones spent in review; later due dates move out by it. */
  dueDateShift: t.bigint().notNull(),
  /** Safe the last tranche went to. */
  treasury: t.text(),
  createdAt: t.timestamp({ withTimezone: true }).notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/**
 * One row per milestone (tranche k >= 1). `status` mirrors the contract enum:
 * NONE | SUBMITTED | OBJECTED | DISPUTED | MET | NOT_MET | LATE.
 */
export const roundMilestones = schema.table("round_milestones", (t) => ({
  id: t.text().primaryKey(), // communityId:cohortId:tranche
  communityId: t.integer().notNull(),
  cohortId: t.integer().notNull(),
  tranche: t.integer().notNull(),
  milestoneHash: t.text().notNull(),
  dueDate: t.bigint().notNull(),
  status: t.text().notNull(),
  evidenceHash: t.text(),
  windowEnd: t.bigint(),
  objectedWeight: t.bigint().notNull(),
  objectors: t.integer().notNull(),
  /** Unix time the cohort majority objected; the jury must be requested within ARBITRATION_REQUEST_PERIOD. */
  objectedAt: t.bigint(),
  /** Unix time it went to the jury; the jury must rule within ARBITRATION_TIMEOUT. */
  disputedAt: t.bigint(),
  disputeId: t.bigint(),
  /** Jury ruling: 1 community, 2 investors, anything else the community. */
  ruling: t.bigint(),
  /** The tranche this milestone released. */
  releasedAmount: t.bigint(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

export const milestoneObjections = schema.table("milestone_objections", (t) => ({
  id: t.text().primaryKey(), // communityId:cohortId:tranche:investor
  communityId: t.integer().notNull(),
  cohortId: t.integer().notNull(),
  tranche: t.integer().notNull(),
  investor: t.text().notNull(),
  weight: t.bigint().notNull(),
  at: t.timestamp({ withTimezone: true }).notNull(),
}));

/** ERC-792 disputes of milestones, so `Ruling` (arbitrator, disputeId) finds its milestone. */
export const roundDisputes = schema.table("round_disputes", (t) => ({
  id: t.text().primaryKey(), // communityId:arbitrator:disputeId
  communityId: t.integer().notNull(),
  cohortId: t.integer().notNull(),
  tranche: t.integer(),
  arbitrator: t.text().notNull(),
  disputeId: t.bigint().notNull(),
  ruling: t.bigint(),
  requestedAt: t.timestamp({ withTimezone: true }).notNull(),
  ruledAt: t.timestamp({ withTimezone: true }),
}));

/** The addresses CohortRegistry trusts (router, cohort manager, investor approval) and the round jury. */
export const cohortConfig = schema.table("cohort_config", (t) => ({
  communityId: t.integer().primaryKey(),
  revenueRouter: t.text(),
  cohortManager: t.text(),
  investorApproval: t.text(),
  arbitrator: t.text(),
  arbitratorExtraData: t.text(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** InvestorApproval contracts announced by CohortRegistry or the Marketplace: their events are accepted only from here. */
export const investorApprovalContracts = schema.table("investor_approval_contracts", (t) => ({
  address: t.text().primaryKey(), // lowercase
  communityId: t.integer().notNull(),
}));

/** Investor approval of one exact replacement address, per cohort (`Approved` adds the investor's new weight). */
export const investorApprovals = schema.table("investor_approvals", (t) => ({
  id: t.text().primaryKey(), // communityId:kind:target:cohortId
  communityId: t.integer().notNull(),
  cohortId: t.integer().notNull(),
  /** 1 = revenue router, 2 = cohort manager. */
  kind: t.integer().notNull(),
  target: t.text().notNull(),
  weight: t.bigint().notNull(),
  approvers: t.integer().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Objection windows opened on InvestorApproval (a proposed Marketplace currency). */
export const investorObjectionWindows = schema.table("investor_objection_windows", (t) => ({
  id: t.text().primaryKey(), // communityId:key
  communityId: t.integer().notNull(),
  key: t.text().notNull(),
  endsAt: t.bigint().notNull(),
  openedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Objections per window and cohort: a majority of any one owed cohort blocks. */
export const investorObjections = schema.table("investor_objections", (t) => ({
  id: t.text().primaryKey(), // communityId:key:cohortId
  communityId: t.integer().notNull(),
  key: t.text().notNull(),
  cohortId: t.integer().notNull(),
  weight: t.bigint().notNull(),
  objectors: t.integer().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Current TreasuryAdapter policy per (kind, target); the last PolicyUpdated wins. */
export const treasuryPolicies = schema.table("treasury_policies", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  kind: t.text().notNull(),
  target: t.text().notNull(),
  value: t.bigint().notNull(),
  updatedAtBlock: t.bigint().notNull(),
  txHash: t.text().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Community treasury Safe (SHI-247): custody facts. The Manager also reads them on chain; this table is the history-friendly mirror. */
export const treasurySafe = schema.table("treasury_safe", (t) => ({
  communityId: t.integer().primaryKey(),
  safe: t.text(),
  guard: t.text(),
  moduleGuard: t.text(),
  /** The community's TreasuryPolicyGuard (from `TreasuryAdapter.GuardSet`); guard events are only accepted from it. */
  policyGuard: t.text(),
  timelock: t.text(),
  owners: t.text().notNull(), // JSON array of lowercase addresses
  threshold: t.bigint().notNull(),
  guardInstalled: t.boolean().notNull(),
  modules: t.text().notNull(), // JSON array of lowercase addresses
  updatedAtBlock: t.bigint().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Append-only policy history: adapter PolicyUpdated/GuardSet, guard AllowedModuleSet/TimelockBound, Safe custody changes. */
export const treasuryPolicyEvents = schema.table("treasury_policy_event", (t) => ({
  id: t.text().primaryKey(), // txHash:logIndex
  communityId: t.integer().notNull(),
  source: t.text().notNull(), // adapter | guard | safe
  kind: t.text().notNull(),
  target: t.text(),
  value: t.text(), // decimal text; the meaning depends on kind
  txHash: t.text().notNull(),
  blockNumber: t.bigint().notNull(),
  logIndex: t.integer().notNull(),
  at: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Money that left the Safe. `windowCap` is null when no limit applies to the token (limits are OFF by default). */
export const treasurySpends = schema.table("treasury_spend", (t) => ({
  id: t.text().primaryKey(), // txHash:token:amount for token movements; txHash:execution:logIndex for Safe executions
  communityId: t.integer().notNull(),
  kind: t.text().notNull(), // limited | token_transfer | execution
  token: t.text(),
  amount: t.bigint(),
  windowSpent: t.bigint(),
  windowCap: t.bigint(),
  txHash: t.text().notNull(),
  blockNumber: t.bigint().notNull(),
  logIndex: t.integer().notNull(),
  at: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Money that reached the Safe: released round tranches, revenue share and plain token transfers. */
export const treasuryInflows = schema.table("treasury_inflow", (t) => ({
  id: t.text().primaryKey(), // txHash:token:to:amount[:n], one row per movement (n counts equal movements in one tx)
  communityId: t.integer().notNull(),
  kind: t.text().notNull(), // tranche_release | revenue_share | token_transfer | native
  token: t.text(),
  amount: t.bigint().notNull(),
  from: t.text(),
  to: t.text().notNull(),
  txHash: t.text().notNull(),
  blockNumber: t.bigint().notNull(),
  logIndex: t.integer().notNull(), // the transfer's log when there is one, else the cause's
  /** Log of the protocol event that explains the movement; null while it is only a plain transfer. */
  causeLogIndex: t.integer(),
  at: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Which community a Safe address belongs to: a primary-key lookup for transfers of tokens that name no community. */
export const treasurySafeAddresses = schema.table("treasury_safe_address", (t) => ({
  safe: t.text().primaryKey(), // lowercase
  communityId: t.integer().notNull(),
}));

/** Guard admin operations (announce, then execute after the delay or cancel). */
export const treasuryAdminOps = schema.table("treasury_admin_op", (t) => ({
  id: t.text().primaryKey(), // communityId:opHash
  communityId: t.integer().notNull(),
  opHash: t.text().notNull(),
  status: t.text().notNull(), // announced | executed | cancelled
  eta: t.bigint().notNull(),
  announcedAt: t.timestamp({ withTimezone: true }).notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
  updatedAtBlock: t.bigint().notNull(),
  updatedLogIndex: t.integer().notNull(),
  updatedTxHash: t.text().notNull(),
}));

/** Guardian pause: current state per community. `pausedUntil` is the on-chain expiry; history is in treasury_policy_event. */
export const treasuryPauses = schema.table("treasury_pause", (t) => ({
  communityId: t.integer().primaryKey(),
  paused: t.boolean().notNull(),
  pausedUntil: t.bigint().notNull(),
  by: t.text().notNull(),
  updatedAtBlock: t.bigint().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** One row per RevenueRouter allocation/distribution event. */
export const revenueEvents = schema.table("revenue_events", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  kind: t.text().notNull(),
  token: t.text().notNull(),
  amount: t.bigint().notNull(),
  /** `positions`: the index after the allocation; `project`: the project id of the sale. */
  extra: t.bigint(),
  txHash: t.text().notNull(),
  blockNumber: t.bigint().notNull(),
  at: t.timestamp({ withTimezone: true }).notNull(),
}));

export const revenueTokens = schema.table("revenue_tokens", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  token: t.text().notNull(),
  supported: t.boolean().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

export const revenueConfig = schema.table("revenue_config", (t) => ({
  communityId: t.integer().primaryKey(),
  treasury: t.text(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Housing units (HousingManager); the on-chain unit owns metadata and capacity. */
export const housingUnits = schema.table("housing_units", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  unitId: t.bigint().notNull(),
  owner: t.text().notNull(),
  basePrice: t.bigint().notNull(),
  active: t.boolean().notNull(),
  stakedBacking: t.bigint().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Housing reservations created through the Marketplace. */
export const housingReservations = schema.table("housing_reservations", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  reservationId: t.bigint().notNull(),
  unitId: t.bigint().notNull(),
  orderId: t.bigint().notNull(),
  guest: t.text().notNull(),
  checkInDate: t.bigint().notNull(),
  checkOutDate: t.bigint().notNull(),
  status: t.text().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Store catalog offers (StoreCatalog): the community sells, so there is no seller; stock comes from a provider. */
export const storeOffers = schema.table("store_offers", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  offerId: t.bigint().notNull(),
  /** Position role (bytes32) that delivers the offer; "0x00..00" when delivery needs no role. */
  deliveryRole: t.text().notNull(),
  /** 0 = counted units, 1 = unlimited (services), 2 = availability lives in a stock provider (e.g. housing). */
  stockType: t.integer().notNull(),
  provider: t.text().notNull(),
  productId: t.bigint().notNull(),
  /** ProjectFactory project the sales count for (0 = none); cohorts of that project collect from them. */
  projectId: t.bigint().notNull(),
  /** Price currency as set on the offer; the zero address means the investment currency. */
  currency: t.text().notNull(),
  active: t.boolean().notNull(),
  basePrice: t.bigint(),
  /** Last `StockUpdated`; null until the catalog reports it. */
  stock: t.bigint(),
  createdAtBlock: t.bigint().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Marketplace orders with their escrow lifecycle status. */
export const marketplaceOrders = schema.table("marketplace_orders", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  orderId: t.bigint().notNull(),
  offerId: t.bigint().notNull(),
  buyer: t.text().notNull(),
  amount: t.bigint().notNull(),
  /** ERC-20 the order was paid in (the offer currency, or the investment currency when the offer has none). */
  currency: t.text().notNull(),
  /** escrowed | fulfilled | disputed | settled | refunded | cancelled (`disputed` = held for a claim). */
  status: t.text().notNull(),
  /** Anyone may refund an undelivered order to its buyer after this timestamp (0 = the stock provider owns cancellation). */
  deliverBy: t.bigint(),
  deliveredBy: t.text(),
  /** Set when the order closed partially or fully refunded: the part returned to the buyer / routed to the community. */
  refundAmount: t.bigint(),
  routedAmount: t.bigint(),
  createdAt: t.timestamp({ withTimezone: true }).notNull(),
  fulfilledAt: t.timestamp({ withTimezone: true }),
  settledAt: t.timestamp({ withTimezone: true }),
  txHash: t.text().notNull(),
}));

/** Currencies the community store accepts besides the investment currency (SHI-331). */
export const marketplaceCurrencies = schema.table("marketplace_currencies", (t) => ({
  id: t.text().primaryKey(), // communityId:currency
  communityId: t.integer().notNull(),
  currency: t.text().notNull(),
  /** pending (investor objection window) | accepted | removed */
  status: t.text().notNull(),
  objectionKey: t.text(),
  objectionEndsAt: t.bigint(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Marketplace wiring: its investment currency (always accepted), router and investor approval. */
export const marketplaceConfig = schema.table("marketplace_config", (t) => ({
  communityId: t.integer().primaryKey(),
  marketplace: t.text().notNull(),
  investmentCurrency: t.text().notNull(),
  revenueRouter: t.text(),
  investorApproval: t.text(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Buyer claims on delivered orders (CommerceDisputes): one row per order, the latest claim wins. */
export const orderClaims = schema.table("order_claims", (t) => ({
  id: t.text().primaryKey(), // communityId:orderId
  communityId: t.integer().notNull(),
  orderId: t.bigint().notNull(),
  buyer: t.text().notNull(),
  amount: t.bigint().notNull(),
  evidenceUri: t.text().notNull(),
  /** open | offered | at_jury | closed */
  status: t.text().notNull(),
  offer: t.bigint(),
  representative: t.text(),
  answerBy: t.bigint(),
  /** ClaimEnd: 0 accepted, 1 offer accepted, 2 community silent, 3 buyer silent, 4 jury. */
  closedHow: t.integer(),
  closedRefund: t.bigint(),
  closedBy: t.text(),
  openedAt: t.timestamp({ withTimezone: true }).notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Position sanctions (PositionSanctions): a suspended position stops earning until it is lifted. */
export const positionSuspensions = schema.table("position_suspensions", (t) => ({
  id: t.text().primaryKey(), // communityId:positionTokenId
  communityId: t.integer().notNull(),
  positionTokenId: t.bigint().notNull(),
  suspended: t.boolean().notNull(),
  by: t.text(),
  reason: t.text(),
  updatedAtBlock: t.bigint().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** SBT requirements (SBTPermissions) per target and selector: which SBT kind and id a caller must hold. */
export const sbtRequirements = schema.table("sbt_requirements", (t) => ({
  id: t.text().primaryKey(), // communityId:target:selector
  communityId: t.integer().notNull(),
  target: t.text().notNull(),
  selector: t.text().notNull(),
  kind: t.integer().notNull(),
  requirementId: t.text().notNull(),
  updatedAtBlock: t.bigint().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Project shells created through ProjectFactory. */
export const projects = schema.table("projects", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  projectId: t.bigint().notNull(),
  creator: t.text().notNull(),
  cid: t.text().notNull(),
  token1155: t.text().notNull(),
  /** `ProjectDetailsSet` (SHI-287); null until the details event is seen. */
  status: t.text(),
  goal: t.bigint(),
  links: t.text(), // JSON array
  txHash: t.text().notNull(),
  blockNumber: t.bigint().notNull(),
  createdAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** CommerceDisputes disputes (marketplace orders and housing reservations) with jury progress. */
export const commerceDisputes = schema.table("commerce_disputes", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  disputeId: t.bigint().notNull(),
  disputeType: t.text().notNull(),
  relatedId: t.bigint().notNull(),
  buyer: t.text().notNull(),
  seller: t.text().notNull(),
  amount: t.bigint().notNull(),
  status: t.text().notNull(),
  outcome: t.text().notNull(),
  /** ERC-792 arbitrator and its own dispute id, set by `DisputeRequest` (SHI-295). Appeals live in the external court. */
  arbitrator: t.text(),
  arbitratorDisputeId: t.bigint(),
  /** Last `Ruling`: 0 refused to rule (offer refund policy applies), 1 buyer refunded, 2 community settled. */
  ruling: t.bigint(), // raw ERC-792 ruling (uint256); the economic outcome is `outcome`
  templateId: t.bigint(),
  openedAt: t.timestamp({ withTimezone: true }).notNull(),
  resolvedAt: t.timestamp({ withTimezone: true }),
}));

/** Arbitrator dispute id -> commerce dispute, so `Ruling` can find its row without a scan. */
export const disputeArbitrations = schema.table("dispute_arbitrations", (t) => ({
  id: t.text().primaryKey(), // communityId:arbitrator:arbitratorDisputeId
  communityId: t.integer().notNull(),
  disputeId: t.bigint().notNull(),
  arbitrator: t.text().notNull(),
}));

/** ERC-1497 evidence and meta-evidence, append-only. `disputeId` is null for meta-evidence (a template). */
export const disputeEvidence = schema.table("dispute_evidence", (t) => ({
  id: t.text().primaryKey(), // txHash:logIndex
  communityId: t.integer().notNull(),
  kind: t.text().notNull(), // evidence | meta_evidence
  evidenceGroupId: t.bigint().notNull(),
  party: t.text(),
  uri: t.text().notNull(),
  txHash: t.text().notNull(),
  at: t.timestamp({ withTimezone: true }).notNull(),
}));

export const jurorAssignments = schema.table("juror_assignments", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  engagementId: t.integer().notNull(),
  juror: t.text().notNull(),
  weight: t.bigint(),
  decision: t.text(),
  decidedAt: t.timestamp({ withTimezone: true }),
}));

/** VerifierManager juror selections (SHI-106): one row per (community, engagement); the latest selection wins. */
export const jurorSelections = schema.table("juror_selections", (t) => ({
  id: t.text().primaryKey(), // communityId:engagementId
  communityId: t.integer().notNull(),
  engagementId: t.integer().notNull(),
  seed: t.text().notNull(), // uint256 as decimal text
  weighted: t.boolean().notNull(),
  jurorCount: t.integer().notNull(),
  totalPower: t.bigint().notNull(),
  selectedAtBlock: t.bigint().notNull(),
  selectedTxHash: t.text().notNull(),
  selectedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** VerifierManager.FraudReported (SHI-106): one row per report; offenders is a JSON array of lowercase addresses. */
export const fraudReports = schema.table("fraud_reports", (t) => ({
  id: t.text().primaryKey(), // txHash:logIndex
  communityId: t.integer().notNull(),
  engagementId: t.integer().notNull(),
  offenders: t.text().notNull(),
  evidenceCid: t.text().notNull(),
  reportedAtBlock: t.bigint().notNull(),
  txHash: t.text().notNull(),
  logIndex: t.integer().notNull(),
  reportedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** VerifierElection elections (SHI-216/225): one row per (community, electionId). */
export const verifierElections = schema.table("verifier_elections", (t) => ({
  id: t.text().primaryKey(), // communityId:electionId
  communityId: t.integer().notNull(),
  electionId: t.bigint().notNull(),
  seats: t.integer().notNull(),
  applyEnd: t.bigint().notNull(), // unix seconds
  voteEnd: t.bigint().notNull(),
  snapshot: t.bigint().notNull(), // membership votes timepoint
  metadataCid: t.text().notNull(),
  finalized: t.boolean().notNull(),
  winners: t.text().notNull(), // JSON array of lowercase addresses
  createdAtBlock: t.bigint().notNull(),
  createdTxHash: t.text().notNull(),
  createdAt: t.timestamp({ withTimezone: true }).notNull(),
  updatedAtBlock: t.bigint().notNull(),
}));

export const electionCandidates = schema.table("election_candidates", (t) => ({
  id: t.text().primaryKey(), // communityId:electionId:candidate
  communityId: t.integer().notNull(),
  electionId: t.bigint().notNull(),
  candidate: t.text().notNull(),
  platformCid: t.text().notNull(),
  tally: t.bigint().notNull(),
  appliedAt: t.timestamp({ withTimezone: true }).notNull(),
  updatedAtBlock: t.bigint().notNull(),
}));

export const electionVotes = schema.table("election_votes", (t) => ({
  id: t.text().primaryKey(), // communityId:electionId:voter
  communityId: t.integer().notNull(),
  electionId: t.bigint().notNull(),
  voter: t.text().notNull(),
  candidate: t.text().notNull(),
  weight: t.bigint().notNull(),
  castAt: t.timestamp({ withTimezone: true }).notNull(),
  txHash: t.text().notNull(),
}));

export const emitterMappingWindows = schema.table("emitter_mapping_windows", (t) => ({
  id: t.text().primaryKey(),
  chainId: t.integer().notNull(),
  emitterAddress: t.text().notNull(),
  communityId: t.integer().notNull(),
  moduleKey: t.text().notNull(),
  activeFromBlock: t.bigint().notNull(),
  activeFromLogIndex: t.integer().notNull(),
  activeToBlock: t.bigint(),
  activeToLogIndex: t.integer(),
  discoveredAt: t.timestamp({ withTimezone: true }).notNull(),
  closedAt: t.timestamp({ withTimezone: true }),
  /** How the registration counts (SHI-359): `proven` by state of that community, `kept` (proves nothing), null before. */
  proof: t.text(),
}));

export const emitterMappingActive = schema.table("emitter_mapping_active", (t) => ({
  emitterAddress: t.text().primaryKey(),
  chainId: t.integer().notNull(),
  communityId: t.integer().notNull(),
  moduleKey: t.text().notNull(),
  activeFromBlock: t.bigint().notNull(),
  activeFromLogIndex: t.integer().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

export const unmappedEmitterAlerts = schema.table("unmapped_emitter_alerts", (t) => ({
  id: t.text().primaryKey(),
  chainId: t.integer().notNull(),
  emitterAddress: t.text().notNull(),
  moduleKeyHint: t.text(),
  eventName: t.text().notNull(),
  blockNumber: t.bigint().notNull(),
  txHash: t.text().notNull(),
  logIndex: t.integer().notNull(),
  observedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Community membership (SHI-211): one row per (community, wallet) for the community-member course. */
export const communityMembers = schema.table("community_members", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  account: t.text().notNull(),
  status: t.text().notNull(), // requested | member | revoked
  appId: t.bigint(),
  tokenId: t.bigint(),
  updatedAtBlock: t.bigint().notNull(),
  lastEventTxHash: t.text().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** CredentialManager courses (SHI-103): one row per (community, course). */
export const credentialCourses = schema.table("credential_courses", (t) => ({
  id: t.text().primaryKey(), // communityId:courseId
  communityId: t.integer().notNull(),
  courseId: t.text().notNull(), // bytes32, lowercase
  verifier: t.text().notNull(),
  active: t.boolean().notNull(),
  updatedAtBlock: t.bigint().notNull(),
  lastEventTxHash: t.text().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Issued CREDENTIAL SBTs (SHI-103): one row per (community, tokenId); revocation keeps the row. */
export const credentials = schema.table("credentials", (t) => ({
  id: t.text().primaryKey(), // communityId:tokenId
  communityId: t.integer().notNull(),
  tokenId: t.bigint().notNull(),
  appId: t.bigint().notNull(),
  courseId: t.text().notNull(),
  holder: t.text().notNull(),
  status: t.text().notNull(), // issued | revoked
  issuedAt: t.timestamp({ withTimezone: true }).notNull(),
  issuedTxHash: t.text().notNull(),
  issuedBlock: t.bigint().notNull(),
  revokedAt: t.timestamp({ withTimezone: true }),
  revokedTxHash: t.text(),
  revocationReason: t.text(),
  updatedAtBlock: t.bigint().notNull(),
}));

/** PositionManager position types (SHI-104): one row per (community, roleTypeId). */
export const positionTypes = schema.table("position_types", (t) => ({
  id: t.text().primaryKey(), // communityId:roleTypeId
  communityId: t.integer().notNull(),
  roleTypeId: t.text().notNull(), // bytes32, lowercase
  points: t.integer().notNull(),
  membershipGrant: t.bigint().notNull(), // MembershipToken minted to the holder on assignment (0 = none)
  active: t.boolean().notNull(),
  updatedAtBlock: t.bigint().notNull(),
  lastEventTxHash: t.text().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Position applications (SHI-104; the apply/review UI is SHI-217): one row per (community, appId). */
export const positionApplications = schema.table("position_applications", (t) => ({
  id: t.text().primaryKey(), // communityId:appId
  communityId: t.integer().notNull(),
  appId: t.bigint().notNull(),
  applicant: t.text().notNull(),
  roleTypeId: t.text().notNull(),
  status: t.text().notNull(), // pending | approved | rejected | withdrawn
  positionTokenId: t.bigint(),
  appliedAt: t.timestamp({ withTimezone: true }).notNull(),
  updatedAtBlock: t.bigint().notNull(),
  lastEventTxHash: t.text().notNull(),
}));

/** CredentialManager applications (SHI-217): one row per (community, appId); pending until CredentialIssued carries the same appId. */
export const credentialApplications = schema.table("credential_applications", (t) => ({
  id: t.text().primaryKey(), // communityId:appId
  communityId: t.integer().notNull(),
  appId: t.bigint().notNull(),
  applicant: t.text().notNull(),
  courseId: t.text().notNull(),
  status: t.text().notNull(), // pending | approved | rejected | withdrawn
  tokenId: t.bigint(),
  appliedAt: t.timestamp({ withTimezone: true }).notNull(),
  updatedAtBlock: t.bigint().notNull(),
  lastEventTxHash: t.text().notNull(),
}));

/** POSITION SBTs (SHI-104): one row per (community, positionTokenId); a SUCCESS close links the derived ROLE token. */
export const positions = schema.table("positions", (t) => ({
  id: t.text().primaryKey(), // communityId:positionTokenId
  communityId: t.integer().notNull(),
  positionTokenId: t.bigint().notNull(),
  appId: t.bigint().notNull(), // 0 = appointed directly, no application
  holder: t.text().notNull(),
  roleTypeId: t.text(), // null when the application was not indexed
  status: t.text().notNull(), // assigned | closed
  outcome: t.text(), // SUCCESS | NEUTRAL | NEGATIVE
  roleTokenId: t.bigint(),
  assignedAt: t.timestamp({ withTimezone: true }).notNull(),
  assignedTxHash: t.text().notNull(),
  closedAt: t.timestamp({ withTimezone: true }),
  closedTxHash: t.text(),
  updatedAtBlock: t.bigint().notNull(),
}));

/** MembershipInvites invitations (SHI-211): one row per (community, invitee), latest invitation wins. */
export const membershipInvites = schema.table("membership_invites", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  invitee: t.text().notNull(),
  inviter: t.text().notNull(),
  status: t.text().notNull(), // open | accepted | cancelled
  expiresAt: t.bigint().notNull(),
  tokenId: t.bigint(),
  updatedAtBlock: t.bigint().notNull(),
  lastEventTxHash: t.text().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Role assignments (SHI-212): AccessManager roles and CommunityRegistry community roles per community. */
export const communityRoles = schema.table("community_roles", (t) => ({
  id: t.text().primaryKey(),
  communityId: t.integer().notNull(),
  source: t.text().notNull(), // access | community
  roleKey: t.text().notNull(),
  account: t.text().notNull(),
  active: t.boolean().notNull(),
  delay: t.integer().notNull(),
  updatedAtBlock: t.bigint().notNull(),
  lastEventTxHash: t.text().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

export const paramChanges = schema.table("param_changes", (t) => ({
  id: t.text().primaryKey(), // txHash:logIndex
  communityId: t.integer().notNull(),
  paramKey: t.text().notNull(), // bytes32 key, lowercase hex
  kind: t.text().notNull(), // uint | bool | addressArray
  value: t.text().notNull(),
  blockNumber: t.bigint().notNull(),
  txHash: t.text().notNull(),
  timestamp: t.timestamp({ withTimezone: true }).notNull(),
}));

export const voteDelegations = schema.table("vote_delegations", (t) => ({
  id: t.text().primaryKey(), // communityId:delegator
  communityId: t.integer().notNull(),
  delegator: t.text().notNull(),
  delegatee: t.text().notNull(),
  updatedAtBlock: t.bigint().notNull(),
  lastEventTxHash: t.text().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

export const delegateVotes = schema.table("delegate_votes", (t) => ({
  id: t.text().primaryKey(), // communityId:delegate
  communityId: t.integer().notNull(),
  delegate: t.text().notNull(),
  votes: t.bigint().notNull(),
  updatedAtBlock: t.bigint().notNull(),
  lastEventTxHash: t.text().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/**
 * WorkOffers offers (SHI-337), one row per offer of each module the community ever registered. `status` mirrors the
 * contract enum: OPEN | TAKEN | DELIVERED | REVIEW | REJECTED | DISPUTED | RULED_WORKER | RULED_FUNDER | PAID | REFUNDED.
 * It is what the events say: a deadline that passed does not change it. `*Period` are seconds; `deadline`, `reviewEnds`
 * and `disputedAt` are unix seconds.
 */
export const workOffers = schema.table("work_offers", (t) => ({
  id: t.text().primaryKey(), // moduleAddress:offerId
  communityId: t.integer().notNull(),
  moduleAddress: t.text().notNull(),
  offerId: t.bigint().notNull(),
  status: t.text().notNull(),
  // Terms, fixed when published
  funder: t.text().notNull(),
  fromTreasury: t.boolean().notNull(),
  actionTypeId: t.bigint().notNull(),
  currency: t.text().notNull(),
  amount: t.bigint().notNull(),
  deliveryPeriod: t.bigint().notNull(),
  reviewPeriod: t.bigint().notNull(),
  engagementsAddress: t.text().notNull(),
  arbitrator: t.text().notNull(),
  arbitratorExtraData: t.text().notNull(),
  descriptionUri: t.text().notNull(),
  /** The only one who can take it; null = any member. */
  chosenWorker: t.text(),
  // Current taking; cleared when the offer opens again
  worker: t.text(),
  deadline: t.bigint(),
  /** Only an engagement above this id can be delivered; null when it could not be read. */
  engagementsBefore: t.bigint(),
  engagementId: t.bigint(),
  juryApproved: t.boolean(),
  /** Until when the side that lost (the funder if approved, the worker if rejected) can go to the arbitrator. */
  reviewEnds: t.bigint(),
  disputeId: t.bigint(), // at the arbitrator
  disputedBy: t.text(),
  disputedAt: t.bigint(),
  /** Raw ERC-792 answer: 1 worker, 2 funder, anything else leaves the jury's decision. */
  ruling: t.bigint(),
  ruledForWorker: t.boolean(),
  closedHow: t.text(), // ACCEPTED | SILENCE | RULING | ARBITRATOR_SILENT | CANCELLED
  closedBy: t.text(),
  paidTo: t.text(),
  paidAmount: t.bigint(),
  closedTxHash: t.text(),
  closedAt: t.timestamp({ withTimezone: true }),
  /** JSON array of { account, reason: GAVE_BACK | MISSED_DEADLINE | REJECTED, at }. */
  cannotTakeAgain: t.text().notNull(),
  publishedTxHash: t.text().notNull(),
  publishedAtBlock: t.bigint().notNull(),
  publishedAt: t.timestamp({ withTimezone: true }).notNull(),
  updatedAtBlock: t.bigint().notNull(),
  updatedAt: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Append-only history of work offers. `status` is the offer's after the event; `worker`, who it was about. */
export const workOfferEvents = schema.table("work_offer_events", (t) => ({
  id: t.text().primaryKey(), // txHash:logIndex
  offerKey: t.text().notNull(), // work_offers.id
  communityId: t.integer().notNull(),
  moduleAddress: t.text().notNull(),
  offerId: t.bigint().notNull(),
  /** published | worker_chosen | taken | given_back | reopened | delivered | review_started | disputed | evidence | ruled | closed */
  kind: t.text().notNull(),
  status: t.text().notNull(),
  by: t.text().notNull(),
  worker: t.text(),
  deadline: t.bigint(), // taken: to deliver; review_started: to go to the arbitrator
  engagementId: t.bigint(),
  approved: t.boolean(),
  disputeId: t.bigint(),
  ruling: t.bigint(),
  forWorker: t.boolean(),
  closedHow: t.text(),
  paidTo: t.text(),
  amount: t.bigint(),
  uri: t.text(), // published: description; evidence: evidence
  txHash: t.text().notNull(),
  blockNumber: t.bigint().notNull(),
  logIndex: t.integer().notNull(),
  at: t.timestamp({ withTimezone: true }).notNull(),
}));

/** Arbitrator dispute -> offer, so `Ruling` can find its offer without a scan. */
export const workOfferDisputes = schema.table("work_offer_disputes", (t) => ({
  id: t.text().primaryKey(), // moduleAddress:arbitrator:disputeId
  offerId: t.bigint().notNull(),
}));

export const schemaTables = {
  communities,
  requests,
  comments,
  drafts,
  draftVersions,
  draftReviews,
  proposals,
  proposalVotes,
  engagements,
  engagementAppeals,
  juryRequests,
  juryRequestRefs,
  appealJurors,
  verifierPanels,
  verifierReputation,
  verifierReputationVotes,
  valuableActions,
  cohorts,
  cohortInvestments,
  treasuryPolicies,
  revenueEvents,
  revenueTokens,
  revenueConfig,
  communityMembers,
  positionTypes,
  positionApplications,
  positions,
  credentialCourses,
  credentials,
  credentialApplications,
  communityRoles,
  paramChanges,
  voteDelegations,
  delegateVotes,
  membershipInvites,
  housingUnits,
  housingReservations,
  storeOffers,
  marketplaceOrders,
  orderClaims,
  positionSuspensions,
  sbtRequirements,
  projects,
  commerceDisputes,
  jurorAssignments,
  verifierElections,
  electionCandidates,
  electionVotes,
  jurorSelections,
  fraudReports,
  verifiers,
  verifierEvents,
  emitterMappingWindows,
  emitterMappingActive,
  unmappedEmitterAlerts,
  workOffers,
  workOfferEvents,
  workOfferDisputes,
};

export default schemaTables;
