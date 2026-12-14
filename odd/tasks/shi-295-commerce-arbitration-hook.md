# SHI-295 Commerce disputes: per-offer refund policy + optional ERC-792 arbitrator hook (I35)

Linear: SHI-295 (Feature, Shift Protocol, `domain:contracts`, `workflow:needs-spec`; own spec + independent verifier). Delivery branch: `feat/SHI-295/commerce-arbitration-hook` cut AFTER SHI-290 merges. Delivery strategy: `ask-on-risk`, three work-unit slices (see Tasks), each high-risk slice in its own ~400-line commit. Test runner: Foundry (`pnpm forge:test`); web `pnpm --filter @shift/web test:unit`; indexer `check:events`/`check:compat`.
Batch position: C1 step 4 of `I01 -> I03 -> I04 -> I35 -> I02 -> I08`. Sources: triage S12 (decision C2, 2026-12-14), rows P-01, P-05, D-11, S-03, S-04, N-12, Engram `decisions/commerce-disputes-arbitration`.

## Objective

Disputes between a buyer and the community are NOT judged by community jurors (the community is the seller: judge and party). Instead: (1) a per-offer refund policy is always available as a remedy; (2) an optional external arbitrator is plugged in through a governance-set hook built on the market standard (ERC-792 `IArbitrator`/`IArbitrable` + ERC-1497 evidence, compatible with the current V2 interface `IArbitrableV2`); (3) no provider is hardcoded.

## Problem (verified, `contracts/modules/CommerceDisputes.sol`)

- The only judging mechanism is the internal jury: `requestJury` (:268), `drawJury` (:281), `castVote` (:315), `setJuryConfig` (:157), state `verifierManager`/`juryPanelSize`/`juryWindow`/`_jurors`/votes (:69-84), and the `IVerifierManager` import (:7). It serves only the two commerce dispute types (`MARKETPLACE_ORDER`, `HOUSING_RESERVATION`, :26-29): conflict of interest.
- Outcomes are binary (`REFUND_BUYER`, `PAY_SELLER`, :32-37) and `finalizeDispute` is an admin fallback (:230).
- No refund policy per offer exists in `Marketplace.sol` (only Housing has `cancellationPolicyBps`, `HousingManager.sol:64, :453-488`, for pre-check-in cancellation).
- No evidence events (ERC-1497); the indexer cannot show disputes beyond the jury events (P-05).
- No native-value handling: `openDispute` is not payable.

## Cross-chain research (verified 2026-12-14 from docs.kleros.io; re-verify at implementation time)

Pages read: `https://docs.kleros.io/integrations/scalability-and-crosschain` now returns HTTP 404; current pages are `https://docs.kleros.io/developers/crosschain/` (Vea bridge), `.../developers/arbitrable-apps/arbitrable-guide.md`, `.../arbitrable-apps/erc-1497.md`, `.../crosschain/vea-deployment-addresses.md`, `.../reference/contracts/kleros-core.md`.

