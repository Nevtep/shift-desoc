<!-- Status: PROPOSED 2026-12-13. Planning artifact only: nothing here is created in Linear yet and no code was changed. The owner reviews it item by item. Input: odd/audits/2026-12-docs-vs-implementation-gap-audit.md (141 findings + Part 2). -->

# Gap audit triage and execution plan (2026-12)

Objective: turn the 141 docs-vs-implementation findings into (a) a decision register, (b) a per-finding disposition, (c) a set of vertical Linear issues, (d) one execution plan with the fewest Base Sepolia redeploys, (e) the few decisions still open for the owner.

Method: every finding is a claim. Rows marked `confirmed-in-code` were re-read in the code on `ia/develop` (0a4358d) while writing this file; rows marked `not-rechecked` come straight from the audit (static analysis, no tests run). Nothing was executed on-chain. ECO-04/05/06 and V03 are TEST-FIRST: a Foundry (or indexer) test decides whether they are bugs.

Conventions: risk `H` = contracts, money or ABI (needs an independent verifier and its own commit), `M` = Manager/indexer behavior or contract logic with no money/ABI effect, `L` = docs/UI copy. Issue codes `I01..I24` are the proposed Linear issues of section 3 (not yet created).

## 1. Decision register (owner, 2026-12-13)

