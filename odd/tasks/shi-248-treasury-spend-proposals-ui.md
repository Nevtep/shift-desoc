# SHI-248 Treasury spend proposals (build, vote, queue, execute) and the emergency panel

- Objective: members build treasury spend proposals in the Manager (pay, pay many, vault, router withdrawal, community-token redeem, off-ramp spend), see a pre-flight that mirrors the guard's static decision, and guardians/ADMIN get an emergency panel; execution is the normal Governor -> Timelock -> Safe flow.
- Linear: SHI-248 (Feature, Medium, `domain:treasury`, `domain:manager`, `domain:governance`, project Shift Manager). Branch: `feat/SHI-248/treasury-spend-proposals-ui` from `ia/develop`, after SHI-244 (builders, `isSafeTxAllowed`), SHI-246 (registry entries/roles) and SHI-247 (page, indexer). Mirror: Engram project `shift-desoc`, topic `odd/shi-248-treasury-spend-proposals-ui/tasks`.
- Delivery strategy: `ask-on-risk`; slices of about 400 lines. Test runner: `pnpm --filter @shift/web test:unit`; opt-in local fork integration.
- Status: SPEC ONLY.

## Problem

Governor proposals already carry action arrays (`apps/web/lib/actions/*`, `lib/governance/proposal-execution.ts`, `components/governance/direct-proposal-create.container.tsx`), but there is no treasury spend template, no pre-flight against the guard policy, no decoded view of Safe actions and no emergency panel. Existing files verified: `lib/actions/{guided-templates,registry,allowlist,permission-matrix,timelock-surface,target-resolution}.ts`, `lib/actions/allowlists/`, `lib/community-overview/access-reads.ts`, `components/roles/role-change-form.tsx`.

## Owner decisions (verbatim)

Owner decisions of 2026-12-14 (verbatim; they AMEND the Linear issues and win wherever they conflict with the Linear text):

- D1: "CommunityToken is reserve-only: `depositToTreasury`, `withdrawFromTreasury` and the emergency withdrawal are removed (A1); the redemption fee goes to `treasury`, which must be the community Safe; there is no 'surplus withdrawal to the Safe'."
- D2: "Investor capital goes DIRECTLY to the Safe together with the investment SBT; cohorts that opt into staged release hold the capital in an escrow in the cohort contract and release tranches to the Safe per approved milestone (A2, SHI-293)."
- D3: "The RevenueRouter treasury share reaches the Safe as community tokens; the Safe redeems them through `CommunityToken.redeem` to hold USDC; therefore the community token must be an allowed token of the guard/adapter, and `CommunityToken.redeem(uint256)` must be a registered allowed call (`setCallAllowed`) whose balance effect is accounted correctly (per-token balance delta: the burned community tokens are the outflow, the USDC arrival is an inflow)."
- D4: "The spend limits (per-tx `capBps` and window cap) are OPTIONAL per community and OFF by default (unlimited); the community decides to enable them by governance parameter; when a limit is off the guard must skip that token's balance-delta accounting entirely (smaller attack surface and no bricking risk). The rest of the guard stays: destination/call allowlist from TreasuryAdapter (decide in the spec and state the default whether a destination allowlist remains mandatory; it is not a spending limit and is changed by a proposal, batching 'allow destination + pay' in one proposal), no delegatecall in governance state, gasPrice 0, ERC-20 only, announce-then-execute admin ops, guardian pause with auto-expiry and cooldown, Timelock `cancel` as veto. Staging deploys therefore need no window overrides."
- D5: "Off-ramp: a spend of USDC out of the Safe to the operator's account is a governance spend proposal executed by the Timelock through the Safe (SHI-248), nothing in the token; the off-ramp playbook (I23, SHI-324) documents provider-neutral steps."
- D6: "'There is no launch without the Safe': the wizard must stop accepting an arbitrary EOA as treasury once provisioning exists (SHI-303 is the stub), legacy dry runs only behind an explicit flag."
- D7: "Edit-surface order across areas: SHI-244 edits TreasuryAdapter BEFORE SHI-294 (I09 TreasuryAdapter cleanup) to avoid collisions; declare exact edit surfaces and the integration seams (Registry/Roles ids, access-matrix.json, factory-step-executor, ABIs for the indexer) and what the single redeploy needs."
- D8 (verify-before-relying items, kept as explicit first tasks): "canonical Safe v1.5.0 addresses and codehashes via safe-deployments + codehash test; Timelock exposure in CommunityRegistry; next free role id; module-guard interface ids from the 1.5.0 source."
- D9: "No external audit is planned: record 'independent audit required before any mainnet deployment' in the specs."
- D10 (Safe version, owner 2026-12-13): "use Safe v1.5.0, not 1.4.1 — overrides every mention of 1.4.1 and amendment 7" of SHI-244.

