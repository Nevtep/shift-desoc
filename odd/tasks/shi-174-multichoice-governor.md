# SHI-174 Multi-choice proposals: nested action bundles per option, winner-only execution

Objective: multi-choice proposals inside ShiftGovernor (Option B, no external counter); each option is a complete action bundle; only the winning bundle is queued and executed through the community timelock.
Branch: feat/SHI-174/multichoice-governor (base ia/develop). Delivery: work-unit commits, PR to ia/develop. Test runner: forge test (contracts), pnpm --filter @shift/web test:unit (web).
Risk: item 2/3/4 (governance authority, public ABI, execution ordering) -> high.

## Specs
- S1 `proposeMultiChoice(address[][] targets, uint256[][] values, bytes[][] calldatas, string description)`; numOptions derived from outer length, 2..10; every inner bundle non-empty and aligned; zero-address targets and targets equal to the Governor rejected.
- S2 The proposal is a standard OZ proposal over one non-executable envelope action embedding `optionsHash = keccak256(abi.encode(targets, values, calldatas))`; bundles stored immutably under the proposalId; a dedicated event exposes the nested bundles.
- S3 `castVoteMultiChoice(proposalId, uint256[] weights, string reason)`: weights.length == numOptions, sum == 1e18; power from `getVotes(msg.sender, proposalSnapshot)`; double vote, zero power, wrong mode rejected; credited per option so the sum equals the snapshot power (remainder to the largest weight, lowest index on tie); binary `castVote` rejected on multi-choice proposals.
- S4 Quorum counts participating snapshot power once per voter; Succeeded iff quorum reached and participation > 0; winner = highest tally, lowest index on tie.
- S5 `queue` resolves and freezes the winner and schedules ONLY the winner bundle in the timelock; `execute` runs all calls of the winner atomically and none of the losers; proposalId unchanged; cancel works; `MultiChoiceWinnerSelected` emitted on queue.
- S6 Ordinary `propose` is unchanged (whole batch executes). External CountingMultiChoice, `multiCounter`, `initCountingMulti`, `setCountingMulti` and arbitrary-weight API are removed.
- S7 `GovernanceLayerFactory` deploys no counter; `CommunityRegistry.countingMultiChoice` stays zero.
- S8 DraftsManager escalates multi-choice drafts with an ordered ActionBundle[] and no redundant numOptions; binary escalation unchanged.

## Tasks
- T1 (S1-S6) ShiftGovernor internal multi-choice + Foundry tests. Route: inline.
- T2 (S6-S7) Remove CountingMultiChoice, factory/scripts/ABIs/docs. Route: inline.
- T3 (S8) DraftsManager nested bundles + tests. Route: inline.
- T4 Compiled ABIs for apps/web and indexer event handlers; docs EN/ES.

## Log
- L1 2026-12-12 Source: Linear SHI-174 (full text is the spec). Owner decision: Option B, per-proposal type, no wizard flag.
- L2 2026-12-12 T1-T4 done. T1 1913bec, T3 7406931, T2 65bc752, T4 1da9af6 + docs commit. Foundry full suite: 539 passed. Web unit: 485 passed. Indexer check:events passed (check:compat needs COMMUNITY_REGISTRY_ADDRESS, not run).
- L3 Risk: item 2/3/4 (governor voting and execution, public ABI change, indexer event contracts). Native assess: risk high, review_due=high_risk. Review consent is the user's; left pending (not started autonomously).
- L4 Follow-ups: factories/Governor must be redeployed on Base Sepolia once together with SHI-210 (single gas-conservative redeploy); indexer needs a reindex because proposals gained multiChoiceBundles/multiChoiceOptionsHash/multiChoiceWinner.