- `IArbitrableV2`: `rule(uint256 _disputeID, uint256 _ruling)`; ruling 0 = "Refuse to Arbitrate" and MUST be handled; events `DisputeRequest(IArbitratorV2 indexed _arbitrator, uint256 indexed _arbitratorDisputeID, uint256 _externalDisputeID, uint256 _templateId, string _templateUri)` and `Ruling(IArbitratorV2 indexed _arbitrator, uint256 indexed _disputeID, uint256 _ruling)`.
- `IArbitratorV2`: `createDispute(uint256 _numberOfChoices, bytes _extraData) payable returns (uint256)`; ERC-20 variant `createDispute(.., IERC20 _feeToken, uint256 _feeAmount)` (only on `KlerosCore` on Arbitrum One; the ForeignGateway accepts ETH only); `arbitrationCost(bytes _extraData)`; `currentRuling(uint256)`.
- ERC-1497 (V1 shape still used by the V2 guide): `MetaEvidence(uint256 indexed _metaEvidenceID, string _evidence)`, `Evidence(IArbitrator indexed _arbitrator, uint256 indexed _evidenceGroupID, address indexed _party, string _evidence)`, `Dispute(IArbitrator indexed, uint256 indexed _disputeID, uint256 _metaEvidenceID, uint256 _evidenceGroupID)`.
- `extraData` = `abi.encodePacked(uint96 courtID, uint256 minJurors)` (courtID 1 = General Court; use odd minJurors). How a dispute kit is encoded is NOT specified by the pages (ambiguous).
- Cross-chain (Vea): home chain Arbitrum One (KlerosCore, Home Gateway, VeaInbox); the arbitrable chain has a Foreign Gateway implementing `IArbitratorV2` from the arbitrable's view plus a VeaOutbox. The arbitrable calls the Foreign Gateway `createDispute{value}`; the ruling returns Home Gateway -> VeaInbox -> bridger claim -> challenge period -> `verifyAndRelay` -> Foreign Gateway calls `rule()` on the arbitrable. Latency: "hours to a couple of days" happy path, 7-8 days when challenged (optimistic rollup native bridge).
- Base: the Vea page lists "Base <-> Ethereum" and "Base <-> Arbitrum" as added June 2026 and says mainnet deployments on Base and Ethereum were completed; the deployment-addresses page says mainnet deployments are still being finalized, lists NO Base addresses and no Base testnet. CONTRADICTION: Base route status unconfirmed. Gateway addresses, fee currency/amount on Base, challenge period length and typical cost are not published.
- Conclusion (design): CommerceDisputes talks to ANY `IArbitratorV2`/ERC-792-compatible address; on Base that address will be the Foreign Gateway or a thin Shift proxy; today staging/tests use a mock arbitrator. A Base-side adapter can be added later without changing CommerceDisputes. No provider is treated as permanent.

## Scope

In: rewrite of `CommerceDisputes.sol` (arbitrator hook, evidence, native fee handling, ruling mapping), per-offer refund policy and the buyer remedy in `Marketplace.sol`, new minimal interfaces (`IArbitratorV2`, `IArbitrableV2`, `IEvidence`), mock arbitrator, removal of the jury and of its role grant in the hardhat deploy lib, tests, ABIs, compile-level web/indexer fixes.
Out of scope: Manager arbitration UX and indexer arbitration events (A4/I12 SHI-299, I17 SHI-320), docs EN/ES (I20 SHI-322: Kleros/Aragon text becomes neutral examples), any Base-side Kleros adapter contract, engagement jury (`VerifierManager.selectJurorsExcluding` stays for engagement appeals).

## Non-goals

- No provider hardcoded, integrated or recommended in code. No appeal round built by Shift ("appeal rounds live inside the external court"). No enforceability claim off-chain. No community-juror path of any kind for commerce.

## Specs

