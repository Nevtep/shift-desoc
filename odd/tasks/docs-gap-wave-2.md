# Docs gap wave 2 (SHI-318, SHI-321, SHI-322, SHI-323, SHI-326)

Objective: close five documentation issues so docs/EN and docs/ES match code on `ia/develop`. Branch `docs/gap-wave-2`, test runner none (docs only). Risk: none (docs only).

## Specs

- S1 (SHI-318) The stale "Planned" text in `docs/EN/Flows.md` (draw jury, verifier reputation) and `docs/EN/Architecture.md` (verifier incentives) describes shipped behavior and is replaced by what exists.
- S2 (SHI-321) `docs/EN/guides/Developer-Integration-Guide.md` documents only real indexer routes (`apps/indexer/src`) and real contract functions (`contracts/modules`), with no guaranteed-return wording.
- S3 (SHI-322) Marketplace, HousingManager and CommerceDisputes pages no longer say the wizard, Manager or indexer lack shipped support; ProjectFactory is aligned; commerce disputes stay refund policy plus optional ERC-792 arbitrator, no internal jury.
- S4 (SHI-323) Every remaining "Planned" label links to its Linear issue and names real pending work only; DraftsManager ideas are marked "not implemented, no tracked issue".
- S5 (SHI-326) `docs/ES/Whitepaper.md` and `docs/ES/Layers.md` follow `docs/EN` (same headings, order and claims); ES carries the same label updates.

## Tasks

- [x] T1 (S3) commerce pages and ProjectFactory (EN, ES in the sync commit)
- [x] T2 (S1, S4) Planned label refresh across docs/EN
- [x] T3 (S2) Developer Integration Guide rewrite
- [x] T4 (S5) ES Whitepaper (retranslated from EN) and ES Layers (staging section added), ES label sync

## Evidence (verified on ia/develop)

- Draw jury button: `apps/web/components/engagements/engagement-draw-jury.tsx`; no keeper in the repo.
- Verifier accuracy: `apps/indexer/src/verifiers/reputation.ts`, `apps/web/components/verifiers/verifier-reputation.tsx`; verifier incentives: `claimVerificationCredit`, `finalizeVerification` in `contracts/modules/Engagements.sol`.
- Cross-community profile: `apps/indexer/src/profile/sbt-handlers.ts` (`/wallets/:address/reputation`), `apps/web/app/profile/[address]/page.tsx`.
- Wizard `setDisputeReceiver`: `apps/web/lib/deploy/factory-step-executor.ts`. Indexer arbitration handlers: `apps/indexer/src/commerce/disputes-handlers.ts`; no `UnitStaked` handler remains.
- Housing cancel: `apps/web/components/commerce/housing-panel.tsx`. Storefront checkout: `apps/web/lib/commerce/checkout.ts` (`purchaseWithBacking`).
- ProjectFactory: six-argument `create`, three events projected in `apps/indexer/src/commerce/projects-handlers.ts`; no `updateProject` form in the Manager.
- Still Planned (kept, linked): SHI-279 (spec only), SHI-289 caps for ordinary cohorts, SHI-301, SHI-304, SHI-305, SHI-306, SHI-307, SHI-308.

## Log

- L1 Request: close SHI-318, SHI-321, SHI-322, SHI-323, SHI-326 (docs only, EN source of truth, ES neutral Spanish).
- L2 The Linear issue bodies (I18..I22 triage rows) are broader than the brief for SHI-318/321/322; the work followed the brief and verified each claim against code. Unverified: SHI-301 status (partly merged), per-module pause coverage in the Manager, and the full I19 ROI/CommunityVault wording sweep.
