# SHI-216 (part 1) Election lifecycle indexer
Branch: feat/SHI-216/election-indexer (off ia/develop, after SHI-225 #141). Runner: vitest (indexer).

## Specs
- S1: Project `ElectionCreated`, `CandidateApplied`, `ElectionVoteCast`, `ElectionFinalized` into `verifier_elections`, `election_candidates`, `election_votes`.
- S2: A vote adds its weight to the candidate tally exactly once (the contract allows one vote per wallet); replays change nothing.
- S3: `/communities/:id/elections` returns elections newest first with a derived phase (applying, voting, awaiting_finalize, finalized, using the contract's boundaries), candidates by tally with `elected` flags, winners, term end and voter count.
- S4: `check:events` stays green; the ABI compatibility test covers the new events.

## Decisions
- The contract views (`getElection`, `getCandidates`, `tally`, `hasVoted`, `electionCount`) are chain checks; the indexer derives the same data from events so the Manager does not need an RPC read per election. Weight = `getPastVotes` at the snapshot is already inside `ElectionVoteCast.weight`.
- Phase is derived at read time from the clock because no event fires when a window closes.
- Part 2 (Manager actions) lands in a separate PR stacked on this one.

## Log
- L1: Coordinator: "indexer projection of ElectionCreated, CandidateApplied, ElectionVoteCast, ElectionFinalized plus routes (views ...; check:events must stay green)".
Risk: item 1 (new tables only) and item 3 (adds an endpoint; existing payloads unchanged).