- S1 (owner S12, verbatim) "Commerce disputes between a buyer and the community are NOT judged by community jurors (conflict of interest)". Acceptance: `requestJury`, `drawJury`, `castVote`, `getJurors`, `setJuryConfig`, `verifierManager`, `juryPanelSize`, `juryWindow`, the jury events/errors/constants and the `IVerifierManager` import are removed; `test/CommerceDisputesJury.t.sol` is deleted/replaced; `scripts/hardhat/community-deploy-lib.ts:1015-1016` no longer grants `VERIFIER_MANAGER_CALLER_ROLE` to `commerceDisputes`.
- S2 (owner S12, verbatim) "(1) a per-offer refund policy (like Housing `cancellationPolicyBps`) stays". Acceptance: `Marketplace` stores `RefundPolicy { uint16 refundBps; FeePayer feePayer; uint16 buyerFeeShareBps; }` per offer, set by restricted `setRefundPolicy(offerId, refundBps, feePayer, buyerFeeShareBps)` (governance/admin; `refundBps <= 10000`, `buyerFeeShareBps <= 10000`); default for a new offer is `refundBps = 0`, `feePayer = BUYER`. The buyer remedy `claimPolicyRefund(orderId)` (buyer only, status `FULFILLED`, inside the dispute window, no open dispute) refunds `amount * refundBps / 10000` to the buyer and routes the remainder 100% to the RevenueRouter, status `CANCELLED`, event `OrderCancelled(orderId, refund, routed, token)`; `refundBps == 0` reverts `NoRefundPolicy`.
- S3 (owner S12, verbatim) "(2) an optional external arbitrator is plugged in through a governance-set hook built on the existing market standard (ERC-792 `IArbitrator`/`IArbitrable` + ERC-1497 evidence; Kleros docs now point integrators at `IArbitrableV2`, exact interface to re-verify in the spec), not a custom interface". Acceptance: `CommerceDisputes` has `arbitrator` (address) and `arbitratorExtraData` (bytes) set only by `restricted setArbitrator(address arbitrator, bytes extraData)` (governance in Governance-managed mode, admin in Admin-managed; `address(0)` disables the hook); the contract implements `rule(uint256 arbitratorDisputeID, uint256 ruling)` with the exact `IArbitrableV2` signature and emits `DisputeRequest` and `Ruling` with the exact V2 event shapes; interfaces live in `contracts/modules/interfaces/` and are the standard ones, not custom.
- S4 `openOrderDispute` (Marketplace, buyer, `FULFILLED`, in window, as today :475-511) becomes `payable` and requires an arbitrator: with `arbitrator == address(0)` it reverts `NoArbitrator` (the policy remedy of S2 is then the only remedy; docs state it). `CommerceDisputes.openDispute` becomes `payable restricted` (only the Marketplace via `COMMERCE_DISPUTES_CALLER_ROLE`), calls `IArbitratorV2(arbitrator).createDispute{value: cost}(2, arbitratorExtraData)` where `cost = arbitrationCost(arbitratorExtraData)`, stores the arbitrator's dispute id and the arbitrator address used FOR THAT dispute, emits `DisputeRequest(arbitrator, arbitratorDisputeID, localDisputeId, templateId, templateUri)` and keeps `DisputeOpened`. State is written before the external call (checks-effects-interactions) and `openDispute`/`rule`/`submitEvidence` are `nonReentrant`.
- S5 (owner, verbatim) "ruling 0 = refused -> refund policy, 1 = buyer, 2 = community". Acceptance: `rule` maps 1 -> receiver outcome 1 (full refund to buyer), 2 -> outcome 2 (community: 100% routed), 0 and any value above 2 -> outcome 3 `POLICY` (never reverts for an out-of-range ruling so the cross-chain relay cannot be bricked); outcome 3 makes `Marketplace.onDisputeResolved` apply the offer policy exactly like S2 (`refundBps`, remainder routed; `refundBps == 0` pays the community in full). The `IDisputeReceiver` uint8 stays; `DisputeOutcome` gains `POLICY`.
- S6 Only the arbitrator can rule, once: `rule` reverts `NotArbitrator` unless `msg.sender` equals the arbitrator stored for that dispute (so a later `setArbitrator` neither orphans old disputes nor lets a new arbitrator rule them), reverts `DisputeNotOpen` for a dispute that is already RESOLVED or CANCELLED, and reverts `DisputeNotFound` for unknown ids (mapping `(arbitrator, arbitratorDisputeID) -> local id`).
- S7 Fees (owner S12: "Fees are paid in native token: policy per offer says who funds them (buyer, community or split)"). `FeePayer { BUYER, COMMUNITY, SPLIT }`. BUYER: the buyer sends `>= cost` as `msg.value`; COMMUNITY: `CommerceDisputes` pays from its own native balance (topped up by `receive()`/`fundArbitration()` payable by anyone, withdrawn only by restricted `withdrawNative(to, amount)` limited to the unreserved balance) and reverts `InsufficientArbitrationFunds` if short; SPLIT: the buyer sends `cost * buyerFeeShareBps / 10000`, the rest from the balance. Excess `msg.value` is refunded to the buyer after state updates (pull-safe: if the refund call fails the transaction reverts). Native fees are never taken from the order escrow.
- S8 Evidence (ERC-1497): `submitEvidence(disputeId, string evidenceURI)` while OPEN by the buyer or the offer operator (`dispute.seller`) emits `Evidence(arbitrator, disputeId, msg.sender, evidenceURI)`; restricted `submitCommunityEvidence(disputeId, evidenceURI)` lets governance/admin submit on behalf of the community; the initial `evidenceURI` of `openDispute` also emits an `Evidence` event; restricted `setDisputeTemplate(uint256 templateId, string templateUri)` feeds the `DisputeRequest` template fields (and `MetaEvidence` when the arbitrator is a legacy ERC-792/1497 one). Acceptance: events observable in tests; shapes pinned.
- S9 Governance escape hatch (no permanent god-admin): `finalizeDispute(disputeId, outcome)` stays `restricted` but only after `ARBITRATION_TIMEOUT` (default 30 days from opening) so governance cannot pre-empt the arbitrator, and `cancelDispute` stays `restricted` (it calls `onDisputeCancelled` from SHI-290). Acceptance: before the timeout `finalizeDispute` reverts `ArbitrationInProgress`; after it works once.
- S10 (owner S12) "no provider is hardcoded". Acceptance: grep of `contracts/` for provider names returns nothing; the mock arbitrator is test-only (`test/mocks/MockArbitrator.sol`; staging may deploy it from `scripts/hardhat`).
- S11 N-12 safety properties as tests (listed in T1): only the arbitrator rules; a ruling is applied at most once; refused ruling falls back to the policy; reentrancy through a malicious buyer receiving the ETH refund or a malicious arbitrator cannot double-pay or leave the order unresolved; fee underpay reverts; conservation: for every resolved order `buyerRefund + routed == order.amount`.
- S12 Wiring seam: the wizard/hardhat lib gets an OPTIONAL `setArbitrator` step next to `setDisputeReceiver` (SHI-290). Default: no arbitrator at deployment (policy remedy only), set later via governance proposal.

