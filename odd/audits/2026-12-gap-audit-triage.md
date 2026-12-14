<!-- Status: PROPOSED, revised 2026-12-14 after owner review (row-by-row re-review with the mission criterion). Planning artifact only: nothing here is created in Linear yet and no code was changed. Input: odd/audits/2026-12-docs-vs-implementation-gap-audit.md (141 findings + Part 2). -->

# Gap audit triage and execution plan (2026-12)

Objective: turn the 141 docs-vs-implementation findings into (a) a decision register, (b) a per-finding disposition with a one-line justification, (c) a set of vertical Linear issues, (d) one execution plan with the fewest Base Sepolia redeploys, (e) the few items still open for the owner.

Method: every finding is a claim. Rows marked `rechecked 2026-12-14` were re-read in the code on `ia/develop` (static reading, nothing executed on-chain). ECO-04/05/06, N-02, N-05, N-08 and V03 are TEST-FIRST: a Foundry (or indexer) test decides whether they are bugs or proves the guarantee.

Conventions: risk `H` = contracts, money or ABI (needs an independent verifier and its own commit), `M` = Manager/indexer behavior or contract logic with no money/ABI effect, `L` = docs/UI copy. Dispositions: FIX-CODE, FIX-DOC (doc wrong or stale), KEEP-AS-PLANNED (not built, fits the mission: the doc keeps the promise under a "Planned" label with the issue link), REMOVE-FROM-DOC (contradicts an owner decision or is superseded by a named component), DECIDE (consult owner, section 5), TEST-FIRST, DUPLICATE-OF-x, SUPERSEDED-BY-DECISION, OUT-OF-SCOPE. Column "S" = decision touched. Rows `N-*` are new defects or needs exposed by the decisions and the 2026-12-14 recheck, `F-*` are the ten Part 2 inconsistencies (Appendix F), `R-*` the eight runbook findings (Appendix G); they are not among the 141. G-31 is a "verified OK" record and is not a finding. Issue codes `I01..I34` are proposed (section 3).

## 1. Decision register (owner, 2026-12-13 and 2026-12-14)

Review criterion (S0, owner 2026-12-14). Shift's mission: promote human development and give collaborative, decentralized organizations the tools to reach funds, technology and infrastructure and grow faster than the old competitive system. Every row is judged in this order: (1) is it implemented? Then FIX-DOC only if the doc is wrong or stale. (2) Not implemented: does it fit the mission and the owner decisions? Then KEEP-AS-PLANNED (the doc keeps the promise under an explicit "Planned" label with the issue link) or FIX-CODE. (3) REMOVE-FROM-DOC only if it contradicts an owner decision (guaranteed ROI, unbacked token, third-party sellers, permanent god-admin, verifier staking) or is superseded by another component. "The code lacks it" is never a reason to delete a promise.

