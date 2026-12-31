# SHI-223 (1/3) Housing reservation refund UI

Objective: the guest sees the refund they would get under the unit's cancellation policy and how a refund actually happens. Branch: feat/SHI-223/housing-cancel. Runner: vitest.

## Specs
- S1: Pending reservations show the refund/retained split from `getCancellationRefundBps` and the reservation total.
- S2: Past check-in date (the view reverts) shows "no refund available".
- S3: Refunded reservations are labelled; pending ones explain that refunds go through a marketplace order dispute.

## Tasks
- T1 (S1) `refundPreview` helper + tests (RED first).
- T2 (S1-S3) housing panel notices, EN/ES.

## Log
- L1: Contract gap: `HousingManager` declares `ReservationCancelled` but never emits it and has no guest-initiated cancel function. The only refund path is `onOrderSettled(outcome=2)` after a Marketplace dispute resolves REFUND_BUYER (and disputes open only on FULFILLED orders). A real cancel needs a contract change (separate `domain:contracts` issue).
- Risk: none (read-only UI).