## Tasks (strict TDD; slices are separate commits)

- T0 Research gate (done in this spec, see section above). Implementation re-verifies the interfaces against `kleros-v2` `master` before writing the interface files; any divergence is logged in `## Log`. Route: inline.
- T1 RED tests first: new `test/CommerceDisputesArbitration.t.sol` + `test/mocks/MockArbitrator.sol` (cost, createDispute, rule callback, malicious variants) covering S3-S9, S11; update `test/MarketplaceDisputes.t.sol` (dispute tests now need an arbitrator, payable) and add `test/MarketplaceRefundPolicy.t.sol` for S2. Route: inline. Risk: item 1/3.
- T2 (slice 1, S1, S3-S9) rewrite `CommerceDisputes.sol`, new interfaces, remove the jury and its role grant. Route: inline. Own commit. Risk: item 1/3, high.
- T3 (slice 2, S2, S4, S5) `Marketplace.sol`: `RefundPolicy`, `setRefundPolicy`, `claimPolicyRefund`, payable `openOrderDispute`, outcome 3 in `onDisputeResolved`. Route: inline. Own commit. Risk: item 1/3, high.
- T4 (slice 3, S10, S12) wiring + ABI regeneration (`pnpm hh:compile`, `copy-web-deploy-artifacts`, `copy-web-abis`, `copy-ponder-abis`), optional wizard step, compile-level removal of jury calls in `apps/web/components/commerce/disputes-panel.tsx`, `apps/web/lib/commerce/disputes.ts`, `apps/web/lib/i18n-commerce-disputes.ts`, indexer ABI/handler compile (`apps/indexer/src/commerce/disputes-handlers.ts`), keep tests green. UX and arbitration indexing belong to A4. Route: inline. Risk: item 3/5.

## Edit surfaces (C1-exclusive)

`contracts/modules/CommerceDisputes.sol`, `contracts/modules/Marketplace.sol`, `contracts/modules/interfaces/IArbitratorV2.sol`, `IArbitrableV2.sol`, `IEvidence.sol` (new), `contracts/modules/interfaces/IDisputeReceiver.sol` (unchanged unless Q4), `test/CommerceDisputesJury.t.sol` (delete), `test/CommerceDisputesArbitration.t.sol`, `test/MarketplaceRefundPolicy.t.sol`, `test/mocks/MockArbitrator.sol` (new), `test/MarketplaceDisputes.t.sol`, `scripts/hardhat/community-deploy-lib.ts` (jury grant removal, optional arbitrator step), the web/indexer files in T4.

## Checks

