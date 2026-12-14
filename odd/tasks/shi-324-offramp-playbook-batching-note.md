# SHI-324 Off-ramp playbook and batching design note (no provider, no code)

- Objective: two documents: (1) a playbook that walks a community admin from a redemption to local currency using only documented steps; (2) a design note explaining why Shift has no generic `execute` and which batching mechanisms are used instead.
- Linear: SHI-324 (I23; decisions S6 batching, S7 off-ramp). Branch: `docs/SHI-324/offramp-batching` from `ia/develop`.
- Delivery strategy: `ask-on-risk`; one docs PR, two commits (playbook, then design note).
- Test runner: none (docs only). Structural readback and a link/grep check (see Checks). Strict TDD does not apply to passive documentation; the check script below is the proportionate verification.
- Status: SPEC (no documents written by this file). Passive documentation: no native review expected.

## Problem

- Owner S7: converting treasury USDC into real-world spending is outside the contracts and is undocumented. Owner S6: batching decision is not written down; contributors keep proposing a generic `execute` on `CommunityRegistry`.
- Current building blocks (verified): `TreasuryAdapter` validates spends and builds Safe-ready payloads but is not a wallet or executor (contracts/modules/TreasuryAdapter.sol: `validateSpend` :105, `buildERC20TransferTx` :123, `maxSpendPerTx` :97; allowlists `setTokenAllowed`/`setDestinationAllowed` :68-74); the Manager treasury page previews payloads (apps/web/components/economy/treasury-panel.tsx); AGENTS.md: "TreasuryAdapter validates policy and builds Safe-ready payloads; it is not a treasury wallet or spend executor." The Safe path is SHI-244..248 (not duplicated).

## Scope

Two Markdown documents under `docs/EN` and their `docs/ES` counterparts. No contract, Manager or indexer change.

## Non-goals

- Recommending, integrating or comparing any off-ramp provider (owner: "no provider recommended, no code"); legal or tax advice (the playbook says custody, KYC and terms vary by provider and need legal review).
- Building the Safe flow (SHI-244..248), a redemption batcher contract, or EIP-5792 support in the Manager (the latter is covered where it matters by SHI-319 S3 checkout).
- Fiat price or exchange-rate guidance.

## Specs

- S1. Owner decision S7, verbatim: "Converting treasury USDC into real-world spending is external to the contracts: document a process (proposal -> TreasuryAdapter validates -> Safe executes -> USDC to the operator's off-ramp account), custody/KYC/terms vary by provider and need legal review, no provider recommended, no code."
- S2. Playbook file `docs/EN/guides/Off-Ramp-Playbook.md` (ES: `docs/ES/guides/Off-Ramp-Playbook.md`) contains, in this order: purpose and scope; actors (community admin/governance, Safe signers, off-ramp operator account owner); preconditions (token backed 1:1, treasury is a Safe, destination allowed in `TreasuryAdapter`, token allowed, per-tx cap known via `maxSpendPerTx`); the end-to-end procedure as numbered steps (see S3); what can go wrong (destination not allowed, cap exceeded, Safe threshold not met, provider rejects the deposit, wrong network/token) with the on-chain evidence for each step; a compliance box: "Custody, KYC/AML and terms differ per provider and per country and need legal review before the community uses one; this playbook names no provider"; evidence to record per conversion (tx hashes, Safe tx hash, amounts, provider reference kept off-chain).
- S3. Procedure (each step names the surface and the evidence): (1) a member redeems community tokens 1:1 into USDC where applicable (CommunityToken `redeem`, fee goes to the treasury) the Safe redeems the community tokens it received from the RevenueRouter through `CommunityToken.redeem` to obtain USDC (the token is reserve-only: there is no surplus to withdraw from it; investor USDC went directly to the Safe or a cohort escrow); (2) a governance spend proposal executed through the Timelock and the Safe (SHI-248) authorizes (in Admin-managed staging, an admin action through the Manager write-surface of SHI-301); Safe spend limits are optional per community and OFF by default, so no window override is needed; it authorizes sending USDC to the operator's off-ramp account; (3) `TreasuryAdapter.validateSpend(token, to, amount)` must return ok (destination allowlisted, token allowed, amount within cap) and `buildERC20TransferTx` produces the payload; (4) the Safe signers review and execute the payload (Safe executes, never the adapter); (5) the USDC arrives at the operator's off-ramp account; (6) the operator converts to local currency under the provider's terms (outside Shift); (7) the admin records the evidence in the community's records. Step 1 distinguishes the two sources of funds; it never promises that every member can cash out: members' redemption returns USDC to the member's own wallet, the off-ramp from there is the member's own business.
- S4. Honesty rules for the playbook: no yields, no exchange rates, no timing promises for providers; no statement that a provider is safe or compliant; `TreasuryAdapter` is described as policy validation and payload builder only; the "1 spend/week, 10%" claim is NOT used (owner D5: removed); `capBps` is described as advisory validation (SHI-294 wording).
- S5. Batching design note `docs/EN/guides/Batching-Design-Note.md` (ES counterpart) records the decision and rationale. Owner decision S6 verbatim: "No generic `execute` on CommunityRegistry. Use purpose-built atomic functions, EIP-5792 wallet batching, Governor multi-call proposals, Safe MultiSend, OpenZeppelin Multicall inside one contract where needed." Required content: (a) why no generic `execute` in `CommunityRegistry`: with an arbitrary call forwarded by the registry, `msg.sender` seen by the target is the registry, so `msg.sender`-based gates (`CredentialManager.isMember`, AccessManager `canCall`/roles, `Roles` checks) would see the registry instead of the user and either fail or, worse, pass because the registry holds roles; it would also make the registry a confused-deputy that any restricted-function caller can steer; (b) the four mechanisms with when to use each and an example per mechanism: purpose-built atomic function (token flows: mint+pay in one transaction, SHI-291; investor deposit + SBT, SHI-289), EIP-5792 `wallet_sendCalls` for UI-level batching of user-signed calls (approve + call; feature-detect `wallet_getCapabilities`, fall back to two transactions), Governor multi-call proposals (several actions in one proposal, `ShiftGovernor.propose` with arrays) and Safe MultiSend for admin batches, OpenZeppelin `Multicall` inside one contract when the same contract's own functions are batched (note `delegatecall` keeps `msg.sender`, and the contract must be written for it); (c) a decision table "I want to ... use ..."; (d) explicit non-recommendations (no meta-transactions/relayer in scope; no new generic forwarder).
- S6. Cross-references: both documents link to each other, to `docs/EN/contracts/TreasuryAdapter.md`, `docs/EN/contracts/CommunityToken.md` and `docs/EN/contracts/CommunityRegistry.md` only where those pages exist and are correct after the FIX-DOC issues (verify links; do not edit those pages here).
- S7. Both documents carry a status header: "Process description; not legal, tax or financial advice. Contract behavior is as of the deployed ABIs on the date shown" and the date; the playbook states that the Safe path depends on SHI-244..248 and, until it lands, the staging treasury is an EOA labeled "staging only, not launchable".
- S8. Language: English first, Spanish version translated faithfully (neutral register); identical section structure so a diff of headings matches.