Effects on this issue: the pre-flight must treat limits as optional (window row only when active; `capBps == 0` means no per-tx limit, so it relies on `isSafeTxAllowed`, never on `validateSpend`); templates include the community-token redeem and the off-ramp spend; "allow destination + pay" is one proposal with two ordered actions; no surplus withdrawal template exists (D1).

## Scope

A. Spend proposal builder (template "Treasury spend") with action kinds. B. Pre-flight validation. C. Proposal and execution views. D. Emergency panel. E. i18n and docs.

## Non-goals

Contracts and adapter builders (SHI-244); the treasury page, indexer and wizard step (SHI-247); guardian/role grants and runbook (SHI-246); native ETH; MultiSend/delegatecall batches (not allowed in governance state); the off-ramp provider itself (playbook SHI-324).

## Specs

- **S1 (Pay)** ERC-20 transfer to an allowed destination. One row = one Governor action = one Safe transaction. Calldata comes from `TreasuryAdapter.buildSafeExecTx(token, to, amount)` (target = the Safe, value 0, `execTransaction` calldata with the pre-validated Timelock signature). Test: builder output equals the adapter's calldata exactly.
- **S2 (Pay many)** Up to 20 recipients per proposal, each its own action (no MultiSend/delegatecall); shows the running total against the per-tx cap (only if active), the window remaining (only if active) and the total.
- **S3 (Pay a NEW destination: batching, D4)** Quote D4: "changed by a proposal, batching 'allow destination + pay' in one proposal". Template "Pay (new destination)" emits two ordered actions: `TreasuryAdapter.setDestinationAllowed(dest, true)` then the Safe spend. Pre-flight for the second row simulates "as if the first action already executed" (the static decision is recomputed with the pending allowlist), and the UI states it is re-checked at execution.
- **S4 (Off-ramp spend, D5)** Template "Off-ramp: pay USDC to the operator's account" is Pay (S1/S3) with token USDC and recipient = the operator's account, executed by the Timelock through the Safe; nothing in the token. The help text links the provider-neutral playbook (SHI-324) and says an account change is a proposal.
- **S5 (Community-token redeem, D3)** Template "Redeem community tokens to USDC": action = `buildSafeExecTxFor(communityToken, redeem(amount))` (the registered allowed call). Template "Bring revenue into the Safe": `RevenueRouter.withdrawTreasury(token, amount, to=safe)` wrapped in `buildSafeExecTxFor`; `to` is fixed to the Safe. Pre-flight explains the accounting: when limits are active the burned community tokens count as outflow and the USDC arrival does not.
- **S6 (Vault)** Deposit/withdraw to a vault adapter via `buildVaultDepositTx/WithdrawTx` wrapped in `buildSafeExecTxFor`, only when the target is allowlisted (`setCallAllowed` / vault adapter allowlist).
- **S7 (Pre-flight, never submit a proposal that reverts)** Before enabling "Create proposal": on-chain simulation of `TreasuryAdapter.isSafeTxAllowed(to, 0, data, 0)` (the exact static decision), `maxSpendPerTx(token)` ONLY when `capBps > 0`, and the remaining window (`windowCap - windowSpent` from the guard) ONLY when the window is active; per-row result with the human reason (`REASON_TOKEN_NOT_ALLOWED`, `REASON_DEST_NOT_ALLOWED`, `REASON_AMOUNT_EXCEEDS_CAP`, window exceeded, paused, call not allowed). Copy: "re-checked at execution" (the window and allowlist can change between proposal and execution). A paused guard shows "paused" for every spend row.
- **S8 (Proposal detail and execution)** Decoded treasury actions (token, recipient, amount, resulting window usage when active) rather than raw calldata; the queue/execute flow reuses `proposal-execution.ts`; after execution a link to the indexer `SpendExecuted`/Safe event. Encode/decode round-trip test.
- **S9 (Emergency panel)** On the treasury page (visible to guardians and ADMIN, gated by on-chain role reads via `access-reads.ts`): **Pause treasury** (guardian/ADMIN), pause state, `pausedUntil`, cooldown remaining; "Unpause" only for ADMIN (opens the composer prefilled with `guard.unpause()`); **Guard replacement** helper: `announceAdminOp` and execute templates with ETA and expiry countdown; guardian list and "propose grant/revoke guardian" shortcut (templates from SHI-246 S6); a "Limits" helper that opens proposals to enable/disable the optional limits (`TREASURY_WINDOW_BPS`, `TREASURY_WINDOW_ABS`, `capBps`) with a plain-language note that off is the default.
- **S10 (Allowlist and permission surface)** New selectors are present in the generated draft-composer allowlist and pass `permission-matrix.test.ts` and `timelock-surface.test.ts`; the composer allowlist behavior for treasury actions gets its first tests (the Linear text notes none exists: that is why this is high risk item 6).
- **S11 (i18n and docs)** ES and EN strings in `lib/i18n-economy-treasury.ts` and the governance i18n file used by the composer; "how a member proposes a payment" section in `docs/EN/guides/Safe-Treasury.md` (+ ES) including the off-ramp spend and the redeem flow; states limits are optional/off by default and "independent audit required before any mainnet deployment".