- **S1 Commerce.** The Marketplace is the community's own storefront, not a third-party marketplace. No random sellers, no seller commission. Offers are created by governance (a proposal) or directly by the admin in Admin-managed mode; today `createOffer` is unrestricted and the seller picks any `stablecoin` address (defect). One payment token per marketplace: the community token. Every sale goes entirely to the RevenueRouter waterfall (workers by position points = salaries, treasury for operations, investors by cohort). The "seller" is only an operational role (who fulfills/settles), not the payee. Remove the fallback that pays the seller directly.
- **S2 Token.** The community token is ALWAYS backed 1:1 by a stablecoin (USDC on Base); remove the unbacked mode (added by SHI-186 for LogOS, which is out of scope). Decimals must equal the backing token's decimals (`CommunityToken.mint` is 1:1 in raw units, no `decimals()` override: 18 vs 6 mismatch; confirm with a Foundry test, then fix). Reserve invariant: USDC balance >= totalSupply at all times, with a Foundry invariant test. Entry for outsiders: one function that mints and pays an offer atomically (one approval, one call). A community token redeems 1:1 into USDC; the redemption fee from ParamController goes to the treasury.
- **S3 Investment.** Investors cannot withdraw. Invested USDC enters as treasury surplus (`depositToTreasury`, nothing minted) and the community spends it with `withdrawFromTreasury` (only the surplus above `totalSupply` can leave), destination = community Safe / TreasuryAdapter path (Linear SHI-244..248). The investment SBT records a proportional `weight` (TokenData.weight + CohortRegistry); the investor recovers capital from the revenue waterfall as sales happen; risk is total and must be stated plainly in cohort terms and docs (docs say "guaranteed Target ROI": reword). The offer field `cohortTag` is stored but never read: it must be used so a tagged offer directs the investor-pool share to that cohort (recommended semantics: tagged revenue still goes through the community waterfall; the investor-pool portion goes to the tagged cohort first, spillover to the others after it recovers). The investment SBT gives no membership/community tokens by default (optional per cohort, decide). Investor entry (deposit + SBT) does not exist today (ECO-08): include it. "Put money for a while and get it back" is SeedCapital: OUT of scope.
- **S4 Housing.** Units are created by governance (`createUnit` is already restricted); the unit owner is the community. Reservations are paid in community tokens through the Marketplace, so Housing moves no stablecoin directly. Remove `stakeForUnit`/`unstakeFromUnit` and the `stablecoin` field. Investing in a house goes through the same cohort flow as any project. A timeshare-style fractional token is OUT of scope. Guest cancellation (SHI-226) exists on-chain; the Manager lacks the cancel button.
- **S5 Authority.** Governance holds every restricted function. No permanent all-powerful admin next to the timelock (violates the staged lifecycle). Specific restricted functions may have a delegated role to a person, using roles the contracts already require (`access-matrix.json`, role surface in the Manager); no new sub-roles. Manager write surfaces: Admin-managed = direct call when the wallet can call; Governance-managed = the same action creates a proposal; disabled with a reason otherwise. Fix the Appendix F/G inconsistencies.
- **S6 Batching.** Do NOT add a generic `execute` to CommunityRegistry (msg.sender-based gates such as `isMember` and AccessManager roles would see the registry). Use purpose-built atomic functions for token flows (mint+purchase), EIP-5792 wallet batching at UI level, Governor multi-call proposals and Safe MultiSend for admin batches, OpenZeppelin Multicall inside a single contract where needed. Design note, low priority.
- **S7 Off-ramp.** Converting treasury USDC into real-world spending (cards, banks) is external to the contracts. Document it as a process (Shift Academy / docs playbook): proposal -> TreasuryAdapter validates -> Safe executes -> USDC to the operator's off-ramp account. Say custody/KYC/terms vary by provider and need legal review; recommend no specific provider; integrate none in code.
- **S8 Work in progress.** WORK points / engagement reputation = `odd/tasks/shi-279-engagement-reputation.md` (merged) and Linear SHI-279: related findings are covered by it. Runbook wallet/token requirements were fixed in docs (PR #173). Runbook automation = SHI-278 (backlog). Safe and SeedCapital are SHI-244..258: not duplicated here.
- **S9 Runbook.** Do NOT run the full manual runbook now; run it once after the fix pass and the final redeploy. The plan lists which runbook steps change (section 4.6).

## 2. Findings table

Dispositions: FIX-CODE, FIX-DOC, REMOVE-FROM-DOC, DECIDE, TEST-FIRST, DUPLICATE-OF-x, SUPERSEDED-BY-DECISION, OUT-OF-SCOPE. Column "S" = owner decision touched. Rows `N-*` are new defects exposed by the owner decisions, `F-*` are the ten Part 2 inconsistencies (Appendix F), `R-*` are the eight runbook findings (Appendix G); they are not among the 141 but are tracked so nothing is lost. G-31 is a "verified OK" record in the audit and is not a finding.

### 2.1 Governance (G, 30)

| ID | Area | Claim | Disposition | S | Issue | Risk | Note |
|---|---|---|---|---|---|---|---|
| G-01 | Governance | Governor reads voting delay/period/threshold/quorum from ParamController; code hardcodes 1d/5d/0 and 4% | DECIDE (D1) | S5 | I11 | M | confirmed-in-code: ShiftGovernor.sol:79-85 `GovernorSettings(1 days, 5 days, 0)`, `Quorum(4)`; no ParamController reference |
| G-02 | Governance | Manager Params "governance" group edits values nothing enforces | FIX-CODE | S5 | I11 | M | not-rechecked (apps/web/lib/params/groups.ts:17-24); depends on D1 |
| G-03 | Governance | ParamController propose/execute update flow documented, does not exist | FIX-DOC | - | I18 | L | not-rechecked (ParamController.sol:168-214 writes are immediate) |
| G-04 | Governance | No range validation on governance/eligibility params | FIX-CODE | S5 | I11 | H | not-rechecked (ParamController.sol:279-327); only for params that stay consumed after D1 |
| G-05 | Governance | `emergencyParameterReset` documented, absent | REMOVE-FROM-DOC | - | I18 | L | not-rechecked |
| G-06 | Governance | "Advanced features" (transitions, templates) documented as present | REMOVE-FROM-DOC | - | I18 | L | not-rechecked |
| G-07 | Governance | ParamController structs/getters in doc differ from code | FIX-DOC | - | I18 | L | not-rechecked |
| G-08 | Governance | `minSeniority`/`minSBTs` eligibility never enforced by any module | DECIDE (D1) | S5 | I11 | M | not-rechecked; same family as G-01 |
| G-09 | Governance | Doc revenue split (workers/treasury/investors) is not the implemented min-bps model | FIX-DOC | S1 | I19 | L | not-rechecked |
| G-10 | Governance | `proposeMultiChoice` examples use wrong signature | FIX-DOC | - | I18 | L | not-rechecked (ShiftGovernor.sol:166-171) |
| G-11 | Governance | `setCountingMulti`/`MultiCounterUpdated` documented, absent | FIX-DOC | - | I18 | L | not-rechecked |
| G-12 | Governance | Constructor/getVotes signatures in ShiftGovernor.md stale | FIX-DOC | - | I18 | L | not-rechecked |
| G-13 | Governance | Wrong-mode vote error name only half right | FIX-DOC | - | I18 | L | not-rechecked |
| G-14 | Governance | `CommunityRegistry.updateParameters` documented, absent | FIX-DOC | - | I18 | L | not-rechecked |
| G-15 | Governance | CommunityRegistry struct/economic model/defaults are legacy | FIX-DOC | - | I18 | L | not-rechecked |
| G-16 | Governance | Doc says global admin overrides; code accepts only community admins | FIX-DOC | S5 | I18 | L | not-rechecked; consistent with S5 (no all-powerful admin) |
| G-17 | Governance | Parent-cycle/module-code-existence checks documented, absent | FIX-DOC | - | I18 | L | not-rechecked; registry metadata only, implementing is not worth a redeploy |
| G-18 | Governance | Alliance benefits documented, alliances are metadata only | FIX-DOC | - | I18 | L | not-rechecked |
| G-19 | Governance | Module key `verifierPowerToken1155` vs `verifierPowerToken` | FIX-DOC | - | I18 | L | not-rechecked |
| G-20 | Governance | BootstrapCoordinator doc lacks `bootstrapMembership`/`bootstrapInitialization` | FIX-DOC | - | I18 | L | not-rechecked |
| G-21 | Governance | RequestHub rate limits global per user, comments skip the daily cap | FIX-DOC | - | I18 | L | not-rechecked |
| G-22 | Governance | RequestHub doc says bounty escrow unimplemented; it is, with one-shot engagement flow | FIX-DOC | - | I18 | L | not-rechecked |
| G-23 | Governance | RequestHub `_requireModerator` snippet inconsistent | FIX-DOC | - | I18 | L | not-rechecked |
| G-24 | Governance | MembershipToken doc uses AccessControl/MINTER_ROLE and wrong event name | FIX-DOC | - | I18 | L | not-rechecked |
| G-25 | Governance | Tokenomics says delegation required; code self-delegates on first receipt | FIX-DOC | - | I19 | L | not-rechecked |
| G-26 | Governance | Tiered proposal threshold (10/100/1%) documented, threshold is 0 | REMOVE-FROM-DOC | S5 | I18 | L | confirmed-in-code: ShiftGovernor.sol:81 threshold 0. Flip only if D1 implements it |
| G-27 | Governance | 15% max voting influence per person: no cap | DECIDE (D2) | - | I22 | M | not-rechecked (no cap in Governor/MembershipToken per audit) |
| G-28 | Governance | "Governance-controlled pause and upgrade" for modules: none (only CommunityToken pausable) | REMOVE-FROM-DOC | - | I22 | L | not-rechecked |
| G-29 | Governance | Architecture.md event signatures wrong | FIX-DOC | - | I18 | L | not-rechecked |
| G-30 | Governance | Architecture roadmap marks shipped modules as future | FIX-DOC | - | I22 | L | not-rechecked |

### 2.2 Verification and engagements (V, 25)

| ID | Area | Claim | Disposition | S | Issue | Risk | Note |
|---|---|---|---|---|---|---|---|
| V01 | Engagements | Submitted engagements never get jurors from the Manager (`selectJurors` has no caller) | FIX-CODE | - | I12 | M | not-rechecked (Engagements.sol:163-220; no apps/web caller). Manager "Draw jury" button; keeper later. No contract change |
| V02 | Engagements | No UI/indexer for the appeal panel (`selectAppealJurors`, `voteAppeal`, `resolveExpiredAppeal`) | FIX-CODE | - | I13 | M | not-rechecked |
| V03 | Indexer | Appeal/dispute juror ids near 2^128 go through `Number()` into integer columns | TEST-FIRST | - | I12 | M | not-rechecked; indexer unit test with a 2^128+n id decides |
| V04 | Verification | No verifier reward/slash/reputation (`verifierRewardWeight`, `slashVerifierBps`) | DECIDE (D3) | S8 | I14 | M | not-rechecked; sibling of SHI-279 |
| V05 | Verification | `communityTokenReward` / salary weight in CommunityToken does not exist | SUPERSEDED-BY-DECISION | S1 | I14 | L | not-rechecked; salaries are position points via the RevenueRouter waterfall, not token weight |
| V06 | Verification | `VERIFIER_PANEL_SIZE/MIN` editable in Manager, never consumed | FIX-CODE | - | I14 | M | not-rechecked; hide from Manager Params and docs (panel size comes from `action.panelSize`) |
| V07 | Engagements | "Individual votes not exposed" contradicted by code/whitepaper | FIX-DOC | - | I18 | L | not-rechecked |
| V08 | Engagements | Appeal revocability check/scrutiny threshold documented, absent | FIX-DOC | - | I18 | L | not-rechecked |
| V09 | Engagements | Resubmit cooldown after rejection documented, absent | REMOVE-FROM-DOC | - | I22 | L | not-rechecked |
| V10 | Verification | Verifier term lengths/limits/re-elections not enforced | REMOVE-FROM-DOC | - | I22 | L | not-rechecked |
| V11 | Verification | "All members vote, no wealth requirement" differs from election weights | FIX-DOC | - | I22 | L | not-rechecked |
| V12 | Verification | Founder-verified join claim in whitepaper | FIX-DOC | - | I22 | L | not-rechecked |
| V13 | Verification | VerifierManager doc: old function signatures | FIX-DOC | - | I18 | L | not-rechecked |
| V14 | Verification | Selection-stats/view helpers documented, absent | REMOVE-FROM-DOC | - | I18 | L | not-rechecked |
| V15 | Verification | VerifierElection doc: old per-community API | FIX-DOC | - | I18 | L | not-rechecked |
| V16 | Verification | ValuableActionSBT doc describes a different contract | FIX-DOC | - | I18 | L | not-rechecked |
| V17 | Engagements | Engagements doc internals (performance tracking, cooldowns) stale | FIX-DOC | - | I18 | L | not-rechecked |
| V18 | Verification | ValuableAction struct fields `requiresGovernanceApproval`/`founderVerified` differ | FIX-DOC | - | I18 | L | not-rechecked |
| V19 | Verification | `activationDelay`/`deprecationWarning` fields not enforced | FIX-DOC | - | I18 | L | not-rechecked |
| V20 | Engagements | Admin "update module addresses / emergency adjustments" not present | FIX-DOC | S5 | I18 | L | not-rechecked |
| V21 | Verification | IMPLEMENTATION_STATUS says appeal events never emitted; stale | FIX-DOC | - | I22 | L | not-rechecked |
| V22 | Engagements | Flows diagram shows old submit/vote/mint calls | FIX-DOC | - | I18 | L | not-rechecked |
| V23 | Verification | Election/pending-cap params documented as ParamController keys, partly unused | FIX-DOC | - | I18 | L | not-rechecked |
| V24 | Verification | Cross-community reputation / accuracy rates not implemented | REMOVE-FROM-DOC | S8 | I22 | L | not-rechecked; reputation work = SHI-279 |
| V25 | Verification | "worker"/moderator naming stale | FIX-DOC | - | I18 | L | not-rechecked |

### 2.3 Credentials, positions and tokens (CR, 21)

| ID | Area | Claim | Disposition | S | Issue | Risk | Note |
|---|---|---|---|---|---|---|---|
| CR-01 | Credentials | Course `verifier` stored but never checked; approval only via approver role | DECIDE (D4) | S5 | I10 | H | not-rechecked (CredentialManager.sol:133,158-186); a per-course verifier would be a new sub-role |
| CR-02 | Credentials | No reject/withdraw/cancel for credential/position applications; pending blocks re-apply | FIX-CODE | S5 | I10 | H | not-rechecked (CredentialManager.sol:113-156) |
| CR-03 | Credentials | `defineCourse` args/struct differ from doc | FIX-DOC | - | I18 | L | not-rechecked |
| CR-04 | Credentials | "Governance or moderators" authority wording stale | FIX-DOC | S5 | I18 | L | not-rechecked |
| CR-05 | Positions | `definePositionType` args/struct differ from doc | FIX-DOC | - | I18 | L | not-rechecked |
| CR-06 | Credentials | Registry calls documented with `communityId` first | FIX-DOC | - | I18 | L | not-rechecked |
| CR-07 | Credentials | "Any community member can apply" not exactly the code gate | FIX-DOC | - | I18 | L | not-rechecked |
| CR-08 | Credentials | Revoke marks application REVOKED, doc says permanent | FIX-DOC | - | I18 | L | not-rechecked |
| CR-09 | Credentials | Flows sequence diagrams use old API | FIX-DOC | - | I18 | L | not-rechecked |
| CR-10 | Credentials | Credential validity/expiry and position terms not implemented | REMOVE-FROM-DOC | - | I22 | L | not-rechecked |
| CR-11 | Credentials | "SBT/investment immediately grants voting power" | SUPERSEDED-BY-DECISION | S3 | I22 | L | not-rechecked; investment SBT grants no membership/community tokens by default; only Engagements mints MembershipToken |
| CR-12 | Tokens | MembershipToken doc: AccessControl/MINTER_ROLE | FIX-DOC | - | I18 | L | not-rechecked |
| CR-13 | Tokens | Tiered `proposalThreshold` | DUPLICATE-OF-G-26 | - | I18 | L | not-rechecked |
| CR-14 | Tokens | "No purchases / no secondary market" wording vs reality | FIX-DOC | - | I18 | L | not-rechecked |
| CR-15 | Tokens | CommunityToken doc: `redemptionFeeBps` storage/setter; code reads the fee from ParamController | FIX-DOC | S2 | I19 | L | not-rechecked; `_getRedemptionFeeBps` exists (CommunityToken.sol:476); matches S2 |
| CR-16 | Tokens | CommunityToken doc describes old AccessControl API | FIX-DOC | S2 | I19 | L | not-rechecked |
| CR-17 | Tokens | `mintTo` mints without USDC backing | FIX-CODE | S2 | I01 | H | confirmed-in-code: CommunityToken.sol:221-226 (Unbacked mode = free issuance); unbacked mode is removed by S2 |
| CR-18 | Tokens | RevenueRouter distributes in CommunityTokens | SUPERSEDED-BY-DECISION | S1,S2 | I19 | L | not-rechecked; becomes true by S1 (single payment token = community token); rewrite doc, no code |
| CR-19 | Credentials | Invite TTL/max pending read from ParamController | FIX-DOC | - | I18 | L | not-rechecked |
| CR-20 | Docs | Architecture/Layers module lists stale | FIX-DOC | - | I22 | L | not-rechecked |
| CR-21 | Docs | "Governance approves position assignment" / manual neutral mint | FIX-DOC | S5 | I18 | L | not-rechecked |

### 2.4 Economy, revenue and treasury (ECO, 28)

| ID | Area | Claim | Disposition | S | Issue | Risk | Note |
|---|---|---|---|---|---|---|---|
| ECO-01 | Revenue | Doc waterfall/`investorsBps` vs code minTreasury/minPositions + remainder | FIX-DOC | S1,S3 | I19 | L | not-rechecked; rewrite to the S1 waterfall |
| ECO-02 | Revenue | `routeRevenue(communityId, ...)`/worker pool API in doc | FIX-DOC | S1 | I19 | L | confirmed-in-code: RevenueRouter.sol:135 `routeRevenue(address token, uint256 amount)` |
| ECO-03 | Revenue | `previewDistribution`/`previewCohortDistribution` documented, absent | FIX-DOC | S3 | I19 | L | not-rechecked; optional view for the investor risk UI, not required |
| ECO-04 | Revenue | Cohort overpay / stranded funds; weight in divisor differs from claim multiplier | TEST-FIRST | S3 | I05 | H | not-rechecked-by-test. Reading: CohortRegistry.sol:254-259 weight = unrecovered x priorityWeight; RevenueRouter.sol:216-219 index divides by it; claim multiplies by `getInvestmentAmountByToken` (:289-293). Suspicious, a fuzz test decides |
| ECO-05 | Revenue | Cohort split not pro rata by investmentAmount | TEST-FIRST | S3 | I05 | H | same code as ECO-04; test decides |
| ECO-06 | Revenue | Late positions claim historical index; `registerPosition` does not snapshot | TEST-FIRST | S1 | I05 | H | confirmed-in-code by reading: RevenueRouter.sol:104-117 no snapshot of `_positionsIndex`; claim uses `accruedIndex - positionIndexPaid` (:256-272). Likely a real bug; the test proves it before the fix |
| ECO-07 | Revenue | Platform fee/seller share per Flows do not exist | DUPLICATE-OF-D-03 | S1 | I03 | H | confirmed-in-code: Marketplace.sol:445-467. Decision S1 removes the seller leg entirely |
| ECO-08 | Revenue | No on-chain investment deposit; `issueInvestment` is admin-only | FIX-CODE | S3 | I06 | H | confirmed-in-code: InvestmentCohortManager.sol:75 exists, no deposit path; entry designed by S3 |
| ECO-09 | Cohorts | Cohort limits/`termsURI`/`priorityWeight` guide fields missing | FIX-DOC | S3 | I19 | L | not-rechecked; `priorityWeight` exists in CohortRegistry.sol:259; `termsURI` optional, decide while specifying I06 |
| ECO-10 | Cohorts | `MAX_INVESTOR_COHORTS_ACTIVE` / `COHORT_PRIORITY_SCHEME` unused | FIX-CODE | S3 | I07 | M | not-rechecked; wire `priorityScheme` in I07 spillover semantics or hide in Manager Params |
| ECO-11 | Cohorts | CohortRegistry doc stale | FIX-DOC | - | I19 | L | not-rechecked |
| ECO-12 | Cohorts | InvestmentCohortManager doc stale | FIX-DOC | - | I19 | L | not-rechecked |
| ECO-13 | Treasury | TreasuryAdapter doc says STUB | FIX-DOC | S7 | I19 | L | not-rechecked |
| ECO-14 | Treasury | "1 spend/week, 10%" guardrail absent; only per-token `capBps` | DECIDE (D5) | S3,S7 | I09 | H | not-rechecked (TreasuryAdapter.sol:86-91); STATUS_REVIEW.md says "must stay intact" |
| ECO-15 | Treasury | `TxBuilt` declared and indexed but never emitted | FIX-CODE | S7 | I09 | H | confirmed-in-code: event declared at TreasuryAdapter.sol:21, no emit found. Remove event + indexer handler (ABI change, rides the redeploy) |
| ECO-16 | Tokens | `pause()` does not halt transfers while docs say it does | DECIDE (D6) | S2 | I01 | H | not-rechecked (CommunityToken.sol:339 pause gates mint/redeem/mintTo/treasury only) |
| ECO-17 | Tokens | CommunityToken doc: old AccessControl API | FIX-DOC | S2 | I19 | L | not-rechecked |
| ECO-18 | Tokens | `mintTo` unbacked, under-collateralisation accepted (SECURITY_AUDIT D-1) | DUPLICATE-OF-CR-17 | S2 | I01 | H | confirmed-in-code: CommunityToken.sol:43,133,221 |
| ECO-19 | Tokens | Redemption fee via ParamController `FEE_ON_WITHDRAW` | TEST-FIRST | S2 | I01 | H | not-rechecked; Foundry test: redeem pays the fee to the treasury and 1:1 net of fee |
| ECO-20 | Revenue | `getPositionShare`, register-on-assign flow | FIX-DOC | - | I19 | L | not-rechecked |
| ECO-21 | Manager | Manager does not show revenue integrity/treasury | FIX-CODE | S3 | I16 | M | not-rechecked |
| ECO-22 | Docs | IMPLEMENTATION_STATUS says no economy projection/UI | FIX-DOC | - | I22 | L | not-rechecked |
| ECO-23 | Docs | CommunityVault salary vault / token staking | REMOVE-FROM-DOC | S1 | I22 | L | not-rechecked |
| ECO-24 | Docs | TreasuryController dynamic treasury share | REMOVE-FROM-DOC | S1 | I22 | L | not-rechecked |
| ECO-25 | Docs | Investment SBT gives governance weight | SUPERSEDED-BY-DECISION | S3 | I19 | L | not-rechecked |
| ECO-26 | Docs | MembershipToken airdrop/minter wording | FIX-DOC | - | I19 | L | not-rechecked |
| ECO-27 | Revenue | "No active cohorts: 100% spillover to workers" options A/B/C | FIX-DOC | S3 | I19 | L | not-rechecked; align with I07 semantics |
| ECO-28 | Revenue | Isolated pools per token | SUPERSEDED-BY-DECISION | S1 | I19 | L | not-rechecked; single payment token |

### 2.5 Commerce, housing, projects (P, D, M, S)

| ID | Area | Claim | Disposition | S | Issue | Risk | Note |
|---|---|---|---|---|---|---|---|
| P-01 | Commerce | Wizard/Bootstrap never call `setDisputeReceiver`; finalize reverts `NoReceiver` | FIX-CODE | S1 | I04 | H | not-rechecked-by-me; audit spot-checked: only `scripts/hardhat/community-deploy-lib.ts:1074`. Fix is deploy wiring plus tests |
| P-02 | Housing | Refund policy params need `setParamController` wiring | FIX-CODE | S4 | I08 | M | not-rechecked |
| P-03 | Indexer | No `Marketplace:OrderCancelled` handler; `ReservationRefunded` overwrites `cancelled` | FIX-CODE | S4 | I17 | M | not-rechecked |
| P-04 | Indexer | `ReservationCreated(.., orderId, ..)` linkage to Marketplace orders partial | FIX-CODE | S4 | I17 | M | not-rechecked |
| P-05 | Indexer | CommerceDisputes jury events not indexed | FIX-CODE | - | I17 | M | not-rechecked |
| D-01 | Commerce | Marketplace.md inverts dispute outcomes | FIX-DOC | - | I20 | L | confirmed-in-code: Marketplace.sol:532-535 outcome 1 = REFUND_BUYER |
| D-02 | Commerce | "Auto-settle on window expiry"; `settleOrder` is seller-only, no keeper | FIX-CODE | S1 | I04 | H | confirmed-in-code: Marketplace.sol:379 `settleOrder`. With S1 the seller is only an operator: make settle permissionless after the window |
| D-03 | Commerce | Seller gets nothing when token supported; whole sale to `routeRevenue`; fallback pays seller when unsupported | FIX-CODE | S1 | I03 | H | confirmed-in-code: Marketplace.sol:445-467. Routing is right per S1; the fallback (`safeTransfer(offer.seller)`) must go |
| D-04 | Housing | Housing dispute/checkout automatic settlement not implemented | DUPLICATE-OF-D-02 | S4 | I04 | H | not-rechecked; reservations are Marketplace orders under S4 |
| D-05 | Housing | HousingManager as `IDisputeReceiver` with `openReservationDispute` | FIX-DOC | S4 | I20 | L | not-rechecked |
| D-06 | Housing | Hosts list units via `listUnit` | SUPERSEDED-BY-DECISION | S4 | I20 | L | not-rechecked; units are created by governance, owner = community |
| D-07 | Commerce | Sellers set dispute window in `createOffer` | SUPERSEDED-BY-DECISION | S1 | I20 | L | not-rechecked; governance sets offers |
| D-08 | Commerce | Seller eligibility configured in Marketplace | SUPERSEDED-BY-DECISION | S1 | I20 | L | not-rechecked; no third-party sellers |
| D-09 | Commerce | Pause/close offers, categories | FIX-DOC | S1 | I20 | L | not-rechecked; `updateOffer` exists, restrict it in I03 |
| D-10 | Docs | CLI guide says commerce modules shared across communities | FIX-DOC | - | I20 | L | not-rechecked (per-community CommerceLayerFactory) |
| D-11 | Commerce | CommerceDisputes "MVP with admin resolution" status stale | FIX-DOC | - | I20 | L | not-rechecked |
| D-12 | Commerce | `cancelDispute` leaves the order in DISPUTED | FIX-CODE | S1 | I04 | H | not-rechecked |
| D-13 | Docs | Layers.md commerce signatures stale | FIX-DOC | - | I20 | L | not-rechecked |
| D-14 | Housing | `HousingUnit{..staked..}` struct and lifecycle | SUPERSEDED-BY-DECISION | S4 | I08 | H | confirmed-in-code: HousingManager.sol:107 `stablecoin`, :239-257 stake/unstake. Removal is in S4 |
| D-15 | Commerce | "No pre-fulfilment cancel" | FIX-DOC | - | I20 | L | not-rechecked; indexer lacks an OrderCancelled handler, so a cancel path exists |
| D-16 | Projects | ProjectFactory status/audit trail claims | FIX-DOC | - | I20 | L | not-rechecked |
| D-17 | Docs | `verify:access-wiring` example in MANAGEMENT_TOOLS.md | FIX-DOC | - | I23 | L | not-rechecked |
| D-18 | Docs | Runbook routes `/marketplace/offers`, `/housing/reservations` | FIX-DOC | S9 | I24 | L | not-rechecked |
| M-01 | Projects | `createProject`/`setProjectActive` in Layers.md | REMOVE-FROM-DOC | - | I20 | L | not-rechecked; ProjectFactory is a registry (D9) |
| M-02 | Projects | ERC-1155 crowdfunding with milestones | SUPERSEDED-BY-DECISION | S3 | I20 | L | not-rechecked; investing goes through cohorts |
| M-03 | Projects | Projects spawn listings/housing/cohorts | REMOVE-FROM-DOC | - | I20 | L | not-rechecked |
| M-04 | Commerce | Buyer `confirmReceipt` releases payment to seller | SUPERSEDED-BY-DECISION | S1 | I20 | L | not-rechecked; no seller payee |
| M-05 | Commerce | Platform fees `routeFees` | SUPERSEDED-BY-DECISION | S1 | I20 | L | not-rechecked; no commission |
| M-06 | Commerce | Seller eligibility | DUPLICATE-OF-D-08 | S1 | I20 | L | not-rechecked |
| S-01 | Docs | Marketplace.md says STUB | FIX-DOC | S1 | I20 | L | not-rechecked |
| S-02 | Docs | HousingManager.md says STUB, truncated struct | FIX-DOC | S4 | I20 | L | not-rechecked |
| S-03 | Docs | CommerceDisputes.md old `openDispute(communityId...)` | FIX-DOC | - | I20 | L | not-rechecked |
| S-04 | Docs | CommerceDisputes verifier resolution as future | FIX-DOC | - | I20 | L | not-rechecked |
| S-05 | Docs | ProjectFactory.md struct/event stale | FIX-DOC | - | I20 | L | not-rechecked |
| S-06 | Docs | Broken links to Marketplace/Housing spec v1 | FIX-DOC | - | I20 | L | not-rechecked |
| S-07 | Docs | Architecture "Projects: fundraising -> investor returns" | FIX-DOC | S3 | I20 | L | not-rechecked |
| S-08 | Docs | IMPLEMENTATION_STATUS says no marketplace/housing/dispute projection | FIX-DOC | - | I22 | L | not-rechecked |

### 2.6 New defects exposed by the owner decisions (N)

| ID | Area | Claim | Disposition | S | Issue | Risk | Note |
|---|---|---|---|---|---|---|---|
| N-01 | Commerce | `createOffer` is unrestricted and the caller chooses `stablecoin` and payment path | FIX-CODE | S1 | I03 | H | confirmed-in-code: Marketplace.sol:211-226 no `restricted`; `stablecoin` param :220; used at :328. Restrict to AccessManager (governance / admin) and drop `stablecoin`/`acceptStablecoin` |
| N-02 | Tokens | 1:1 raw-unit mint with no `decimals()` override (18 vs 6) | TEST-FIRST | S2 | I01 | H | confirmed-in-code by reading: CommunityToken.sol:154-160 `tokensAmount = usdcAmount`. Foundry test with a 6-decimals mock first |
| N-03 | Commerce | Offer `cohortTag` stored, never read | FIX-CODE | S3 | I07 | H | confirmed-in-code (contracts): only Marketplace.sol:76,221,243. Indexer/Manager not grepped |
| N-04 | Housing | `stakeForUnit` is a dead-end deposit (pays nothing) | FIX-CODE | S4 | I08 | H | confirmed-in-code: HousingManager.sol:239-257 pulls stablecoin and only records stake |
| N-05 | Tokens | No reserve invariant test (USDC >= totalSupply) | TEST-FIRST | S2 | I01 | H | new test, owner decision |

### 2.7 Part 2: authority-mode inconsistencies (Appendix F, F-01..F-10)

| ID | Area | Claim | Disposition | S | Issue | Risk | Note |
|---|---|---|---|---|---|---|---|
| F-01 | Manager | Write surfaces never read the mode; in Admin-managed a non-role wallet is offered "create proposal" that cannot execute | FIX-CODE | S5 | I15 | M | not-rechecked |
| F-02 | Manager | `RoleChangeForm` skips `canCall`; no draft for AccessManager | FIX-CODE | S5 | I15 | M | not-rechecked (role-change-form.tsx:91-111) |
| F-03 | Manager | CommunityToken admin has no governance path (raw calldata only); `communityToken`/`accessManager` not in proposal allowlist | FIX-CODE | S5 | I15 | M | not-rechecked (community-token-panel.tsx:44-52, lib/actions/registry.ts) |
| F-04 | Manager | `ModuleCallForm` never disables on missing role/governor | FIX-CODE | S5 | I15 | M | not-rechecked |
| F-05 | Manager | Params banner derived from one setter only | FIX-CODE | S5 | I15 | L | not-rechecked |
| F-06 | Manager | Valuable-action create: `hasGovernancePath` hard-coded true | FIX-CODE | S5 | I15 | L | not-rechecked |
| F-07 | Manager | Three divergent UI patterns for the same decision | FIX-CODE | S5 | I15 | M | not-rechecked; one shared `useWriteSurface` |
| F-08 | Manager | Direct write without simulation in `ModuleCallForm` | FIX-CODE | S5 | I15 | M | not-rechecked |
| F-09 | Manager | `delayed` grants treated as governance; no AccessManager schedule/execute flow | OUT-OF-SCOPE | S5 | - | - | not-rechecked; no delayed grants are used; revisit if the wizard ever grants with delay |
| F-10 | Manager | No UI to move Admin -> Governance after deploy | OUT-OF-SCOPE | S5 | - | - | not-rechecked; `scripts/hardhat/handoff-community-governance.ts` is the path today |

### 2.8 Part 2: runbook-by-mode findings (Appendix G, R-01..R-08)

| ID | Area | Claim | Disposition | S | Issue | Risk | Note |
|---|---|---|---|---|---|---|---|
| R-01 | Runbook | Governor cannot queue/execute in Admin-managed on a wizard deploy (timelock roles granted only at governance finalization) | FIX-DOC | S5,S9 | I24 | L | not-rechecked; by design (staged lifecycle). Runbook marks 2.2.4/2.2.5 Gov-only |
| R-02 | Runbook | 2.1.3/2.1.5: metadata/param writes are timelock-only once a timelock is registered, but the Manager offers a direct write in Admin-managed | FIX-CODE | S5 | I15 | M | not-rechecked; Manager must offer the proposal path (or disable with reason) when a timelock is registered |
| R-03 | Runbook | 2.1.7 pass text says "disabled" but the UI relabels and saves a draft | FIX-DOC | S9 | I24 | L | not-rechecked |
| R-04 | Runbook | Admin-managed community has zero voting power unless an initial token amount was minted | FIX-CODE | S5 | I24 | M | not-rechecked; wizard warns or requires initial tokens in Admin-managed (no contract change) |
| R-05 | Runbook | 2.4.3 `routeRevenue` has no EOA caller (role 6 held only by Marketplace) | SUPERSEDED-BY-DECISION | S1 | I24 | L | not-rechecked; revenue is exercised by buying an offer, never by a manual `routeRevenue` |
| R-06 | Runbook | 2.5.4 host cannot call `createUnit` | SUPERSEDED-BY-DECISION | S4 | I24 | L | not-rechecked; units are created by governance/admin, owner = community |
| R-07 | Runbook | 2.3.9 credentials need role 16, which the founder lacks | FIX-CODE | S5 | I24 | M | not-rechecked; grant role 16 to the admin wallet in the admin-managed wizard/script (existing role, no contract change) |
| R-08 | Runbook | 2.3.1 only creates a pending action; activation needed | FIX-DOC | S9 | I24 | L | not-rechecked |

### 2.9 Counts

Audit findings covered: 141 of 141 (every ID of the report appears exactly once). Extra tracked rows (N/F/R): 23.

| Disposition | Audit findings (141) | Extra rows (N/F/R) |
|---|---|---|
| FIX-CODE | 19 | 14 |
| FIX-DOC | 80 | 3 |
| REMOVE-FROM-DOC | 13 | 0 |
| DECIDE | 7 | 0 |
| TEST-FIRST | 5 | 2 |
| DUPLICATE-OF-x | 5 | 0 |
| SUPERSEDED-BY-DECISION | 12 | 2 |
| OUT-OF-SCOPE | 0 | 2 |
| **Total** | **141** | **23** |

## 3. Proposed Linear issues (not created)

Common labels: every issue carries one type label (Feature/Improvement/Bug) and one readiness label. Anything changing Solidity also gets `domain:contracts` (skipped by the autonomous loop unless `SHIFT_ALLOW_CONTRACT_ISSUES=true`) and `workflow:needs-spec`. Milestone: lowest open phase, owner to confirm. The Shift Manager project covers Manager and indexer; docs-only issues go to Shift Protocol. "QA" is the Base Sepolia manual check after redeploy R1.

**Protocol (Solidity)**

- **I01 Community token is always USDC-backed and redeems 1:1** (Bug, Shift Protocol; `domain:contracts`, `workflow:needs-spec`). Remove Unbacked mode and unbacked `mintTo`, make decimals equal the backing token's, add the reserve invariant, decide pause-on-transfer (D6), prove the redemption fee goes to the treasury. Covers CR-17, ECO-16, ECO-18, ECO-19, N-02, N-05. QA: mint 10 USDC (6 decimals) -> balance shows 10 community tokens with the right decimals; redeem back net of fee; Manager reserve shows USDC >= supply. Risk: H (money, ABI). Deps: none; tests-first.
- **I02 Mint and pay an offer in one transaction** (Feature, Shift Protocol; contracts). Purpose-built atomic function: one USDC approval, one call mints community tokens and pays the offer (S6, no generic execute). Covers S2/S6 entry requirement. QA: a wallet with only USDC buys an offer in one tx; order appears with paymentToken = community token. Risk: H. Deps: I01, I03.
- **I03 Marketplace as the community storefront** (Improvement, Shift Protocol; contracts). `createOffer`/`updateOffer` restricted to governance or admin, drop `stablecoin`/`acceptStablecoin`, single payment token (community token), 100% of sales to the RevenueRouter, remove the seller-payout fallback, seller = operator only. Covers D-03, ECO-07, N-01, D-09, M-04, M-05, M-06 (docs in I20). QA: random wallet cannot create an offer; admin (or an executed proposal) can; a purchase leaves the Marketplace holding nothing and the router accrued by the waterfall. Risk: H. Deps: I01.
- **I04 Order settlement and dispute wiring** (Bug, Shift Protocol; contracts + wizard step). Permissionless `settleOrder` after the window, `cancelDispute` restores a settleable state, wizard/Bootstrap call `setDisputeReceiver`. Covers D-02, D-04, D-12, P-01. QA: dispute -> admin finalize completes on a wizard-deployed community; undisputed order settles after the window by any wallet. Risk: H. Deps: I03.
- **I05 RevenueRouter cohort/position math: tests first, then fix** (Bug, Shift Protocol; contracts). Foundry unit + fuzz + invariant tests (no overpay, no stranded funds, pro-rata by weight, late position claims only post-registration revenue); fix only what fails (likely snapshot `positionIndexPaid` at register, divisor vs claim weight). Covers ECO-04, ECO-05, ECO-06, ECO-20. QA: register a position after a sale: claim is 0; two investors in one cohort split a sale pro rata. Risk: H (money). Deps: none for the tests; fix merges before I06/I07.
- **I06 Investor entry: deposit as treasury surplus + investment SBT** (Feature, Shift Protocol; contracts). One function: `depositToTreasury` (nothing minted) + issue the investment SBT with `weight`; withdrawal of surplus only via `withdrawFromTreasury`; no investor withdrawal; plain-language risk statement in cohort terms. Covers ECO-08, ECO-09, ECO-25. QA: investor deposits USDC; SBT shows weight; treasury surplus rises, totalSupply unchanged; a later sale routes recovery to the investor. Risk: H. Deps: I01, I05; Safe destination from SHI-244..248 (not duplicated).
- **I07 `cohortTag` directs the investor-pool share** (Feature, Shift Protocol; contracts). Tagged offer: investor-pool portion goes to the tagged cohort first, spillover to the others after it recovers; wire or hide `COHORT_PRIORITY_SCHEME`/`MAX_INVESTOR_COHORTS_ACTIVE`. Covers N-03, ECO-10, ECO-27. QA: two cohorts; sale of a tagged offer pays cohort A first. Risk: H. Deps: I03, I05, I06.
- **I08 Housing through the Marketplace; remove stake and stablecoin** (Improvement, Shift Protocol; contracts + Manager). Remove `stakeForUnit`/`unstakeFromUnit`/`stablecoin`, owner = community, wire housing refund params, Manager "cancel reservation" button (SHI-226). Covers N-04, D-14, P-02, D-04 (UI part), R-06. QA: governance creates a unit; guest reserves with community tokens via an offer; guest cancels before check-in from the Manager and is refunded. Risk: H. Deps: I03, I04.
- **I09 TreasuryAdapter cleanup and treasury path** (Improvement, Shift Protocol; contracts). Remove never-emitted `TxBuilt` (and its indexer handler) or emit it; apply the D5 decision on spend guardrails; point surplus withdrawal at the Safe/TreasuryAdapter path without duplicating SHI-244..248. Covers ECO-14, ECO-15. QA: surplus above totalSupply can be withdrawn to the configured destination only; anything above reverts. Risk: H. Deps: I06, D5, D8.
- **I10 Credential and position applications: reject, withdraw, approver gate** (Feature, Shift Protocol; contracts). `rejectApplication`/`withdrawApplication` for credentials and positions; resolve course `verifier` per D4 (recommended: keep the approver role as the only gate). Covers CR-01, CR-02. QA: reject an application with a reason, applicant re-applies; withdraw a pending one. Risk: H (ABI, authority). Deps: none.
- **I11 Params truthfulness and validation** (Improvement, Shift Manager + Shift Protocol; contracts for validation). Apply D1: hide/relabel the "governance" and "eligibility" groups in the Manager, add range validation for params that stay consumed, document that Governor settings change via the Governor's own setters through a proposal. Covers G-01, G-02, G-04, G-08. QA: no Params field exists that changes nothing; an out-of-range value reverts. Risk: M/H. Deps: D1.

**Manager and indexer**

- **I12 Draw the jury from the Manager + indexer-safe ids** (Bug, Shift Manager). "Draw jury" button after submit (keeper later), indexer stores 2^128-range ids safely. Covers V01, V03. QA: submit an engagement, draw jurors, jurors vote, resolve. Risk: M. Deps: none.
- **I13 Appeal panel UI and indexer** (Feature, Shift Manager). `selectAppealJurors`, `voteAppeal`, `resolveExpiredAppeal` with indexer events. Covers V02. QA: reject, appeal, draw appeal panel, vote, resolve. Risk: M. Deps: I12.
- **I14 Remove unconsumed verifier params and fields from the UI** (Improvement, Shift Manager). Hide `VERIFIER_PANEL_SIZE/MIN`, `verifierRewardWeight`, `slashVerifierBps`, `communityTokenReward` from the Manager and docs, mark struct fields reserved (struct unchanged, no ABI change; D3). Covers V04, V05, V06. QA: Params and action forms show only enforced fields. Risk: M. Deps: D3.
- **I15 One write-surface pattern for authority modes** (Improvement, Shift Manager). Shared `useWriteSurface` (direct / proposal / disabled+reason), fixes F-01..F-08 and R-02, adds `communityToken`/`accessManager` to the proposal allowlist. Covers F-01..F-08, R-02. QA: in Admin-managed a wallet without the role sees "disabled: needs role X"; in Governance-managed the same button creates a proposal; role changes and token admin work in both. Risk: M. Deps: none (can start now).
- **I16 Manager for the new commerce/token/investor model** (Feature, Shift Manager). Admin create/update offers (direct or proposal), single-token checkout with mint+pay, investor deposit screen with plain risk wording, revenue/treasury integrity view. Covers ECO-21 plus UI of I02/I03/I06/I07. QA: runbook sections 2.4/2.5 as rewritten. Risk: M. Deps: R1 ABIs.
- **I17 Indexer fixes for commerce and economy** (Bug, Shift Manager). `Marketplace:OrderCancelled` handler, `ReservationRefunded` not overwriting `cancelled`, dispute `cancelDispute` state, jury events, new events from I03/I06/I07, `TxBuilt` removal. Covers P-03, P-04, P-05, D-12 (indexer part), ECO-15 (indexer part). QA: cancel a reservation, state and refund visible in the Manager. Risk: M (event compatibility is high-risk per AGENTS.md: run `check:events`/`check:compat`). Deps: R1 ABIs.

**Docs and process**

- **I18 Docs EN: governance, verification, credentials rewrite** (Improvement, Shift Protocol). Covers all FIX-DOC/REMOVE-FROM-DOC rows tagged I18. QA: spot-check each rewritten doc against the contract. Risk: L. Deps: none.
- **I19 Docs EN: token, revenue, cohorts, treasury, investor risk wording** (Improvement, Shift Protocol). Reword "guaranteed Target ROI" to cohort-term risk; document S1/S2/S3. Covers rows tagged I19. Risk: L. Deps: I01..I09 merged.
- **I20 Docs EN: marketplace, housing, disputes, projects** (Improvement, Shift Protocol). Covers rows tagged I20. Risk: L. Deps: I03, I04, I08.
- **I21 Docs ES sync** (Improvement, Shift Protocol). Sync I18..I20 to `docs/ES`. Risk: L. Deps: I18..I20.
- **I22 Remove unimplemented promises from Whitepaper/Layers/Architecture/status docs** (Improvement, Shift Protocol). Covers rows tagged I22 including D2 outcome. Risk: L. Deps: D2.
- **I23 Off-ramp playbook and batching design note** (Feature, Shift Protocol). S7 playbook (proposal -> TreasuryAdapter -> Safe -> operator's off-ramp account; custody/KYC/terms vary by provider, legal review needed; no provider recommended, no code) and S6 design note. Covers D-17 and S6/S7. Risk: L. Deps: none; coordinate with SHI-244..248.
- **I24 Wizard prerequisites and runbook update (run once)** (Improvement, Shift Manager). Wizard warns/requires initial tokens in Admin-managed (R-04), grants role 16 to the admin wallet (R-07), runbook rewritten per section 4.6, then executed once after R1. Covers R-01, R-03..R-08, D-18. QA: the runbook itself. Risk: M. Deps: everything above; automation is SHI-278.

## 4. Execution plan

### 4.1 Principles

- Contracts are not upgradeable: each redeploy invalidates manual validation. **Plan: one redeploy (R1)**, preceded by a contract freeze; R2 is a contingency only for defects found during the single runbook run.
- Tests first (strict TDD): every contract issue starts with its red Foundry test; TEST-FIRST items (ECO-04/05/06, N-02, N-05, ECO-19, V03) gate whether a fix issue is real.
- High-risk issues (I01..I10 contract parts) each get their own commit slice (~400 lines) and an independent verifier plus the mandatory separate-session completeness audit before PR. Owner opted out of native per-PR review: the plan does not start it.
- Do not duplicate SHI-279 (merge first: it touches the SBT/points surface), SHI-244..258 (Safe, SeedCapital), SHI-278 (runbook automation).

### 4.2 Batches

| Batch | Content | Parallel? | Depends on | Redeploy | Work units (~400 lines) | Verifier |
|---|---|---|---|---|---|---|
| B0 Tests first | Red tests: I05 cohort/position math, I01 decimals + reserve invariant + fee, V03 indexer id; owner answers D1..D9 | 3 worktrees (contracts-only files differ) | none | no | 4 | no |
| B1 Independent app/doc work | I12, I13, I14, I15, I18, I22, I23 | yes, separate worktrees (Manager hook/files differ per issue) | none | no | 11 | no |
| C1 Token + storefront | I01 -> I03 -> I04 -> I02 (same files, sequential in one worktree) | no (sequential) | B0 | feeds R1 | 10 | yes (high) |
| C2 Revenue and investors | I05 fix -> I06 -> I07 | sequential; I05 can start in B0 | I03 interface for I07 | feeds R1 | 8 | yes (high) |
| C3 Housing | I08 contracts | yes after I03 interface is merged | I03, I04 | feeds R1 | 2 | yes (high) |
| C4 Credentials and params | I10, I11 contract part | yes, independent files | none | feeds R1 | 4 | yes (I10 high) |
| C5 Treasury | I09 | yes | I06, D5, D8 | feeds R1 | 1 | yes (high) |
| Freeze gate | merge SHI-279 first, merge C1..C5 into the integration branch, `pnpm forge:test`, `pnpm forge:cov`, `pnpm cov:gate`, indexer `check:events`/`check:compat` | - | C1..C5 | - | 1 | spot check |
| **R1 Redeploy** | Base Sepolia deploy, regenerate ABIs, wizard step executor wiring (`setDisputeReceiver`, housing param controller, roles), Railway indexer re-point, new addresses recorded | - | freeze gate | **1** | 1 | - |
| M1 App follow-ups | I16, I17, I08 Manager part (cancel button), I24 wizard changes | yes, separate worktrees | R1 ABIs | no | 9 | no |
| D1 Docs on frozen contracts | I19, I20 (I18, I22 already done), then I21 ES | I19/I20 parallel, I21 last | freeze gate | no | 10 | no |
| **Runbook** | I24 manual run, once, on the final deploy | - | R1, M1, D1 | contingency R2 only for defects | 2 | - |

Total about 52 work units (contracts ~25, Manager/indexer ~15, docs ~12). Parallelism rule: two writers never touch the same files; C1 files (CommunityToken, Marketplace, CommerceDisputes) are exclusive to one worktree, C2 (RevenueRouter, CohortRegistry, InvestmentCohortManager) and C4 (CredentialManager, PositionManager, ParamController) are disjoint from it; C3 only starts after the Marketplace interface used by Housing is merged.

### 4.3 Redeploy batches

One planned (R1). It is valid only if C1..C5 plus SHI-279 are merged; any contract defect found afterwards is queued for R2, never patched into R1.

### 4.4 High-risk handling

Independent verifier (separate session) for C1, C2, C3, C5 and I10 with the whole spec list, the baseline commit and probe commands; one correction batch, one recheck. Each commit carries its `Risk:` line; contracts, authority wiring, ParamController policy, treasury paths, deploy flows and indexer event compatibility are always high.

### 4.5 Docs EN/ES and follow-ups

EN rewrites that describe frozen behavior wait for the freeze gate (I19, I20); pure-removal docs (I18, I22) start immediately. ES sync (I21) runs last so it translates final text once. Indexer follow-ups need R1 ABIs; Manager issue I15 does not.

### 4.6 Runbook (run once, after R1 + M1 + D1) and what changes

Add an Admin-managed variant after 2.1.5 and mark Gov-only steps. Changes per step (Appendix G): 2.1.3/2.1.5 and 2.1.7 (R-02, R-03: proposal path or disabled reason, pass text "draft saved"); 2.1.6 handoff is the transition (skip for an Admin run); 2.2.2 requires initial tokens (R-04); 2.2.4/2.2.5 Gov-only (R-01); 2.3.1 add activation step (R-08); 2.3.9 grant role 16 first (R-07); 2.4.3 replaced by "buy an offer, then claim" (R-05, S1); 2.4.1/2.4.2 rewritten for backed-only token, atomic mint+pay and investor deposit with SBT weight (S2, S3); 2.5.1 offers created by admin/proposal only (S1); 2.5.2 purchase in community tokens, settle by anyone after the window (D-02); 2.5.3 disputes work on a wizard deploy (P-01); 2.5.4 unit created by governance with owner = community, reservation through the Marketplace (R-06, S4); 2.5.5 guest cancels from the Manager (SHI-226 button). Automation of this run stays in SHI-278.

## 5. Remaining DECIDE items for the owner

- **D1 Governor settings (G-01, G-02, G-08):** recommend hiding the governance/eligibility Params groups and documenting that Governor settings change via the Governor's own setters through a proposal; no contract change, no redeploy cost.
- **D2 15% voting cap (G-27):** recommend removing the claim from the Whitepaper; an on-chain cap needs identity/sybil assumptions the protocol does not have.
- **D3 Verifier reward/slash fields (V04, V06):** recommend keeping the struct fields as reserved (no ABI change), hiding them in the Manager and docs; real reputation lives in SHI-279.
- **D4 Course `verifier` (CR-01):** recommend dropping the claim and keeping the approver role as the only gate (S5: no new sub-roles).
- **D5 TreasuryAdapter "1 spend/week, 10%" (ECO-14):** recommend removing it from docs and keeping `capBps`; spend limits belong to the Safe design (SHI-244..248). STATUS_REVIEW.md must be updated accordingly.
- **D6 Pause covers transfers (ECO-16):** recommend yes (incident control for a backed token), done in I01.
- **D7 `cohortTag` semantics and cohort options (S3):** confirm the recommended semantics (tagged revenue first to the tagged cohort, spillover after recovery) and that the investment SBT mints no membership tokens by default (optional per cohort later).
- **D8 Surplus withdrawal destination before Safe lands:** recommend a governance-set destination only (community treasury/TreasuryAdapter address), switched to the Safe path when SHI-244..248 ship.
- **D9 ProjectFactory scope (M-01..M-03):** recommend registry only; investing in projects/houses goes through cohorts; remove crowdfunding/milestone claims.