## Tasks

- T1 (S2-S4, S7). Write the playbook (EN). Route: inline. Risk: none (passive docs); content review for S4 honesty rules.
- T2 (S5, S7). Write the batching design note (EN). Inline.
- T3 (S6). Cross-reference pass and link check.
- T4 (S8). ES versions.
- T5. Linear QA note: "Docs review: the playbook walks an admin from a redemption to local currency using only documented steps."

Edit surfaces (declared): `docs/EN/guides/Off-Ramp-Playbook.md`, `docs/ES/guides/Off-Ramp-Playbook.md`, `docs/EN/guides/Batching-Design-Note.md`, `docs/ES/guides/Batching-Design-Note.md` (all new). No other file; in particular not `docs/EN/contracts/*` (owned by FIX-DOC issues I18-I22) nor the runbook (SHI-327).
Dependencies: none for writing. Facts to re-check at write time against `ia/develop` after the contract issues merge: `CommunityToken` function names (SHI-280), `TreasuryAdapter` after SHI-294, Safe flow naming (SHI-244..248).

## Checks

- Structural readback of both documents; heading parity EN vs ES (`diff <(rg '^#' docs/EN/guides/Off-Ramp-Playbook.md | sed 's/[^#]//g') <(rg '^#' docs/ES/guides/Off-Ramp-Playbook.md | sed 's/[^#]//g')`).
- Forbidden-content grep (no provider names, no yield or ROI wording): `rg -in "kleros|moonpay|coinbase|binance|ramp network|transak|guaranteed|apy|roi" docs/EN/guides/Off-Ramp-Playbook.md docs/EN/guides/Batching-Design-Note.md` must return nothing, except neutral mentions of EIP numbers.
- Link check: every relative link in both documents resolves (`rg -o "\]\((?!http)[^)]+\)"` list checked against the file system).
- `gentle-ai review assess` is expected to report passive; if it reports `review_due`, do not answer any consent prompt and tell the parent.

## Open questions

- None blocking. Default: place the notes under `docs/EN/guides/` (existing guides folder with sibling runbooks) rather than a new `design/` folder.

## Log

- L1 (2026-12-14, owner request via triage): "A playbook describing how a community converts USDC to local currency (off-ramp) and a design note on batching redemptions, without choosing a provider and without code. Aligned with the always-backed token (S6) and the Safe treasury (S7)." Decisions S6 (batching) and S7 (off-ramp) as quoted in S1 and S5.
- L2 (2026-12-14): grounded in contracts/modules/TreasuryAdapter.sol:68-123 and AGENTS.md Safety Rules (verified). The `msg.sender` argument about a registry-level `execute` is a design argument (inferred, not code-tested); the Multicall `delegatecall` sentence is standard OpenZeppelin behavior to re-verify against the OZ version in `package.json` when writing T2.