```
forge test --match-path "test/CommerceDisputes*.t.sol"
forge test --match-path "test/Marketplace*.t.sol"
pnpm forge:test
pnpm forge:cov
pnpm cov:gate
pnpm --filter @shift/web test:unit
pnpm --filter @shift/indexer run test:unit
pnpm --filter @shift/indexer run check:events
pnpm --filter @shift/indexer run check:compat
```

## Interface seams other areas depend on

- Wizard executor (A3/A4, I24/SHI-327): steps `commerceDisputes.setDisputeReceiver(marketplace)` (SHI-290) and optional `commerceDisputes.setArbitrator(address, bytes)`; pause roles come from I25/SHI-284; no `setJuryConfig`, no `VERIFIER_MANAGER_CALLER_ROLE` for CommerceDisputes.
- Indexer/Manager ABIs (A4, I17/SHI-320, I12/SHI-299): new events `DisputeRequest`, `Ruling`, `Evidence`, `ArbitratorUpdated`, `DisputeTemplateUpdated`, `OrderCancelled` (policy refund); removed `JuryConfigUpdated`, `JurySeedCommitted`, `DisputeJurorsAssigned`, `DisputeVoteCast` and the jury functions; `Marketplace.openOrderDispute` is `payable`; `Marketplace.setRefundPolicy/claimPolicyRefund/refundPolicies`.
- `VerifierManager.selectJurorsExcluding` is NOT touched (engagement appeals, owned by A3/verification).
- Docs I20 (SHI-322): Disputes doc must state plainly that without an arbitrator the refund policy is the only remedy.

## Open questions (each with a default so the implementer proceeds)

- Q1 Default `refundBps` for new offers. Default: 0 (policy remedy off until governance sets it; the plain statement lives in docs and the Manager).
- Q2 Default fee payer. Default: BUYER; COMMUNITY/SPLIT need the community to top up native balance, which governance does explicitly.
- Q3 `ARBITRATION_TIMEOUT` before governance may finalize. Default: 30 days (covers the 7-8 day challenged cross-chain path).
- Q4 Should `IDisputeReceiver` carry a named outcome constant for POLICY? Default: no, `3` is documented in NatSpec on both contracts.
- Not blockers but to confirm with the provider before any Base mainnet use: Base Vea route status, Foreign Gateway addresses, fee currency/amount, `extraData` dispute-kit encoding, latency and cost per dispute, provider continuity.

## Risk

Risk: item 1/3 (money paths, ABI), item 4 (reentrancy/ordering around external calls and native value). Independent verifier REQUIRED for slices 1 and 2 with the whole document, baseline commit and probe commands; separate-session completeness audit before PR.

## Log

- L1 (2026-12-14) Owner request, verbatim from the parent session: "Write the ODD feature documents ... SHI-295 (I35 commerce disputes: per-offer refund policy + optional ERC-792 arbitrator hook) ... disputes between buyer and community are NOT judged by community jurors: per-offer refund policy (like Housing `cancellationPolicyBps`) plus an optional external arbitrator hook set by governance, ERC-792/ERC-1497-compatible (createDispute/arbitrationCost/rule callback, evidence events), ruling 0 = refused -> refund policy, 1 = buyer, 2 = community, no provider hardcoded, include the cross-chain (Kleros Court V2 on Arbitrum One, Vea bridge, Base) research task in the spec (read https://docs.kleros.io/integrations/scalability-and-crosschain and the V2 arbitrable interface)".
- L2 (2026-12-14) Research executed by a web-fetch subagent (read-only, no code): URL above is a 404 (permanent); equivalents under `docs.kleros.io/developers/...` read; results in section "Cross-chain research". Base route contradiction recorded; nothing treated as confirmed for Base mainnet.
- L3 Grounding: read `CommerceDisputes.sol` 1-388, `Marketplace.sol` 1-582, `HousingManager.sol` cancellation, deploy-lib grants. Design choices beyond the owner text (policy fields, `POLICY` outcome 3, timeout, fee modes) are assumptions marked as defaults in Open questions.
- L4 Spec-only document; no code changed. Mirror: Engram topic `odd/shi-295-commerce-arbitration-hook/tasks`.