- **S1 Commerce.** The Marketplace is the community's own storefront, not a third-party marketplace. No random sellers, no seller commission. Offers are created by governance (a proposal) or directly by the admin in Admin-managed mode; today `createOffer` is unrestricted and the seller picks any `stablecoin` address (defect). One payment token per marketplace: the community token. Every sale goes entirely to the RevenueRouter waterfall (workers by position points = salaries, treasury for operations, investors by cohort). The "seller" is only an operational role (who fulfills/settles), not the payee. Remove the fallback that pays the seller directly.
- **S2 Token.** The community token is ALWAYS backed 1:1 by a stablecoin (USDC on Base); remove the unbacked mode (added by SHI-186 for LogOS, which is out of scope). Decimals must equal the backing token's decimals (`CommunityToken.mint` is 1:1 in raw units, no `decimals()` override). Reserve invariant: USDC balance >= totalSupply at all times, with a Foundry invariant test. Entry for outsiders: one function that mints and pays an offer atomically. A community token redeems 1:1 into USDC; the redemption fee from ParamController goes to the treasury. Because it is always backed, the community token can never be a verifier or worker "reward" minted from nothing.
- **S3 Investment.** Investors cannot withdraw. Invested USDC enters as treasury surplus (`depositToTreasury`, nothing minted) and the community spends it with `withdrawFromTreasury` (only the surplus above `totalSupply` can leave), destination = community Safe / TreasuryAdapter path (SHI-244..248). The investment SBT records a proportional `weight`; the investor recovers capital from the revenue waterfall as sales happen; risk is total and must be stated plainly (docs say "guaranteed Target ROI": reword to a recovery target). The offer field `cohortTag` is stored but never read: it must be used (semantics in consult C5). Investor entry (deposit + SBT) does not exist today (ECO-08): include it. "Put money for a while and get it back" is SeedCapital: OUT of scope. Investor protection comes from staged release by milestones (S15), not from guaranteed returns.
- **S4 Housing.** Units are created by governance (`createUnit` is already restricted); the unit owner is the community. Reservations are paid in community tokens through the Marketplace, so Housing moves no stablecoin directly. Remove `stakeForUnit`/`unstakeFromUnit` and the `stablecoin` field. Investing in a house goes through the same cohort flow as any project. Guest cancellation exists on-chain (SHI-226) but the Manager has no cancel button: that button is a FIX-CODE task (I08), not accepted behavior. Fractional ownership/timeshare is not supported today (`createUnit` mints exactly 1 ERC1155 per unit, HousingManager.sol:212): OUT of the current scope, recorded as a design option for later (income share via `cohortTag` per unit first; use-time rights later, after legal review).
- **S5 Authority.** Governance holds every restricted function. No permanent all-powerful admin next to the timelock (violates the staged lifecycle). Specific restricted functions may have a delegated role to a person, using roles the contracts already require; no new sub-roles. Manager write surfaces: Admin-managed = direct call when the wallet can call; Governance-managed = the same action creates a proposal; disabled with a reason otherwise. Fix the Appendix F/G inconsistencies.
- **S6 Batching.** No generic `execute` on CommunityRegistry. Use purpose-built atomic functions, EIP-5792 wallet batching, Governor multi-call proposals, Safe MultiSend, OpenZeppelin Multicall inside one contract where needed. Design note, low priority.
- **S7 Off-ramp.** Converting treasury USDC into real-world spending is external to the contracts: document a process (proposal -> TreasuryAdapter validates -> Safe executes -> USDC to the operator's off-ramp account), custody/KYC/terms vary by provider and need legal review, no provider recommended, no code.
- **S8 Work in progress.** Engagement-worker reputation (WORK points) = `odd/tasks/shi-279-engagement-reputation.md` and Linear SHI-279. Verifier reputation/rewards are a separate system (S13); no row may link the two. Runbook wallet/token requirements were fixed in docs (PR #173); runbook automation = SHI-278; Safe and SeedCapital = SHI-244..258: not duplicated here.
- **S9 Runbook.** Do NOT run the full manual runbook now; run it once after the fix pass and the final redeploy (section 4.6).
- **S10 Governor settings (D1).** OpenZeppelin standard: Governor settings (delay, period, threshold, quorum) change through the Governor's own setters via a proposal. Remove the governance and eligibility groups from the Manager Params panel. `minSeniority`/`minSBTs` exist only as ParamController storage (ParamController.sol:22-23, setter :316) and nothing consumes them: owner consult C1.
- **S11 Voting concentration (D2).** Nobody should reach ~51% voting power. Cap = 33% (not 15%), implemented, with a real mechanism: see I26 for the four required parts. Whitepaper changes from 15% to 33% and "implemented", not removal. Sybil resistance is only what the SHI-243 member-SBT gate gives; the doc must not claim more.
- **S12 Juries.** Engagement juries and appeals are implemented (Engagements.sol:220 selectJurors, :336 selectAppealJurors, :370 voteAppeal, :402 resolveExpiredAppeal). Commerce disputes use an internal jury (CommerceDisputes.sol:268 requestJury, :281 drawJury, :315 castVote) with NO appeal round; the Manager has the buttons (disputes-panel.tsx:64-65) but no deploy path calls `setJuryConfig`/`setDisputeReceiver`. docs/EN mentions no external provider as a plan: only illustrative Kleros/Aragon text (Architecture.md:1676-1712, Whitepaper.md:281,1201-1202,1262) and an unimplemented `appealDispute` snippet (CommerceDisputes.md:338-345). Appeal for commerce = consult C2.
- **S13 Verifiers (D3).** About ENGAGEMENT verifiers (VerifierPowerToken/VerifierManager also seat marketplace dispute juries; they are not used for credential or position approvals). Verifier reputation/rewards and engagement-worker reputation (SHI-279) are independent systems. Peer verification by any member is supported by minting verifier power to members (today only through VerifierElection: ADMIN `setVerifierSet`/`adjustVerifierPower`, or `finalize` after an election; no all-members mode, see consult C7). Incentives adopted as issues: (1) verifying engagements is a governance-defined valuable action paying like any other work (I27); (2) cumulative verifier reputation = accuracy vs the final outcome (I28); (3) sanction without staking: lose the token or get banned (I29; AGENTS.md forbids verifier staking/bonding). The community token cannot be a reward.
- **S14 Credentials (D4).** The course `verifier` (a teacher, or a smart contract that auto-grades a multiple choice) must be able to approve its own course's applications, with the general approver role as fallback. It is per-course data already stored, not a new sub-role (CredentialManager.sol:133,158-186). Position approval stays separate (PositionManager.approveApplication needs ADMIN). High risk (authority). Rationale: a Shift Academy with 100+ courses and 50 teachers cannot depend on one approver.
- **S15 Treasury guardrails (D5).** Remove the "1 spend/week, 10%" claim. Add a spec: staged release of invested capital by milestones validated by investors/verifiers (a cohort option that protects investors without guaranteeing returns), coordinated with SeedCapital/Safe (SHI-244..258), own spec (I30).
- **S16 Pausing and upgrades (D6).** Every fund-handling module must be pausable. Upgrading a module = deploying a new module and updating its address in the registry. Today only CommunityToken is pausable and the registry has `setModuleAddress`/`setModuleAddresses` (no `setModules`), gated by the permanent creator admin (N-06): I25 + I34.
- **S17 Safe (D8).** Dependency, not decision: there is no launch without the Safe; the treasury must always be a Safe. The wizard still lets the admin set any wallet (the owner uses the deployer wallet). Order: build the Safe path first (SHI-244..248), then remove the arbitrary-EOA treasury option (I32). Interim: staging only, a deployer EOA treasury is accepted and labeled "staging, not launchable".
- **S18 ProjectFactory (D9).** Placeholder (`Project{creator,cid,token1155,active,communityId}`, `create(cid, token1155)` only, unrestricted). Open design, not "registry only": purpose = give visibility to community projects and investment opportunities (e.g. a hen-house project) linked to cohorts, a valuable-action/NFT collection, goal and status. Two options in consult C3.
- **S19 Replaced components.** CommunityVault (Whitepaper) is replaced by the RevenueRouter pull-based worker pool (`claimPosition`, RevenueRouter.sol:256); TreasuryController (Architecture.md ~788-831, ~1215) is replaced by the Safe/TreasuryAdapter design. Both docs are rewritten to the replacing component (FIX-DOC), not deleted; a TEST-FIRST item confirms `withdrawTreasury` cannot touch worker or investor entitlements (N-08).
- **S20 Portable reputation.** "Portable" = reputation earned in one community is publicly visible/verifiable from any other. On-chain SBTs/WORK tokens are already readable cross-community; the missing piece is an aggregated profile view in the indexer/Manager (I31). Not a protocol change.

## 2. Findings table

### 2.1 Governance (G, 30)

| ID | Area | Claim | Disposition | S | Issue | Risk | Why (mission criterion) | Note |
|---|---|---|---|---|---|---|---|---|
| G-01 | Governance | Governor reads voting delay/period/threshold/quorum from ParamController; code hardcodes 1d/5d/0 and 4% | FIX-DOC | S5 | I18 | L | Implemented through OZ GovernorSettings with the Governor's own setters via proposal (D1); the ParamController link in the doc was never the design. | confirmed-in-code: ShiftGovernor.sol:79-85 `GovernorSettings(1 days, 5 days, 0)`, `Quorum(4)`; no ParamController reference; D1 answered: OZ standard |
| G-02 | Governance | Manager Params "governance" group edits values nothing enforces | FIX-CODE | S5 | I11 | M | Edits nothing today; hiding the group is the owner's D1 answer, not a lost promise. | rechecked 2026-12-14 (apps/web/lib/params/groups.ts:17-24); depends on D1 |
| G-03 | Governance | ParamController propose/execute update flow documented, does not exist | FIX-DOC | - | I18 | L | Writes are timelock-gated once a timelock is registered; a second propose/execute layer would duplicate the timelock, so rewrite to the real path. | rechecked 2026-12-14 (ParamController.sol:168-214 writes are immediate) |
| G-04 | Governance | No range validation on governance/eligibility params | FIX-DOC | S5 | I18 | L | Ranges exist for consumed params; unconsumed governance/eligibility params get hidden (D1), so validating them is wasted work. | rechecked 2026-12-14 (ParamController.sol:279-327); only for params that stay consumed after D1; Validate only params that stay consumed (inside I11) |
| G-05 | Governance | `emergencyParameterReset` documented, absent | REMOVE-FROM-DOC | - | I18 | L | A reset role is a permanent god-admin; contradicts S5. | rechecked 2026-12-14 |
| G-06 | Governance | "Advanced features" (transitions, templates) documented as present | KEEP-AS-PLANNED | - | I22 | L | Templates/transitions help communities copy working setups (mission fit), no decision conflict, not built: keep under a Planned label. | rechecked 2026-12-14; backlog, no feature issue yet |
| G-07 | Governance | ParamController structs/getters in doc differ from code | FIX-DOC | - | I18 | L | Doc structs/getters differ; the code is the truth. | not-rechecked |
| G-08 | Governance | `minSeniority`/`minSBTs` eligibility never enforced by any module | DECIDE | S5 | I11 | M | Stored but enforced nowhere; whether it should become an eligibility gate is an owner choice. | rechecked 2026-12-14; same family as G-01; CONSULT C1 |
| G-09 | Governance | Doc revenue split (workers/treasury/investors) is not the implemented min-bps model | FIX-DOC | S1 | I19 | L | Doc split is not the implemented min-bps waterfall; doc stale. | not-rechecked |
| G-10 | Governance | `proposeMultiChoice` examples use wrong signature | FIX-DOC | - | I18 | L | Wrong signature in examples; doc stale. | not-rechecked (ShiftGovernor.sol:166-171) |
| G-11 | Governance | `setCountingMulti`/`MultiCounterUpdated` documented, absent | FIX-DOC | - | I18 | L | Documented function/event absent; doc stale. | not-rechecked |
| G-12 | Governance | Constructor/getVotes signatures in ShiftGovernor.md stale | FIX-DOC | - | I18 | L | Constructor/getVotes signatures stale. | not-rechecked |
| G-13 | Governance | Wrong-mode vote error name only half right | FIX-DOC | - | I18 | L | Error name half right; doc stale. | not-rechecked |
| G-14 | Governance | `CommunityRegistry.updateParameters` documented, absent | FIX-DOC | - | I18 | L | Documented function absent; doc stale. | not-rechecked |
| G-15 | Governance | CommunityRegistry struct/economic model/defaults are legacy | FIX-DOC | - | I18 | L | Legacy struct/economic model in doc. | not-rechecked |
| G-16 | Governance | Doc says global admin overrides; code accepts only community admins | FIX-DOC | S5 | I18 | L | Code accepts only community admins, consistent with S5 (no global override); doc wrong. | not-rechecked; consistent with S5 (no all-powerful admin) |
| G-17 | Governance | Parent-cycle/module-code-existence checks documented, absent | FIX-DOC | - | I18 | L | Registry metadata only; extra validation not worth a redeploy; doc claims more than code. | rechecked 2026-12-14; registry metadata only, implementing is not worth a redeploy |
| G-18 | Governance | Alliance benefits documented, alliances are metadata only | KEEP-AS-PLANNED | - | I22 | L | Alliances are stored as metadata only; federation benefits fit the mission but are unbuilt: label Planned. | rechecked 2026-12-14 |
| G-19 | Governance | Module key `verifierPowerToken1155` vs `verifierPowerToken` | FIX-DOC | - | I18 | L | Module key name differs; doc stale. | not-rechecked |
| G-20 | Governance | BootstrapCoordinator doc lacks `bootstrapMembership`/`bootstrapInitialization` | FIX-DOC | - | I18 | L | Doc lacks two real functions. | not-rechecked |
| G-21 | Governance | RequestHub rate limits global per user, comments skip the daily cap | FIX-DOC | - | I18 | L | Doc limits differ from code. | not-rechecked |
| G-22 | Governance | RequestHub doc says bounty escrow unimplemented; it is, with one-shot engagement flow | FIX-DOC | - | I18 | L | Bounty escrow is implemented; doc says it is not. | not-rechecked |
| G-23 | Governance | RequestHub `_requireModerator` snippet inconsistent | FIX-DOC | - | I18 | L | Snippet inconsistent with code. | not-rechecked |
| G-24 | Governance | MembershipToken doc uses AccessControl/MINTER_ROLE and wrong event name | FIX-DOC | - | I18 | L | Doc describes AccessControl/MINTER_ROLE; code uses AccessManager. | not-rechecked |
| G-25 | Governance | Tokenomics says delegation required; code self-delegates on first receipt | FIX-DOC | - | I19 | L | Self-delegation on first receipt is implemented (SHI-203); doc stale. | not-rechecked |
| G-26 | Governance | Tiered proposal threshold (10/100/1%) documented, threshold is 0 | FIX-DOC | S5 | I18 | L | One threshold set through the Governor setter replaces tiering (D1); rewrite instead of deleting the anti-spam intent. | rechecked 2026-12-14; confirmed-in-code: ShiftGovernor.sol:81 threshold 0. Flip only if D1 implements it |
| G-27 | Governance | 15% max voting influence per person: no cap | FIX-CODE | - | I26 | H | Owner wants a real cap (33%, not 15%): implement it; Whitepaper changes from 15% to 33% instead of being removed. | rechecked 2026-12-14 (no cap in Governor/MembershipToken per audit); D2 answered: spec in I26 |
| G-28 | Governance | "Governance-controlled pause and upgrade" for modules: none (only CommunityToken pausable) | FIX-CODE | - | I25 | H | Only CommunityToken is pausable; owner: every fund-handling module must be pausable; 'upgrade' means deploying a new module and repointing the registry. | rechecked 2026-12-14; D6 answered; see N-06 for the registry gate problem |
| G-29 | Governance | Architecture.md event signatures wrong | FIX-DOC | - | I18 | L | Event signatures wrong. | not-rechecked |
| G-30 | Governance | Architecture roadmap marks shipped modules as future | FIX-DOC | - | I22 | L | Roadmap marks shipped modules as future. | not-rechecked |

### 2.2 Verification and engagements (V, 25)

| ID | Area | Claim | Disposition | S | Issue | Risk | Why (mission criterion) | Note |
|---|---|---|---|---|---|---|---|---|
| V01 | Engagements | Submitted engagements never get jurors from the Manager (`selectJurors` has no caller) | FIX-CODE | - | I12 | M | Wanted flow, contract implemented, no Manager trigger: build the button and make sure the draw is actually triggered. | rechecked 2026-12-14 (Engagements.sol:163-220; no apps/web caller). Manager "Draw jury" button; keeper later. No contract change |
| V02 | Engagements | No UI/indexer for the appeal panel (`selectAppealJurors`, `voteAppeal`, `resolveExpiredAppeal`) | FIX-CODE | - | I13 | M | Wanted flow, contract implemented; Manager only has submitAppeal. | rechecked 2026-12-14 |
| V03 | Indexer | Appeal/dispute juror ids near 2^128 go through `Number()` into integer columns | TEST-FIRST | - | I12 | M | Confirmed by reading: Number() of 2^128+ ids into integer columns likely halts Ponder on the first appeal/dispute jury; test first, ship before I13. | rechecked 2026-12-14; indexer unit test with a 2^128+n id decides; upgraded: likely indexer halt |
| V04 | Verification | No verifier reward/slash/reputation (`verifierRewardWeight`, `slashVerifierBps`) | KEEP-AS-PLANNED | S13 | I27 | M | Verifier rewards, accuracy reputation and sanctions fit the mission and are absent; reward = valuable action, reputation independent of SHI-279, sanction without staking. | rechecked 2026-12-14; independent of SHI-279; D3 answered: I27/I28/I29; the token is never a reward |
| V05 | Verification | `communityTokenReward` / salary weight in CommunityToken does not exist | SUPERSEDED-BY-DECISION | S1 | I14 | L | Community token is always 1:1 backed so it cannot be a reward; salaries are position points through the router. | not-rechecked; salaries are position points via the RevenueRouter waterfall, not token weight |
| V06 | Verification | `VERIFIER_PANEL_SIZE/MIN` editable in Manager, never consumed | FIX-CODE | - | I14 | M | Panel size is per-action; the global keys are dead knobs, hide them. | rechecked 2026-12-14; hide from Manager Params and docs (panel size comes from `action.panelSize`) |
| V07 | Engagements | "Individual votes not exposed" contradicted by code/whitepaper | FIX-DOC | - | I18 | L | Doc contradicts code/whitepaper. | not-rechecked |
| V08 | Engagements | Appeal revocability check/scrutiny threshold documented, absent | FIX-DOC | - | I18 | L | Appeals exist for every rejection; the documented toggle is unneeded; doc wrong. | rechecked 2026-12-14 |
| V09 | Engagements | Resubmit cooldown after rejection documented, absent | FIX-DOC | - | I18 | L | Cooldown applies after approval only; reword instead of deleting. | rechecked 2026-12-14 |
| V10 | Verification | Verifier term lengths/limits/re-elections not enforced | KEEP-AS-PLANNED | - | I22 | L | Terms are informational today; enforced expiry/re-election fits the no-permanent-seat principle: Planned, plus reword the doc to say terms are informational. | rechecked 2026-12-14; owner example: reword + Planned |
| V11 | Verification | "All members vote, no wealth requirement" differs from election weights | FIX-DOC | - | I22 | L | Weight is token-weighted, not one member one vote; VerifierElection.md also stale on delegation. | rechecked 2026-12-14 |
| V12 | Verification | Founder-verified join claim in whitepaper | FIX-DOC | - | I22 | L | Open submission is deliberate; founder gate does not exist. | rechecked 2026-12-14 |
| V13 | Verification | VerifierManager doc: old function signatures | FIX-DOC | - | I18 | L | Old signatures in doc. | not-rechecked |
| V14 | Verification | Selection-stats/view helpers documented, absent | FIX-DOC | - | I18 | L | Stats are derivable by the indexer/Manager; point the doc there instead of deleting. | rechecked 2026-12-14 |
| V15 | Verification | VerifierElection doc: old per-community API | FIX-DOC | - | I18 | L | Old per-community API in doc. | not-rechecked |
| V16 | Verification | ValuableActionSBT doc describes a different contract | FIX-DOC | - | I18 | L | Doc describes a different contract. | not-rechecked |
| V17 | Engagements | Engagements doc internals (performance tracking, cooldowns) stale | FIX-DOC | - | I18 | L | Internals stale. | not-rechecked |
| V18 | Verification | ValuableAction struct fields `requiresGovernanceApproval`/`founderVerified` differ | FIX-DOC | - | I18 | L | Struct fields differ. | not-rechecked |
| V19 | Verification | `activationDelay`/`deprecationWarning` fields not enforced | KEEP-AS-PLANNED | - | I22 | L | Fields are stored but unread; sensible governance guards: keep as reserved/Planned. | rechecked 2026-12-14 |
| V20 | Engagements | Admin "update module addresses / emergency adjustments" not present | FIX-CODE | S5 | I25 | M | Engagements mints through the SBT and bypasses registry issuancePaused; fix with the pause work; doc also stale. | rechecked 2026-12-14; added code item |
| V21 | Verification | IMPLEMENTATION_STATUS says appeal events never emitted; stale | FIX-DOC | - | I22 | L | Status doc stale (events are emitted). | not-rechecked |
| V22 | Engagements | Flows diagram shows old submit/vote/mint calls | FIX-DOC | - | I18 | L | Diagram uses old calls. | not-rechecked |
| V23 | Verification | Election/pending-cap params documented as ParamController keys, partly unused | FIX-DOC | - | I18 | L | Keys partly unused; doc should say which. | not-rechecked |
| V24 | Verification | Cross-community reputation / accuracy rates not implemented | FIX-DOC | S20 | I22 | L | 'Portable' = reputation earned in one community visible from any other; on-chain SBT/WORK are already readable cross-community; only an aggregated profile view is missing (N-07). | rechecked 2026-12-14; reputation work = SHI-279; owner reading adopted; not a protocol change; not linked to verifier reputation |
| V25 | Verification | "worker"/moderator naming stale | FIX-DOC | - | I18 | L | Naming stale. | not-rechecked |

### 2.3 Credentials, positions and tokens (CR, 21)

| ID | Area | Claim | Disposition | S | Issue | Risk | Why (mission criterion) | Note |
|---|---|---|---|---|---|---|---|---|
| CR-01 | Credentials | Course `verifier` stored but never checked; approval only via approver role | FIX-CODE | S5 | I10 | H | Per-course verifier is already stored; a teacher/auto-grader must approve its own course (D4); general approver stays as fallback. | rechecked 2026-12-14 (CredentialManager.sol:133,158-186); a per-course verifier would be a new sub-role; D4 reversed; position approval stays separate (needs ADMIN) |
| CR-02 | Credentials | No reject/withdraw/cancel for credential/position applications; pending blocks re-apply | FIX-CODE | S5 | I10 | H | Wanted for any collaborative org and absent: built in I10. | rechecked 2026-12-14 (CredentialManager.sol:113-156) |
| CR-03 | Credentials | `defineCourse` args/struct differ from doc | FIX-DOC | - | I18 | L | Args/struct differ from doc. | not-rechecked |
| CR-04 | Credentials | "Governance or moderators" authority wording stale | FIX-DOC | S5 | I18 | L | Authority wording stale. | not-rechecked |
| CR-05 | Positions | `definePositionType` args/struct differ from doc | FIX-DOC | - | I18 | L | Args/struct differ. | not-rechecked |
| CR-06 | Credentials | Registry calls documented with `communityId` first | FIX-DOC | - | I18 | L | Registry calls documented wrongly. | not-rechecked |
| CR-07 | Credentials | "Any community member can apply" not exactly the code gate | FIX-DOC | - | I18 | L | Gate differs from doc wording. | not-rechecked |
| CR-08 | Credentials | Revoke marks application REVOKED, doc says permanent | FIX-DOC | - | I18 | L | Revoke marks REVOKED; doc says permanent. | not-rechecked |
| CR-09 | Credentials | Flows sequence diagrams use old API | FIX-DOC | - | I18 | L | Diagrams use old API. | not-rechecked |
| CR-10 | Credentials | Credential validity/expiry and position terms not implemented | KEEP-AS-PLANNED | - | I22 | L | Expiry/terms/slots are plausible credential features, absent, no conflict: Planned. | rechecked 2026-12-14 |
| CR-11 | Credentials | "SBT/investment immediately grants voting power" | SUPERSEDED-BY-DECISION | S3 | I22 | L | Investment SBT mints no membership tokens by default (consult C5); the doc promise is replaced. | not-rechecked; investment SBT grants no membership/community tokens by default; only Engagements mints MembershipToken; CONSULT C5 |
| CR-12 | Tokens | MembershipToken doc: AccessControl/MINTER_ROLE | FIX-DOC | - | I18 | L | AccessControl wording stale. | not-rechecked |
| CR-13 | Tokens | Tiered `proposalThreshold` | DUPLICATE-OF-G-26 | - | I18 | L | Duplicate of G-26. | not-rechecked |
| CR-14 | Tokens | "No purchases / no secondary market" wording vs reality | FIX-DOC | - | I18 | L | Token is a transferable ERC20Votes; doc wording wrong. | rechecked 2026-12-14 |
| CR-15 | Tokens | CommunityToken doc: `redemptionFeeBps` storage/setter; code reads the fee from ParamController | FIX-DOC | S2 | I19 | L | Fee is read from ParamController; doc stale. | not-rechecked; `_getRedemptionFeeBps` exists (CommunityToken.sol:476); matches S2 |
| CR-16 | Tokens | CommunityToken doc describes old AccessControl API | FIX-DOC | S2 | I19 | L | Old AccessControl API in doc. | not-rechecked |
| CR-17 | Tokens | `mintTo` mints without USDC backing | FIX-CODE | S2 | I01 | H | Unbacked free issuance contradicts S2. | confirmed-in-code: CommunityToken.sol:221-226 (Unbacked mode = free issuance); unbacked mode is removed by S2 |
| CR-18 | Tokens | RevenueRouter distributes in CommunityTokens | FIX-DOC | S1,S2 | I19 | L | Becomes true by S1 (single payment token); rewrite doc, no code. | not-rechecked; becomes true by S1 (single payment token = community token); rewrite doc, no code |
| CR-19 | Credentials | Invite TTL/max pending read from ParamController | FIX-DOC | - | I18 | L | Doc stale. | not-rechecked |
| CR-20 | Docs | Architecture/Layers module lists stale | FIX-DOC | - | I22 | L | Module lists stale. | not-rechecked |
| CR-21 | Docs | "Governance approves position assignment" / manual neutral mint | FIX-DOC | S5 | I18 | L | Position assignment wording stale. | not-rechecked |

### 2.4 Economy, revenue and treasury (ECO, 28)

| ID | Area | Claim | Disposition | S | Issue | Risk | Why (mission criterion) | Note |
|---|---|---|---|---|---|---|---|---|
| ECO-01 | Revenue | Doc waterfall/`investorsBps` vs code minTreasury/minPositions + remainder | FIX-DOC | S1,S3 | I19 | L | Doc split differs from the min-bps model. | not-rechecked; rewrite to the S1 waterfall |
| ECO-02 | Revenue | `routeRevenue(communityId, ...)`/worker pool API in doc | FIX-DOC | S1 | I19 | L | Router API differs from doc. | confirmed-in-code: RevenueRouter.sol:135 `routeRevenue(address token, uint256 amount)` |
| ECO-03 | Revenue | `previewDistribution`/`previewCohortDistribution` documented, absent | FIX-DOC | S3 | I19 | L | Per-investor projections and months-to-completion read like promised returns; strip that language, optional neutral preview view. | rechecked 2026-12-14; optional view for the investor risk UI, not required; ROI-timing language removed |
| ECO-04 | Revenue | Cohort overpay / stranded funds; weight in divisor differs from claim multiplier | TEST-FIRST | S3 | I05 | H | Suspicious divisor-vs-claim weights; a fuzz test decides. | not-rechecked-by-test. Reading: CohortRegistry.sol:254-259 weight = unrecovered x priorityWeight; RevenueRouter.sol:216-219 index divides by it; claim multiplies by `getInvestmentAmountByToken` (:289-293). Suspicious, a fuzz test decides |
| ECO-05 | Revenue | Cohort split not pro rata by investmentAmount | TEST-FIRST | S3 | I05 | H | Same code as ECO-04. | same code as ECO-04; test decides |
| ECO-06 | Revenue | Late positions claim historical index; `registerPosition` does not snapshot | TEST-FIRST | S1 | I05 | H | Likely real bug (no snapshot at register); test first. | confirmed-in-code by reading: RevenueRouter.sol:104-117 no snapshot of `_positionsIndex`; claim uses `accruedIndex - positionIndexPaid` (:256-272). Likely a real bug; the test proves it before the fix |
| ECO-07 | Revenue | Platform fee/seller share per Flows do not exist | DUPLICATE-OF-D-03 | S1 | I03 | H | Duplicate of D-03; S1 removes the seller leg. | confirmed-in-code: Marketplace.sol:445-467. Decision S1 removes the seller leg entirely |
| ECO-08 | Revenue | No on-chain investment deposit; `issueInvestment` is admin-only | FIX-CODE | S3 | I06 | H | Investor entry is wanted (S3) and absent. | confirmed-in-code: InvestmentCohortManager.sol:75 exists, no deposit path; entry designed by S3 |
| ECO-09 | Cohorts | Cohort limits/`termsURI`/`priorityWeight` guide fields missing | FIX-DOC | S3 | I19 | L | Guide fields differ; investor caps are Planned inside I06; 'targetRoiBps' wording must read as a recovery target, not guaranteed return. | rechecked 2026-12-14; `priorityWeight` exists in CohortRegistry.sol:259; `termsURI` optional, decide while specifying I06; caps = KEEP-AS-PLANNED inside I06; startAt unenforced |
| ECO-10 | Cohorts | `MAX_INVESTOR_COHORTS_ACTIVE` / `COHORT_PRIORITY_SCHEME` unused | FIX-CODE | S3 | I07 | M | Params stored, unread; wire in I07 or hide. | rechecked 2026-12-14; wire `priorityScheme` in I07 spillover semantics or hide in Manager Params |
| ECO-11 | Cohorts | CohortRegistry doc stale | FIX-DOC | - | I19 | L | Doc stale. | not-rechecked |
| ECO-12 | Cohorts | InvestmentCohortManager doc stale | FIX-DOC | - | I19 | L | Doc stale. | not-rechecked |
| ECO-13 | Treasury | TreasuryAdapter doc says STUB | FIX-DOC | S7 | I19 | L | Doc says STUB; contract is implemented. | rechecked 2026-12-14 |
| ECO-14 | Treasury | "1 spend/week, 10%" guardrail absent; only per-token `capBps` | REMOVE-FROM-DOC | S3,S7 | I30 | H | Owner removed the weekly/10% claim; capBps stays advisory; investor protection moves to staged release by milestones (new I30). | rechecked 2026-12-14 (TreasuryAdapter.sol:86-91); STATUS_REVIEW.md says "must stay intact"; D5 answered |
| ECO-15 | Treasury | `TxBuilt` declared and indexed but never emitted | FIX-CODE | S7 | I09 | H | Dead event and handler; remove. | rechecked 2026-12-14; confirmed-in-code: event declared at TreasuryAdapter.sol:21, no emit found. Remove event + indexer handler (ABI change, rides the redeploy) |
| ECO-16 | Tokens | `pause()` does not halt transfers while docs say it does | DECIDE | S2 | I25 | H | Pause today halts mint/redeem/treasury only; freezing transfers would also freeze router payouts, so an owner choice. | rechecked 2026-12-14 (CommunityToken.sol:339 pause gates mint/redeem/mintTo/treasury only); CONSULT C4 |
| ECO-17 | Tokens | CommunityToken doc: old AccessControl API | FIX-DOC | S2 | I19 | L | Old AccessControl API in doc. | not-rechecked |
| ECO-18 | Tokens | `mintTo` unbacked, under-collateralisation accepted (SECURITY_AUDIT D-1) | DUPLICATE-OF-CR-17 | S2 | I01 | H | Duplicate of CR-17. | confirmed-in-code: CommunityToken.sol:43,133,221 |
| ECO-19 | Tokens | Redemption fee via ParamController `FEE_ON_WITHDRAW` | TEST-FIRST | S2 | I01 | H | Redemption fee path needs a test. | not-rechecked; Foundry test: redeem pays the fee to the treasury and 1:1 net of fee |
| ECO-20 | Revenue | `getPositionShare`, register-on-assign flow | FIX-DOC | - | I19 | L | Doc stale. | not-rechecked |
| ECO-21 | Manager | Manager does not show revenue integrity/treasury | FIX-CODE | S3 | I16 | M | Manager revenue totals double-count (withdrawTreasury re-emits TreasuryAllocated); visibility is wanted. | rechecked 2026-12-14; bug found in recheck |
| ECO-22 | Docs | IMPLEMENTATION_STATUS says no economy projection/UI | FIX-DOC | - | I22 | L | Status doc stale. | not-rechecked |
| ECO-23 | Docs | CommunityVault salary vault / token staking | FIX-DOC | S1 | I19 | L | CommunityVault is replaced by the RevenueRouter pull-based worker pool (claimPosition): rewrite the doc to the router; verify withdrawTreasury cannot touch worker/investor entitlements (N-08). | rechecked 2026-12-14; owner: rewrite, not removal |
| ECO-24 | Docs | TreasuryController dynamic treasury share | FIX-DOC | S1 | I19 | L | TreasuryController is replaced by the Safe/TreasuryAdapter design: rewrite to the Safe, keeping emergency recovery only if the Safe design covers it; drop scheduled-return language. | rechecked 2026-12-14; owner: rewrite, not removal |
| ECO-25 | Docs | Investment SBT gives governance weight | SUPERSEDED-BY-DECISION | S3 | I19 | L | Investment SBT carries weight for revenue, not governance (consult C5). | not-rechecked; CONSULT C5 |
| ECO-26 | Docs | MembershipToken airdrop/minter wording | FIX-DOC | - | I19 | L | Wording stale. | not-rechecked |
| ECO-27 | Revenue | "No active cohorts: 100% spillover to workers" options A/B/C | FIX-DOC | S3 | I19 | L | Align with I07 spillover semantics. | not-rechecked; align with I07 semantics |
| ECO-28 | Revenue | Isolated pools per token | SUPERSEDED-BY-DECISION | S1 | I19 | L | Single payment token (S1) removes isolated pools. | not-rechecked; single payment token |

### 2.5 Commerce, housing, projects (P, D, M, S)

| ID | Area | Claim | Disposition | S | Issue | Risk | Why (mission criterion) | Note |
|---|---|---|---|---|---|---|---|---|
| P-01 | Commerce | Wizard/Bootstrap never call `setDisputeReceiver`; finalize reverts `NoReceiver` | FIX-CODE | S1 | I04 | H | Dispute resolution is core to a storefront; wire setDisputeReceiver and also setJuryConfig, which no deploy path calls. | rechecked 2026-12-14-by-me; audit spot-checked: only `scripts/hardhat/community-deploy-lib.ts:1074`. Fix is deploy wiring plus tests; scope grown: JuryDisabled on every deployed community |
| P-02 | Housing | Refund policy params need `setParamController` wiring | FIX-CODE | S4 | I08 | M | Housing refund policy needs wiring; Admin-managed cannot set the keys (ties to R-02). | rechecked 2026-12-14 |
| P-03 | Indexer | No `Marketplace:OrderCancelled` handler; `ReservationRefunded` overwrites `cancelled` | FIX-CODE | S4 | I17 | M | Indexer truthfulness. | rechecked 2026-12-14 |
| P-04 | Indexer | `ReservationCreated(.., orderId, ..)` linkage to Marketplace orders partial | FIX-CODE | S4 | I17 | M | Root cause on-chain dead fields (orderId 0): fill or drop in I08, or join by tx in the indexer. | rechecked 2026-12-14 |
| P-05 | Indexer | CommerceDisputes jury events not indexed | FIX-CODE | - | I17 | M | Index the jury events; pair with V03. | rechecked 2026-12-14 |
| D-01 | Commerce | Marketplace.md inverts dispute outcomes | FIX-DOC | - | I20 | L | Doc inverts outcomes. | confirmed-in-code: Marketplace.sol:532-535 outcome 1 = REFUND_BUYER |
| D-02 | Commerce | "Auto-settle on window expiry"; `settleOrder` is seller-only, no keeper | FIX-CODE | S1 | I04 | H | Permissionless settle after the window fits S1; markOrderFulfilled is also seller-only, cover it too. | rechecked 2026-12-14; confirmed-in-code: Marketplace.sol:379 `settleOrder`. With S1 the seller is only an operator: make settle permissionless after the window; scope grown: fulfil |
| D-03 | Commerce | Seller gets nothing when token supported; whole sale to `routeRevenue`; fallback pays seller when unsupported | FIX-CODE | S1 | I03 | H | Fallback pays the seller; contradicts S1. | confirmed-in-code: Marketplace.sol:445-467. Routing is right per S1; the fallback (`safeTransfer(offer.seller)`) must go |
| D-04 | Housing | Housing dispute/checkout automatic settlement not implemented | FIX-DOC | S4 | I20 | L | Housing booking is a Marketplace order (S4); doc design superseded; code part is D-02. | rechecked 2026-12-14; reservations are Marketplace orders under S4; checkOut does not fulfil the order |
| D-05 | Housing | HousingManager as `IDisputeReceiver` with `openReservationDispute` | FIX-DOC | S4 | I20 | L | HousingManager is not an IDisputeReceiver; doc stale. | rechecked 2026-12-14 |
| D-06 | Housing | Hosts list units via `listUnit` | SUPERSEDED-BY-DECISION | S4 | I20 | L | Governance creates units (S4). | not-rechecked; units are created by governance, owner = community |
| D-07 | Commerce | Sellers set dispute window in `createOffer` | SUPERSEDED-BY-DECISION | S1 | I20 | L | Governance sets offers (S1). | not-rechecked; governance sets offers |
| D-08 | Commerce | Seller eligibility configured in Marketplace | SUPERSEDED-BY-DECISION | S1 | I20 | L | No third-party sellers (S1). | not-rechecked; no third-party sellers |
| D-09 | Commerce | Pause/close offers, categories | FIX-CODE | S1 | I03 | M | Governance must be able to take an offer down: updateOffer restricted; purchase does not check community active. | rechecked 2026-12-14; `updateOffer` exists, restrict it in I03; changed from FIX-DOC |
| D-10 | Docs | CLI guide says commerce modules shared across communities | FIX-DOC | - | I20 | L | Commerce modules are per community. | not-rechecked (per-community CommerceLayerFactory) |
| D-11 | Commerce | CommerceDisputes "MVP with admin resolution" status stale | FIX-DOC | - | I20 | L | Status stale. | not-rechecked |
| D-12 | Commerce | `cancelDispute` leaves the order in DISPUTED | FIX-CODE | S1 | I04 | H | cancelDispute leaves the order stuck in DISPUTED. | rechecked 2026-12-14 |
| D-13 | Docs | Layers.md commerce signatures stale | FIX-DOC | - | I20 | L | Signatures stale. | not-rechecked |
| D-14 | Housing | `HousingUnit{..staked..}` struct and lifecycle | SUPERSEDED-BY-DECISION | S4 | I08 | H | Stake/unstake removed by S4. | confirmed-in-code: HousingManager.sol:107 `stablecoin`, :239-257 stake/unstake. Removal is in S4 |
| D-15 | Commerce | "No pre-fulfilment cancel" | FIX-DOC | - | I20 | L | Cancel path exists (cancelFromProduct); doc wrong. | rechecked 2026-12-14; indexer lacks an OrderCancelled handler, so a cancel path exists |
| D-16 | Projects | ProjectFactory status/audit trail claims | FIX-DOC | - | I20 | L | ProjectFactory is a placeholder; doc claims more. Open design, see C3; create() is unrestricted (N-09). | rechecked 2026-12-14; CONSULT C3 |
| D-17 | Docs | `verify:access-wiring` example in MANAGEMENT_TOOLS.md | FIX-DOC | - | I23 | L | Doc example stale. | not-rechecked |
| D-18 | Docs | Runbook routes `/marketplace/offers`, `/housing/reservations` | FIX-DOC | S9 | I24 | L | Runbook routes stale. | not-rechecked |
| M-01 | Projects | `createProject`/`setProjectActive` in Layers.md | KEEP-AS-PLANNED | - | I33 | L | ProjectFactory is a placeholder; project visibility for community projects fits the mission: Planned pending design C3. | rechecked 2026-12-14; ProjectFactory is a registry (D9); CONSULT C3; changed from REMOVE |
| M-02 | Projects | ERC-1155 crowdfunding with milestones | KEEP-AS-PLANNED | S3 | I30 | L | Milestone-based release fits investor protection when done through cohorts, validated by investors/verifiers (I30), not via ERC-1155 crowdfunding. | rechecked 2026-12-14; investing goes through cohorts; changed from SUPERSEDED |
| M-03 | Projects | Projects spawn listings/housing/cohorts | KEEP-AS-PLANNED | - | I33 | L | Projects linked to cohorts/offers/valuable actions fit the mission; unbuilt; part of the C3 design. | rechecked 2026-12-14; CONSULT C3; changed from REMOVE |
| M-04 | Commerce | Buyer `confirmReceipt` releases payment to seller | SUPERSEDED-BY-DECISION | S1 | I20 | L | No seller payee (S1). | not-rechecked; no seller payee |
| M-05 | Commerce | Platform fees `routeFees` | SUPERSEDED-BY-DECISION | S1 | I20 | L | No commission (S1). | not-rechecked; no commission |
| M-06 | Commerce | Seller eligibility | DUPLICATE-OF-D-08 | S1 | I20 | L | Duplicate of D-08. | not-rechecked |
| S-01 | Docs | Marketplace.md says STUB | FIX-DOC | S1 | I20 | L | Doc says STUB; implemented. | not-rechecked |
| S-02 | Docs | HousingManager.md says STUB, truncated struct | FIX-DOC | S4 | I20 | L | Doc says STUB; implemented. | not-rechecked |
| S-03 | Docs | CommerceDisputes.md old `openDispute(communityId...)` | FIX-DOC | - | I20 | L | Old signatures. | not-rechecked |
| S-04 | Docs | CommerceDisputes verifier resolution as future | FIX-DOC | - | I20 | L | Verifier resolution is implemented (jury). | not-rechecked |
| S-05 | Docs | ProjectFactory.md struct/event stale | FIX-DOC | - | I20 | L | Struct/event stale. | not-rechecked |
| S-06 | Docs | Broken links to Marketplace/Housing spec v1 | FIX-DOC | - | I20 | L | Broken links. | not-rechecked |
| S-07 | Docs | Architecture "Projects: fundraising -> investor returns" | FIX-DOC | S3 | I20 | L | Projects fundraising goes through cohorts (S3); rewrite. | rechecked 2026-12-14 |
| S-08 | Docs | IMPLEMENTATION_STATUS says no marketplace/housing/dispute projection | FIX-DOC | - | I22 | L | Status doc stale. | not-rechecked |

### 2.6 New defects exposed by the owner decisions (N)

| ID | Area | Claim | Disposition | S | Issue | Risk | Why (mission criterion) | Note |
|---|---|---|---|---|---|---|---|---|
| N-01 | Commerce | `createOffer` is unrestricted and the caller chooses `stablecoin` and payment path | FIX-CODE | S1 | I03 | H | Unrestricted createOffer with caller-chosen stablecoin. | confirmed-in-code: Marketplace.sol:211-226 no `restricted`; `stablecoin` param :220; used at :328. Restrict to AccessManager (governance / admin) and drop `stablecoin`/`acceptStablecoin` |
| N-02 | Tokens | 1:1 raw-unit mint with no `decimals()` override (18 vs 6) | TEST-FIRST | S2 | I01 | H | Raw-unit mint ignores decimals. | confirmed-in-code by reading: CommunityToken.sol:154-160 `tokensAmount = usdcAmount`. Foundry test with a 6-decimals mock first |
| N-03 | Commerce | Offer `cohortTag` stored, never read | FIX-CODE | S3 | I07 | H | cohortTag stored but never read; S3 wants it used. | confirmed-in-code (contracts): only Marketplace.sol:76,221,243. Indexer/Manager not grepped |
| N-04 | Housing | `stakeForUnit` is a dead-end deposit (pays nothing) | FIX-CODE | S4 | I08 | H | stakeForUnit is a dead-end deposit. | confirmed-in-code: HousingManager.sol:239-257 pulls stablecoin and only records stake |
| N-05 | Tokens | No reserve invariant test (USDC >= totalSupply) | TEST-FIRST | S2 | I01 | H | Owner invariant, new test. | new test, owner decision |
| N-06 | Governance | CommunityRegistry creator is a permanent, unrevokable `communityAdmin` that can repoint any module key; timelock cannot call it | FIX-CODE | S5,S16 | I34 | H | Contradicts S5 (permanent god-admin) and blocks the module-replacement path. | rechecked 2026-12-14: CommunityRegistry.sol:303 (only write), :362,:476,:900; no validation. CONSULT C6 |
| N-07 | Reputation | Aggregated cross-community profile view (SBT/WORK/verifier reputation) | KEEP-AS-PLANNED | S20 | I31 | M | Fits the mission; on-chain data already readable, only the view is missing. | new from owner reading of V24 |
| N-08 | Revenue | `RevenueRouter.withdrawTreasury` (:300) must not touch worker pool or unclaimed entitlements | TEST-FIRST | S19 | I05 | H | Replacement for CommunityVault depends on this guarantee; a Foundry test proves it. | rechecked 2026-12-14: capped by `_treasuryAccrual`, index-based claims; balance is commingled so ECO-06 could drain it |
| N-09 | Projects | `ProjectFactory.create` is unrestricted and not AccessManaged | FIX-CODE | S5,S18 | I33 | M | Anyone can register projects in any community; conflicts with S5. | rechecked 2026-12-14: ProjectFactory.sol:21. CONSULT C3 |
| N-10 | Pausing | Only CommunityToken is pausable; RevenueRouter, TreasuryAdapter, Marketplace, HousingManager, CommerceDisputes, cohort modules are not | FIX-CODE | S16 | I25 | H | Owner D6: all fund-handling modules must be pausable. | rechecked 2026-12-14: grep Pausable/whenNotPaused |
| N-11 | Verification | No incremental way to give verifier power to members; `setVerifierSet` replaces the roster | KEEP-AS-PLANNED | S13 | I27 | M | Peer verification by any member is wanted; an app can drive it once governance has an add path. | rechecked 2026-12-14: VerifierPowerToken1155 mint is role 1001 held by VerifierElection only; VerifierElection.sol:185-223. CONSULT C7 |

### 2.7 Part 2: authority-mode inconsistencies (Appendix F, F-01..F-10)

| ID | Area | Claim | Disposition | S | Issue | Risk | Why (mission criterion) | Note |
|---|---|---|---|---|---|---|---|---|
| F-01 | Manager | Write surfaces never read the mode; in Admin-managed a non-role wallet is offered "create proposal" that cannot execute | FIX-CODE | S5 | I15 | M | S5 requires mode-aware write surfaces. | rechecked 2026-12-14 |
| F-02 | Manager | `RoleChangeForm` skips `canCall`; no draft for AccessManager | FIX-CODE | S5 | I15 | M | Same. | rechecked 2026-12-14 (role-change-form.tsx:91-111) |
| F-03 | Manager | CommunityToken admin has no governance path (raw calldata only); `communityToken`/`accessManager` not in proposal allowlist | FIX-CODE | S5 | I15 | M | Same. | rechecked 2026-12-14 (community-token-panel.tsx:44-52, lib/actions/registry.ts) |
| F-04 | Manager | `ModuleCallForm` never disables on missing role/governor | FIX-CODE | S5 | I15 | M | Same. | rechecked 2026-12-14 |
| F-05 | Manager | Params banner derived from one setter only | FIX-CODE | S5 | I15 | L | Same. | rechecked 2026-12-14 |
| F-06 | Manager | Valuable-action create: `hasGovernancePath` hard-coded true | FIX-CODE | S5 | I15 | L | Same. | rechecked 2026-12-14 |
| F-07 | Manager | Three divergent UI patterns for the same decision | FIX-CODE | S5 | I15 | M | One shared hook. | rechecked 2026-12-14; one shared `useWriteSurface` |
| F-08 | Manager | Direct write without simulation in `ModuleCallForm` | FIX-CODE | S5 | I15 | M | Simulate before write. | rechecked 2026-12-14 |
| F-09 | Manager | `delayed` grants treated as governance; no AccessManager schedule/execute flow | KEEP-AS-PLANNED | S5 | I15 | - | Delayed grants fit the staged lifecycle but nothing uses them yet; revisit if the wizard grants with delay. | rechecked 2026-12-14; no delayed grants are used; revisit if the wizard ever grants with delay; changed from OUT-OF-SCOPE |
| F-10 | Manager | No UI to move Admin -> Governance after deploy | KEEP-AS-PLANNED | S5 | I15 | - | A 'move to governance' action is wanted (staged lifecycle); the script covers it today. | rechecked 2026-12-14; `scripts/hardhat/handoff-community-governance.ts` is the path today; changed from OUT-OF-SCOPE |

### 2.8 Part 2: runbook-by-mode findings (Appendix G, R-01..R-08)

| ID | Area | Claim | Disposition | S | Issue | Risk | Why (mission criterion) | Note |
|---|---|---|---|---|---|---|---|---|
| R-01 | Runbook | Governor cannot queue/execute in Admin-managed on a wizard deploy (timelock roles granted only at governance finalization) | FIX-DOC | S5,S9 | I24 | L | By design (staged lifecycle); runbook marks Gov-only steps. | rechecked 2026-12-14; by design (staged lifecycle). Runbook marks 2.2.4/2.2.5 Gov-only |
| R-02 | Runbook | 2.1.3/2.1.5: metadata/param writes are timelock-only once a timelock is registered, but the Manager offers a direct write in Admin-managed | FIX-CODE | S5 | I15 | M | Manager must match what the contract enforces. | rechecked 2026-12-14; Manager must offer the proposal path (or disable with reason) when a timelock is registered |
| R-03 | Runbook | 2.1.7 pass text says "disabled" but the UI relabels and saves a draft | FIX-DOC | S9 | I24 | L | Pass text stale. | rechecked 2026-12-14 |
| R-04 | Runbook | Admin-managed community has zero voting power unless an initial token amount was minted | FIX-CODE | S5 | I24 | M | Mostly handled by SHI-231; only the Admin-managed no-founder case remains (warn). | rechecked 2026-12-14; wizard warns or requires initial tokens in Admin-managed (no contract change) |
| R-05 | Runbook | 2.4.3 `routeRevenue` has no EOA caller (role 6 held only by Marketplace) | SUPERSEDED-BY-DECISION | S1 | I24 | L | Revenue is exercised by buying an offer. | rechecked 2026-12-14; revenue is exercised by buying an offer, never by a manual `routeRevenue` |
| R-06 | Runbook | 2.5.4 host cannot call `createUnit` | SUPERSEDED-BY-DECISION | S4 | I24 | L | Units are created by governance, owner = community; the guest cancel button is FIX-CODE in I08, not a decision. | rechecked 2026-12-14; units are created by governance/admin, owner = community |
| R-07 | Runbook | 2.3.9 credentials need role 16, which the founder lacks | FIX-CODE | S5 | I24 | M | Role 16 to the admin wallet; note position approval needs ADMIN. | rechecked 2026-12-14; grant role 16 to the admin wallet in the admin-managed wizard/script (existing role, no contract change) |
| R-08 | Runbook | 2.3.1 only creates a pending action; activation needed | FIX-DOC | S9 | I24 | L | Activation step missing in runbook. | rechecked 2026-12-14 |

### 2.9 Counts

Audit findings covered: 141 of 141 (every ID exactly once). Extra tracked rows (N/F/R): 29. DECIDE rows are the consult-owner items of section 5 (each carries a recommendation).

| Disposition | Audit findings (141) | Extra rows (N/F/R) | Previous triage (141) |
|---|---|---|---|
| FIX-CODE | 23 | 17 | 19 |
| FIX-DOC | 86 | 3 | 80 |
| KEEP-AS-PLANNED | 9 | 4 | 0 |
| REMOVE-FROM-DOC | 2 | 0 | 13 |
| DECIDE | 2 | 0 | 7 |
| TEST-FIRST | 5 | 3 | 5 |
| DUPLICATE-OF-x | 4 | 0 | 5 |
| SUPERSEDED-BY-DECISION | 10 | 2 | 12 |
| OUT-OF-SCOPE | 0 | 0 | 0 |
| **Total** | **141** | **29** | **141** |

Rows marked `rechecked 2026-12-14` were re-read in code (`HEAD 7717651`, static reading, nothing executed). Rows still marked `not-rechecked` are FIX-DOC/duplicate rows whose disposition does not depend on code state: the audit already quotes the code and the doc is rewritten to the code anyway.

## 3. Proposed Linear issues (not created)

Common labels: every issue carries one type label (Feature/Improvement/Bug) and one readiness label. Anything changing Solidity also gets `domain:contracts` (skipped by the autonomous loop unless `SHIFT_ALLOW_CONTRACT_ISSUES=true`) and `workflow:needs-spec`. Milestone: lowest open phase, owner to confirm. Shift Manager covers Manager and indexer; docs-only issues go to Shift Protocol. "QA" is the Base Sepolia manual check after redeploy R1. 34 issues (I01..I24 as before, changed ones marked; I25..I34 new from the 2026-12-14 review).

**Protocol (Solidity)**

- **I01 Community token is always USDC-backed and redeems 1:1** (Bug, Shift Protocol; `domain:contracts`, `workflow:needs-spec`). Remove Unbacked mode and unbacked `mintTo`, decimals equal the backing token's, reserve invariant, redemption fee to the treasury. Pause scope follows consult C4 (the pausing work itself is I25). Covers CR-17, ECO-18, ECO-19, N-02, N-05. QA: mint 10 USDC -> 10 community tokens with the right decimals; redeem net of fee; USDC >= supply. Risk: H. Deps: none; tests first.
- **I02 Mint and pay an offer in one transaction** (Feature, Shift Protocol; contracts). One USDC approval, one call mints and pays (S6, no generic execute). QA: a wallet with only USDC buys an offer in one tx. Risk: H. Deps: I01, I03.
- **I03 Marketplace as the community storefront** (Improvement, Shift Protocol; contracts). `createOffer`/`updateOffer` restricted to governance/admin (governance can take an offer down), `purchase` also checks community active (D-09), drop `stablecoin`/`acceptStablecoin`, single payment token, 100% to the RevenueRouter, remove the seller-payout fallback. Covers D-03, D-09, ECO-07, N-01. QA: random wallet cannot create an offer; admin or an executed proposal can. Risk: H. Deps: I01.
- **I04 Order settlement and dispute wiring** (Bug, Shift Protocol; contracts + wizard). Permissionless `settleOrder` AND a way to fulfil (`markOrderFulfilled` is seller-only too; housing `checkOut` must drive it), `cancelDispute` restores a settleable state, wizard/Bootstrap/hardhat lib call BOTH `setDisputeReceiver` and `setJuryConfig` (the jury is off on every deployed community today). Covers D-02, D-04 (code), D-12, P-01. QA: dispute -> jury drawn -> admin finalize completes on a wizard-deployed community; undisputed order settles after the window by any wallet. Risk: H. Deps: I03.
- **I05 RevenueRouter math: tests first, then fix** (Bug, Shift Protocol; contracts). Foundry unit + fuzz + invariant tests (no overpay, no stranded funds, pro-rata, late position claims only post-registration revenue) and a test that `withdrawTreasury` cannot touch worker/investor entitlements (N-08). Fix only what fails. Covers ECO-04, ECO-05, ECO-06, ECO-20, ECO-23 (verification part), N-08. Risk: H. Deps: none; merges before I06/I07.
- **I06 Investor entry: deposit as treasury surplus + investment SBT** (Feature, Shift Protocol; contracts). `depositToTreasury` (nothing minted) + SBT with `weight`; no investor withdrawal; plain risk statement. Investor caps (`maxInvestors`, `minInvestment`, `maxTotalRaise`, `startAt`) are specified here and shipped if sized. Covers ECO-08, ECO-09, ECO-25. Risk: H. Deps: I01, I05; Safe destination from SHI-244..248.
- **I07 `cohortTag` directs the investor-pool share** (Feature; contracts). Semantics per consult C5; wire or hide `COHORT_PRIORITY_SCHEME`/`MAX_INVESTOR_COHORTS_ACTIVE`. Covers N-03, ECO-10, ECO-27. Risk: H. Deps: I03, I05, I06, C5.
- **I08 Housing through the Marketplace; remove stake and stablecoin; Manager cancel button** (Improvement; contracts + Manager). Remove `stakeForUnit`/`unstakeFromUnit`/`stablecoin`, owner = community, fill or drop the dead `orderId`/`orderToReservation` link (P-04), wire housing refund params, Manager "cancel reservation" button (SHI-226; FIX-CODE, not a decision). Covers N-04, D-14, P-02, P-04, R-06. Risk: H. Deps: I03, I04.
- **I09 TreasuryAdapter cleanup and treasury path** (Improvement; contracts). Remove never-emitted `TxBuilt` (+ indexer handler/table), document `capBps` as advisory, point surplus withdrawal at the Safe/TreasuryAdapter path (no duplication of SHI-244..248). Covers ECO-15. Risk: H. Deps: I06, I32 order (S17).
- **I10 Credentials: course verifier approves its own course; reject/withdraw** (Feature; contracts). `approveApplication`/`grantCredential` accept `msg.sender == course.verifier` OR the approver role (fallback); optional restricted `setCourseVerifier`; `rejectApplication`/`withdrawApplication` for credentials and positions; position approval stays ADMIN-gated and separate. Covers CR-01, CR-02. QA: a teacher approves their own course only; a stranger cannot; reject with reason, re-apply. Risk: H (authority, ABI). Deps: none.
- **I11 Params truthfulness and validation** (Improvement; Manager + contracts for validation). Remove the governance and eligibility groups from the Manager Params panel; Governor settings change via the Governor's setters through a proposal (documented); range validation only for params that stay consumed; `minSeniority`/`minSBTs` per consult C1. Covers G-01, G-02, G-04, G-08. Risk: M. Deps: C1.
- **I25 Pause switch on every fund-handling module** (Feature; contracts). Audit result: only CommunityToken is pausable. Add pausing (restricted, governance-held) to RevenueRouter, TreasuryAdapter, Marketplace, HousingManager, CommerceDisputes, InvestmentCohortManager/CohortRegistry where they move or lock funds; route Engagements SBT mints through the registry so `issuancePaused` is honored (V20); verify the module-replacement path (I34). Covers G-28, V20, ECO-16 (token scope per C4), N-10. Risk: H. Deps: none.
- **I26 Voting-power concentration cap (33%)** (Feature; contracts; own spec + independent verifier). MembershipTokenERC20Votes is a plain transferable ERC20Votes, governance can `emergencyBurn` (:139), `mint` is restricted (:77), `_update` self-delegates (:167); so a mint-only cap is insufficient. The spec must cover: (a) cap at mint; (b) cap on transfers via `_update`; (c) clamping vote counting in the Governor to the cap share (needed because burns or supply growth push an account over passively, and because delegated weight bypasses balance caps); (d) bootstrap rule: with very few members a 33% cap is infeasible (3 members at 33.3% each), so a minimum-members threshold below which the cap does not apply. Parameters in ParamController: `MAX_VOTING_SHARE_BPS` (default 3333) and `CAP_MIN_MEMBERS`. Whitepaper: 15% -> 33%, implemented. No sybil-resistance claim beyond the SHI-243 member-SBT gate. Covers G-27. Risk: H. Deps: spec first.
- **I30 Staged release of invested capital by milestones** (Feature; contracts; own spec). Cohort option: part of the invested surplus is released to the community only as milestones are validated by the investors/verifiers; protects investors without guaranteeing returns. Coordinated with SeedCapital/Safe (SHI-244..258), not duplicated. Covers ECO-14, M-02. Risk: H. Deps: I06, Safe; if the spec is not ready at the freeze gate it ships in R2 and stays Planned.
- **I33 ProjectFactory purpose and access control** (Improvement; contracts; design first, consult C3). Restrict `create` (today anyone can register a project, N-09) and decide the struct (cohortId/goal/status/links) or minimal registry. Covers M-01, M-03, D-16, N-09. Risk: M/H. Deps: C3.
- **I34 Registry admin handoff and module replacement path** (Improvement; contracts; consult C6). `communityAdmins` is written only for the creator (CommunityRegistry.sol:303), cannot be revoked, and can repoint any module key (incl. timelock, governor, accessManager) without validation; the timelock cannot call it. Make module replacement governance-held (timelock/AccessManager) with zero-address and code checks. Covers N-06, G-28 (upgrade part). Risk: H. Deps: C6.

**Manager and indexer**

- **I12 Draw the jury from the Manager + indexer-safe ids** (Bug, Shift Manager). The draw must actually get triggered: "Draw jury" button after submit for engagements and a visible "jury not drawn" state for commerce disputes (buttons exist, dead until I04), keeper later; the indexer stores 2^128/2^129-range ids safely (V03, test first; ship before any appeal or jury draw). Covers V01, V03, P-05. Risk: M. Deps: none for the indexer part, I04 for commerce.
- **I13 Appeal panel UI and indexer** (Feature, Shift Manager). `selectAppealJurors`, `voteAppeal`, `resolveExpiredAppeal`; handlers for `AppealJurorsAssigned`/`AppealVoted`. Covers V02. Risk: M. Deps: I12.
- **I14 Hide unconsumed verifier panel params** (Improvement, Shift Manager). Hide `VERIFIER_PANEL_SIZE/MIN` (panel size is per action). Verifier rewards/sanctions are NOT removed: they move to I27..I29. Covers V06. Risk: M.
- **I15 One write-surface pattern for authority modes** (Improvement, Shift Manager). Shared `useWriteSurface`, fixes F-01..F-08, R-02, adds `communityToken`/`accessManager` to the allowlist; Planned: governance-handoff action and delayed grants (F-09, F-10). Risk: M. Deps: none.
- **I16 Manager for the new commerce/token/investor model** (Feature, Shift Manager). Admin offers (direct or proposal), single-token checkout with mint+pay, investor deposit screen with plain risk wording, revenue/treasury integrity view. Covers ECO-21 (view). Risk: M. Deps: R1 ABIs.
- **I17 Indexer fixes for commerce and economy** (Bug, Shift Manager). `OrderCancelled` handler, `ReservationRefunded` not overwriting `cancelled`, dispute states, jury events, revenue double-count (`withdrawTreasury` re-emits `TreasuryAllocated`), `TxBuilt` removal. Covers P-03, P-04, ECO-21 (bug), ECO-15 (indexer). Run `check:events`/`check:compat`. Risk: M. Deps: R1 ABIs.
- **I27 Verifying engagements is a paid valuable action** (Feature; spec first). Governance defines "verify engagements" as a valuable action paying like any other work (position points / WORK), independent from SHI-279. Covers V04 (reward). Risk: M/H. Deps: none.
- **I28 Cumulative verifier reputation = accuracy vs the final outcome** (Feature; indexer + views). Independent from SHI-279; feeds I31. Covers V04 (reputation). Risk: M. Deps: I12/I13 events.
- **I29 Verifier sanction without staking** (Improvement). Policy and UI: lose the verifier power token or get banned (`banVerifiers` exists, ADMIN); no staking/bonding (AGENTS.md). Covers V04 (sanction). Risk: M.
- **I31 Cross-community reputation profile view** (Feature, Shift Manager; indexer). Aggregated public profile of SBTs/WORK/verifier reputation across communities; not a protocol change. Covers V24, N-07. Risk: L/M. Deps: I28.
- **I32 Safe-only treasury in the wizard** (Improvement, Shift Manager). After the Safe path from SHI-244..248 lands, remove the option of an arbitrary EOA as treasury. Covers S17. Risk: M. Deps: SHI-244..248.

**Docs and process**

- **I18 Docs EN: governance, verification, credentials rewrite** (Improvement). All FIX-DOC rows tagged I18; CommunityRegistry/ParamController wording per S10, D4 doc. Risk: L. Deps: none.
- **I19 Docs EN: token, revenue, cohorts, treasury, investor risk wording** (Improvement). Reword "guaranteed Target ROI" to a recovery target, strip ROI-timing projections, rewrite CommunityVault -> RevenueRouter and TreasuryController -> Safe/TreasuryAdapter (S19). Risk: L. Deps: I01..I09.
- **I20 Docs EN: marketplace, housing, disputes, projects** (Improvement). Includes removing the unimplemented `appealDispute`/`autoResolveExpiredDispute` snippets and re-wording the Kleros/Aragon text as non-committal until consult C2; check Marketplace.md:117-119,180 (seller tiers/reputation) against S1. Risk: L. Deps: I03, I04, I08.
- **I21 Docs ES sync** (Improvement). Syncs I18..I20 to `docs/ES`. Risk: L.
- **I22 Docs: Planned labels and removal of contradicted promises** (Improvement). Every KEEP-AS-PLANNED row gets an explicit "Planned" label with its issue link (or backlog marker); remove only the promises that contradict a decision (REMOVE-FROM-DOC rows); Whitepaper voting cap 33% (S11). Risk: L.
- **I23 Off-ramp playbook and batching design note** (Feature). S6/S7, no provider, no code. Risk: L.
- **I24 Wizard prerequisites and runbook update (run once)** (Improvement). R-04 warning, role 16 to the admin wallet (R-07), runbook per section 4.6, executed once after R1. Risk: M. Deps: everything else; automation is SHI-278.

## 4. Execution plan

### 4.1 Principles

- Contracts are not upgradeable: each redeploy invalidates manual validation. **Plan: one redeploy (R1)**, preceded by a contract freeze; R2 is a contingency for defects found during the single runbook run, and for specs not ready at the freeze (I30, I33, I34 if their consult items are unanswered).
- Tests first (strict TDD): every contract issue starts with its red Foundry test; TEST-FIRST items (ECO-04/05/06, N-02, N-05, N-08, ECO-19, V03) gate whether a fix issue is real.
- High-risk issues each get their own commit slice (~400 lines), an independent verifier and the mandatory separate-session completeness audit. The owner opted out of native per-PR review: the plan does not start it.
- Do not duplicate SHI-279 (merge first), SHI-244..258 (Safe, SeedCapital), SHI-278 (runbook automation).
- **The Safe comes first (S17).** There is no launch without it. Order: SHI-244..248 (Safe path) -> I09 and I32 (drop the arbitrary-EOA treasury) -> freeze gate -> R1. Until then the staging setup uses the deployer EOA as treasury, labeled "staging only, not launchable"; the runbook run happens after the Safe path exists so the treasury steps are validated against a Safe.

### 4.2 Batches

| Batch | Content | Parallel? | Depends on | Redeploy | Work units (~400 lines) | Verifier |
|---|---|---|---|---|---|---|
| B0 Tests first | Red tests: I05 (incl. N-08), I01 decimals + reserve invariant + fee, V03 indexer id; I26 and I30 specs written | 3 worktrees | none | no | 6 | no |
| B1 Independent app/doc work | I12 (indexer part), I13, I14, I15, I18, I22, I23, I27/I28/I29 specs | yes, separate worktrees | none | no | 14 | no |
| S0 Safe path | SHI-244..248 (not in this plan) | external | none | no | external | external |
| C1 Token + storefront | I01 -> I03 -> I04 -> I02 (same files, sequential) | no | B0 | feeds R1 | 11 | yes (high) |
| C2 Revenue and investors | I05 fix -> I06 -> I07 | sequential | I03 interface for I07, C5 | feeds R1 | 8 | yes (high) |
| C3 Housing | I08 contracts | yes after I03 | I03, I04 | feeds R1 | 2 | yes (high) |
| C4 Credentials and params | I10, I11 contract part | yes, independent files | none | feeds R1 | 5 | yes (I10 high) |
| C5 Treasury | I09 | yes | I06, S0 | feeds R1 | 1 | yes (high) |
| C6 Authority and pause | I25 (pause on all fund modules + issuance bypass), I34 (after C6 consult) | after C1..C3 interfaces settle (touches the same modules) | I03, I08, consult C6 | feeds R1 | 5 | yes (high) |
| C7 Voting cap | I26 (Governor + token + ParamController) | yes, disjoint files | spec | feeds R1 | 5 | yes (high, own spec) |
| C8 Verifier incentives | I27 (valuable action config + engagement flow), I29 | yes | specs | feeds R1 if sized | 2 | yes if contract change |
| C9 Staged release | I30 | after I06 | I06, S0, spec | R1 only if ready, else R2 | 5 | yes (high) |
| C10 ProjectFactory | I33 | after C3 consult | consult C3 | R1 only if answered | 2 | yes |
| Freeze gate | merge SHI-279 first, merge C1..C10 into the integration branch, `pnpm forge:test`, `pnpm forge:cov`, `pnpm cov:gate`, indexer `check:events`/`check:compat` | - | C1..C10, S0 | - | 1 | spot check |
| **R1 Redeploy** | Base Sepolia deploy, regenerate ABIs, wizard executor wiring (`setDisputeReceiver`, `setJuryConfig`, housing params, roles, pause roles), Railway indexer re-point, addresses recorded | - | freeze gate | **1** | 1 | - |
| M1 App follow-ups | I16, I17, I28, I31, I32, I08 Manager part (cancel button), I24 wizard changes | yes, separate worktrees | R1 ABIs | no | 14 | no |
| D1 Docs on frozen contracts | I19, I20 (I18, I22 already done), then I21 ES | I19/I20 parallel, I21 last | freeze gate | no | 11 | no |
| **Runbook** | I24 manual run, once, on the final deploy | - | R1, M1, D1, Safe | contingency R2 | 2 | - |

Total about 77 work units (contracts ~44, Manager/indexer ~21, docs ~12). Parallelism rule: two writers never touch the same files. C1 files (CommunityToken, Marketplace, CommerceDisputes), C2 (RevenueRouter, CohortRegistry, InvestmentCohortManager), C4 (CredentialManager, PositionManager, ParamController) and C7 (Governor, MembershipToken) are disjoint; C6 touches several modules and runs after C1..C3 settle.

### 4.3 Redeploy batches

One planned (R1), valid only if C1..C8 plus SHI-279 and the Safe path are merged; any contract defect found afterwards is queued for R2, never patched into R1. C9/C10 enter R1 only if their spec and tests are ready at the freeze gate.

### 4.4 High-risk handling

Independent verifier (separate session) for C1, C2, C3, C5, C6, C7, C9 and I10 with the whole spec list, the baseline commit and probe commands; one correction batch, one recheck. Each commit carries its `Risk:` line; contracts, authority wiring, ParamController policy, treasury paths, deploy flows and indexer event compatibility are always high. I26 and I10 each get their own spec and verifier.

### 4.5 Docs EN/ES and follow-ups

EN rewrites that describe frozen behavior wait for the freeze gate (I19, I20); Planned labels and contradiction removals (I18, I22) start immediately. ES sync (I21) runs last. Indexer follow-ups need R1 ABIs; I15 does not.

### 4.6 Runbook (run once, after R1 + M1 + D1 + Safe) and what changes

Add an Admin-managed variant after 2.1.5 and mark Gov-only steps. Changes per step (Appendix G): 2.1.3/2.1.5 and 2.1.7 (R-02, R-03); 2.1.6 handoff is the transition; 2.2.2 requires initial tokens or warns (R-04); 2.2.4/2.2.5 Gov-only (R-01); 2.3.1 add activation step (R-08); 2.3.9 grant role 16 first, and a course verifier approves its own course (R-07, S14); 2.4.3 replaced by "buy an offer, then claim" (R-05, S1); 2.4.1/2.4.2 rewritten for backed-only token, atomic mint+pay and investor deposit with SBT weight (S2, S3); treasury steps use the Safe (S17); 2.5.1 offers created by admin/proposal only (S1); 2.5.2 purchase in community tokens, settle by anyone after the window (D-02); 2.5.3 disputes work on a wizard deploy including the jury draw (P-01); 2.5.4 unit created by governance, reservation through the Marketplace (S4); 2.5.5 guest cancels from the Manager (SHI-226 button); new steps: pause/unpause a fund module (S16), voting-cap rejection at mint/transfer (S11). Automation stays in SHI-278.

## 5. Owner answers applied and items to consult

Answered 2026-12-14 and now in the register/issues: D1 -> S10/I11; D2 -> S11/I26; D3 -> S13/I27-I29 (+I14); D4 -> S14/I10; D5 -> S15/I30; D6 -> S16/I25 (transfer-freeze scope still open: C4); D8 -> S17 (dependency, plan order above); D9 -> S18 (open design: C3). D7 is still open: C5.

### Consult owner (recommendation, max 2 lines each)

- **C1 `minSeniority`/`minSBTs` (G-08).** Enforce as an eligibility gate on submit/propose, or remove? Recommend remove/hide now: an SBT-count gate conflicts with open submission (V12) and SHI-243's member gate already covers entry; revisit if spam shows up.
- **C2 Commerce dispute appeal.** docs/EN names no external provider as a plan, only illustrative Kleros/Aragon text and an `appealDispute` snippet that does not exist. Add an internal appeal round (like Engagements) or an external-provider hook? Recommend internal round with a larger panel (consistent with Shift's own juries), external hook as a later option.
- **C3 ProjectFactory (D9).** Option A: extend the struct with `cohortId`, goal, status, links and restrict `create` to governance/admin, so a project is the visible anchor for its cohort and valuable-action collection. Option B: keep the registry minimal and let apps build on top. Recommend A, small. Housing timeshare stays a recorded design option (S4).
- **C4 Pause and transfers (ECO-16).** Pause halts mint/redeem/treasury withdrawal today. Freezing transfers also freezes router payouts in the community token (S1) and adds no reserve protection. Recommend no transfer freeze; document it.
- **C5 `cohortTag` and investment SBT (D7).** Tagged revenue goes through the waterfall; the investor-pool share goes to the tagged cohort first, spillover after it recovers. The investment SBT mints no membership tokens by default. Confirm?
- **C6 CommunityRegistry admin (N-06).** The creator is a permanent, unrevokable admin able to repoint any module key; the timelock cannot call it. Recommend making module replacement governance-held at handoff, with zero-address/code checks (I34).
- **C7 Peer verification roster.** No built-in way to give verifier power to all members (`setVerifierSet` replaces the roster). Recommend an incremental add/remove path for governance so apps can onboard members as verifiers; no "everyone is a verifier" default.
