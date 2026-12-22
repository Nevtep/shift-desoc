# SHI-216 Verifier elections

> Superseded (2026-12-12): elections run on chain in VerifierElection (createElection, applyAsCandidate, vote, finalize), so the "not on chain" page no longer applies, see odd/tasks/shi-225-verifier-election-lifecycle.md

Branch: feat/SHI-216/verifier-elections (off ia/develop). Runners: vitest (web, indexer).

## Specs
- S1: Confirm what `VerifierElection.sol` implements; record the decision.
- S2: Manager route `/communities/[communityId]/verification/elections` shows applied verifier sets (size, total power, reason CID, block) with the current one marked, from a new indexer endpoint `/communities/:id/verifier-set-updates`.
- S3: The page states plainly that open/apply/vote/finalize is not on chain. No fabricated state. EN/ES.

## Tasks
- T1 (S2): indexer `verifiers/elections.ts` + endpoint. T2 (S2,S3): web lib, i18n, container, page, header link. Inline.

## Decisions
- Contract check (S1): `VerifierElection` exposes only `setVerifierSet`, `banVerifiers`, `unbanVerifier`, `adjustVerifierPower` (all `restricted`) and views. No createElection, candidate application, voting or finalize exist. The Flows.md "Verifier Elections" lifecycle is doc-only.
- Contracts are out of scope for this session: the lifecycle is tracked as a separate Protocol issue (domain:contracts). Until then the Manager shows the real outcome (the applied set) and assignment stays with SHI-136/137.

## Log
- L1: SHI-216 asks for open/apply/vote/finalize from the Manager; the issue itself says to confirm the contract first and record the decision if doc-only.
Risk: none (read-only view, new endpoint, no writes). Follow-up Protocol issue: SHI-225.
