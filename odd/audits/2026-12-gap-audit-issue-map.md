# Gap audit: issue map (I## -> Linear)

Maps the proposed issues of `odd/audits/2026-12-gap-audit-triage.md` (section 3) to Linear (team SHI).
Created on 2026-12-14. Fix-pass issues sit in milestone "Phase 7 — Safe treasury custody"; backlog issues (I36..I40) have no milestone because no later milestone exists.

## Created (30)

| I## | Linear | Title | Project | Type / readiness |
|---|---|---|---|---|
| I01 | SHI-280 | Community token is always USDC-backed and redeems 1:1 | Shift Protocol | Bug, needs-spec, contracts |
| I05 | SHI-281 | RevenueRouter math: tests first, then fix | Shift Protocol | Bug, needs-spec, contracts |
| I10 | SHI-282 | Credentials: course verifier approves its own course; reject/withdraw | Shift Protocol | Feature, needs-spec, contracts |
| I11 | SHI-283 | Params truthfulness: remove minSeniority/minSBTs | Shift Protocol | Improvement, needs-spec, contracts |
| I25 | SHI-284 | Pause switch on every fund-handling module | Shift Protocol | Feature, needs-spec, contracts |
| I26 | SHI-285 | Voting concentration: 33% holdings cap and 51% quorum | Shift Protocol | Feature, needs-spec, contracts, governance |
| I34 | SHI-286 | CommunityRegistry per-community admin handoff | Shift Protocol | Improvement, needs-spec, contracts, governance |
| I33 | SHI-287 | ProjectFactory: extended struct and restricted create | Shift Protocol | Improvement, needs-spec, contracts |
| I03 | SHI-288 | Marketplace as the community storefront | Shift Protocol | Improvement, needs-spec, contracts |
| I06 | SHI-289 | Investor entry: deposit plus investment SBT | Shift Protocol | Feature, needs-spec, contracts, treasury |
| I04 | SHI-290 | Order settlement and dispute wiring | Shift Protocol | Bug, needs-spec, contracts |
| I02 | SHI-291 | Mint and pay an offer in one transaction | Shift Protocol | Feature, needs-spec, contracts |
| I07 | SHI-292 | cohortTag directs the investor-pool share (waits on C5) | Shift Protocol | Feature, needs-spec, contracts |
| I30 | SHI-293 | Staged release of invested capital by milestones | Shift Protocol | Feature, needs-spec, contracts, treasury |
| I09 | SHI-294 | TreasuryAdapter cleanup | Shift Protocol | Improvement, needs-spec, contracts, treasury |
| I35 | SHI-295 | Commerce disputes: refund policy plus optional ERC-792 arbitrator hook | Shift Protocol | Feature, needs-spec, contracts |
| I08 | SHI-296 | Housing through the Marketplace | Shift Protocol | Improvement, needs-spec, contracts |
| I27 | SHI-297 | Verifying engagements is a paid valuable action | Shift Protocol | Feature, needs-spec, contracts |
| I29 | SHI-298 | Verifier sanction without staking and incremental roster | Shift Protocol | Improvement, needs-spec, contracts |
| I12 | SHI-299 | Draw the engagement jury; 2^128-safe juror ids in the indexer | Shift Manager | Bug, needs-spec, manager, indexer |
| I14 | SHI-300 | Hide unconsumed verifier panel params | Shift Manager | Improvement, agent-ready, manager |
| I15 | SHI-301 | One write-surface pattern for authority modes | Shift Manager | Improvement, needs-spec, manager, governance |
| I28 | SHI-302 | Cumulative verifier reputation (accuracy) | Shift Manager | Feature, needs-spec, manager, indexer |
| I32 | SHI-303 | Wizard: require a Safe as the treasury | Shift Manager | Improvement, needs-spec, treasury, manager |
| I40 | SHI-304 | "Move to governance" action in the Manager | Shift Manager | Improvement, backlog |
| I39 | SHI-305 | AccessManager delayed grants flow in the Manager | Shift Manager | Improvement, backlog |
| I36 | SHI-306 | Verifier terms, re-election and activation guards | Shift Protocol | Improvement, backlog, contracts |
| I37 | SHI-307 | Credential validity and expiry, position terms and slots | Shift Protocol | Improvement, backlog, contracts |
| I38 | SHI-308 | Community templates, transitions and alliance benefits | Shift Protocol | Feature, backlog, contracts |
| I13 | SHI-309 | Appeal panel UI and indexer handlers | Shift Manager | Feature, needs-spec, manager, indexer |

## Not created yet (10)

Linear refused further creation: "You've exceeded the free issue limit for this workspace." These need a plan upgrade or freed capacity, then creation from section 3 of the triage doc.

| I## | Title | Project | Blocked by (after creation) |
|---|---|---|---|
| I16 | Manager for the new commerce, token and investor model | Shift Manager | SHI-280, SHI-288, SHI-289, SHI-291 |
| I17 | Indexer fixes for commerce and economy (the `OrderCancelled` projection and `ReservationRefunded` not overwriting `cancelled` are fixed in a separate PR, branch `fix/copilot-pr148-comments`; I17 keeps the remaining items) | Shift Manager | SHI-290, SHI-294, SHI-295 |
| I18 | Docs EN: governance, verification and credentials | Shift Protocol | none |
| I19 | Docs EN: token, revenue, cohorts, treasury, investor risk wording | Shift Protocol | SHI-280..SHI-296 (I01..I09) |
| I20 | Docs EN: marketplace, housing, disputes and projects | Shift Protocol | SHI-288, SHI-290, SHI-295, SHI-296 |
| I21 | Docs ES sync | Shift Protocol | I18, I19, I20 |
| I22 | Docs: Planned labels linked to tracked issues | Shift Protocol | none |
| I23 | Off-ramp playbook and batching design note | Shift Protocol | none |
| I24 | Wizard prerequisites and runbook update (run once) | Shift Manager | everything else; automation is SHI-278 |
| I31 | Cross-community reputation profile view | Shift Manager | SHI-302 |

## Overlaps with existing issues (linked in descriptions, not duplicated)

SHI-244..248 (Safe treasury), SHI-83 and SHI-85 (registry module replacement, upgradeability), SHI-226 (housing cancellation), SHI-243 (member-SBT gate), SHI-260 (Academy credentials), SHI-278 (runbook automation), SHI-279 (engagement reputation). SHI-239 and SHI-242 have no overlap.

## Review gates

Copilot reviews are requested per area, not per PR. Issue PRs merge into an area branch without Copilot; one independent verifier per area for high-risk contract areas, not per issue.

| Area | Scope | Issues |
|---|---|---|
| A1 | Token, storefront, disputes | I01, I02, I03, I04, I08, I35 |
| A2 | Revenue, investors, treasury | I05, I06, I07, I09, I30 |
| A3 | Authority, governance, verification | I10, I11, I25, I26, I33, I34, I27, I29 |
| A4 | Manager/indexer follow-ups after the redeploy | I12-I17, I24, I28, I31, I32 |

## Addenda from the PR #148 Copilot review

- I26 (SHI-285): zero-value transfers must not re-delegate a holder who deliberately undelegated.
- I34 (SHI-286): the batch `setModuleAddresses` must reject fixed-module keys.