## Tasks (strict TDD)

Route: inline, sequential (shared composer code). T1 and T2 touch shared composer code (item 3) and are their own slices with an independent verifier at the end; the rest are medium.

- **T1 Builder and registry entries** (S1-S6, S10). RED: unit tests for exact calldata vs `buildSafeExecTx`, 20-recipient limit, "allow destination + pay" ordering, redeem/router/vault templates, regenerated allowlist contains the selectors, `permission-matrix` and `timelock-surface` tests. Files: `lib/actions/{guided-templates,registry,allowlist,target-resolution}.ts`, `lib/actions/allowlists/**`, `scripts/generate-draft-composer-allowlist.ts` output. Risk: item 3/6.
- **T2 Pre-flight** (S7). RED: per-row reasons; over-cap and not-allowed rows block "Create proposal" with the right reason; limits-off rows show no cap/window; pending-allowlist simulation; paused. Files: `lib/economy/treasury-preflight.ts`, hook, composer integration (`components/governance/direct-proposal-create.container.tsx`). Risk: item 3.
- **T3 Proposal detail** (S8). RED: decode/encode round-trip, resulting window usage only when active, link to indexer event. Files: `lib/governance/proposal-execution.ts` (read-only additions), detail component.
- **T4 Emergency panel** (S9). RED: component tests by role (member sees nothing, guardian sees pause, ADMIN sees unpause/announce/limits helper), cooldown/expiry countdowns. Files: `components/economy/treasury-emergency-panel.tsx`, `lib/community-overview/access-reads.ts` (read), templates.
- **T5 i18n and docs** (S11).
- **T6 Integration (opt-in, local fork)**: create, vote, queue and execute a spend end to end, plus an "allow destination + pay" proposal and a redeem proposal.
- **T7 Close**: RDD outcome, `Risk:` line, separate-session audit before PR publication.

## Edit surfaces and integration seams

- Web only: `apps/web/lib/actions/**`, `lib/economy/**`, `lib/governance/proposal-execution.ts`, `components/governance/direct-proposal-create.container.tsx`, `components/economy/**`, `lib/i18n-economy-treasury.ts`, governance i18n, `docs/EN|ES/guides/Safe-Treasury.md`.
- Seam SHI-244: `buildSafeExecTx(For)`, `isSafeTxAllowed`, guard read functions (`pausedUntil`, window state), reason codes; seam SHI-246: guardian templates and role ids from the matrix; seam SHI-247: page host, indexer endpoints and `SpendExecuted` link; seam A1 (D3): the registered `redeem` call must exist on the adapter allowlist (deploy sets it, SHI-245 S8); seam A2 (D2): cohort escrow release arrives as an inflow, no template needed here; seam A4 (SHI-319 Manager commerce/token/investor, SHI-324 playbook): the composer files are shared with other Manager PRs: rebase and keep the allowlist regenerated, not hand-edited.
- The single redeploy needs nothing here (web only); it needs the final ABIs.

## Checks

- `pnpm --filter @shift/web test:unit` (actions, composer allowlist, permission-matrix, timelock-surface, treasury, emergency panel); `pnpm --filter @shift/web lint` and typecheck as the repo's web gate.
- Opt-in: local fork integration test (create, vote, queue, execute).
- QA (Base Sepolia): propose a USDC payment: pre-flight green, vote, queue, execute after the delay, balance and activity update; a recipient not on the allowlist is blocked unless the "new destination" template is used; amount above an enabled cap blocked with the reason; guardian pauses and pre-flight shows "paused"; only ADMIN sees "Unpause".

## Open questions

- OQ1: how the pre-flight reads guard window state when limits are off. Default: guard exposes `windowStatus(token)` returning `active=false`; the UI renders "no limit". Requires SHI-244 T3 to include that getter (added to the SHI-244 acceptance via this seam; reported to the parent).

## Risk

Risk: item 3 (shared composer code touched) and item 6 (no existing test covers the composer allowlist behavior for treasury actions): independent verifier recommended; native review likely due for T1/T2.

## Log

- L1 (2026-12-14, owner request via the parent session, verbatim excerpt): "Write the ODD feature documents (specs only, NO code changes) for the Safe treasury issues ... SHI-248 (spend proposals and emergency panel) ... Their Linear descriptions are the DEFINITIVE specs ... Owner decisions from 2026-12-14 that AMEND the issues ... where they conflict with the Linear text, they win" (decisions D1-D10 quoted above).
- L2 Sources: Linear SHI-248, SHI-244, SHI-246, SHI-247, `AGENTS.md`.
- L3 Additions caused by owner decisions: S3 (batching), S4 (off-ramp), S5 (redeem/router templates), optional-limit rendering in S7/S9.
- L4 Status: SPEC ONLY.
