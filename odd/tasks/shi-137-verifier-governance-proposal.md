# SHI-137 Verifier changes through governance proposals
Branch: feat/SHI-137/verifier-governance-proposal (stacked on feat/SHI-136/verifier-admin, PR #105). Runner: vitest.

## Specs
- S1: When the wallet cannot call VerifierElection directly (canCall not `verified`) and the community has a governor, the verifier admin panel prepares the exact call as a `module_call` proposal draft instead of executing.
- S2: Calldata is the same `buildVerifierCall` output used for direct execution and must encode against the VerifierElection ABI.
- S3: The proposal summary/title is generated from the diff; `setVerifierSet` warns it replaces the whole set and lists Added/Changed/Removed.
- S4: Directly authorized wallets keep executing directly; no governor and no authority means disabled with the authority reason.
- S5: If the draft cannot be stored the panel says so (no silent failure). EN/ES strings.

## Tasks
- T1 (S2,S3): `describeVerifierCall` + ABI encoding test. Inline.
- T2 (S1,S4,S5): panel `proposal` prop, per-function routing, labels. Inline.
- T3 (S1): `useVerifierGovernanceProposal` hook wires `persistModuleCallDraft` to the container. Inline.

## Decisions
- No "pending proposal" badge: it would need an indexer projection of proposal calldata; deferred, link-only for now.
- Reuses the existing `module_call` draft pipeline; no changes to the proposal builder.

## Log
- L1: SHI-137 spec from Linear: prefilled proposals for verifier/VPT changes in governance-managed communities.
- Verification: web unit tests for verifiers pass.
Risk: item 2 (UI authority routing only; the contract still enforces).
