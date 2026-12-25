# SHI-226 HousingManager guest cancellation with community refund policy
Branch feat/SHI-226/housing-guest-cancellation (from ia/develop). Runner: forge test. Risk: item 1/2 (escrow refund path in Marketplace; funds movement).

## Specs
- S1 `HousingManager.cancelReservation(id)`: guest only, status PENDING, before check-in; frees dates; emits `ReservationCancelled(id, refund)` and `ReservationRefunded(id)` when refund > 0.
- S2 Policy from ParamController keyed by communityId: `HOUSING_CANCEL_CUTOFF` (full refund at/before), `HOUSING_CANCEL_LATE_REFUND_BPS` after; no module-local shadow config (module only stores the ParamController pointer). Unset/zero cutoff keeps the old tiers.
- S3 `Marketplace.cancelFromProduct(resourceId, refundBps)`: only the offer's product module (lookup `productResourceOrder[msg.sender][resourceId]`), ESCROWED orders only; refunds buyer, remainder to seller via the shared payout path; emits `OrderCancelled`. `settleOrder` unchanged (seller only, FULFILLED only).
- S4 Docs EN/ES, ABIs, artifacts. Wiring: `HousingManager.setParamController(paramController)` (admin) + params set by governance.

## Tasks
- T1 12 tests (test/HousingCancellation.t.sol), T2 contracts, T3 docs/ABIs.

## Log
- L1 2026-12-12 Source: Linear SHI-226. Marketplace address is learned from `consume` caller (no new wiring); no constructor change.
