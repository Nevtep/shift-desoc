# SHI-108 Investment issuance and participation

> Superseded (2026-12-14): there is no admin investment issuance; an investor calls InvestmentCohortManager.invest and receives the investment SBT in the same call (into an escrowed round since SHI-333), see odd/tasks/shi-333-investor-revenue-share.md

Branch feat/SHI-108/investments. Builds on SHI-107 (cohort_investments projection, ModuleCallForm).

## Specs
- S1 `/communities/[id]/economy/investments` issues an investment via `InvestmentCohortManager.issueInvestment(to, cohortId, weight, metadata)` (direct only on immediate `canCall`, else governance prefill).
- S2 Lists every investment SBT issued (token, cohort, investor, weight, tx) from `/communities/:id/investments`; "only mine" filters by the connected wallet and shows per-cohort totals.
- S3 Weight validated as uint32 > 0 before the wallet prompt.

## Tasks
- T1 (S1,S3) panel + helpers. Inline. T2 (S2) hook + totals. Inline.

## Log
- L1 Source: Linear SHI-108, autonomous mandate. Indexer side landed with SHI-107 (InvestmentIssued -> cohort_investments).
- L2 Risk: none beyond item 3 already covered by SHI-107 (new route only).
