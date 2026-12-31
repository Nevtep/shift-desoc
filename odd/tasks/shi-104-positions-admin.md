# SHI-104 Positions admin
Branch: feat/SHI-104/positions-admin, stacked on feat/SHI-103/credentials-admin (PR #119) for the generic `useModuleAdmin` hooks. Runner: vitest.

## Specs
- S1: Indexer projects PositionManager types, applications and POSITION SBTs (with the derived ROLE token on SUCCESS closes); `/positions`, `/position-types`, `/position-applications`, `/positions/readiness`.
- S2: Manager route `/communities/[communityId]/positions` lists types, pending applications and positions with POSITION and ROLE SBT tokens.
- S3: Admin actions `definePositionType`, `approveApplication` (assign), `closePosition` (outcome + evidence), simulate-first when `canCall` is `verified`.
- S4: Without direct authority the exact call becomes a `module_call` proposal draft; with no governor, disabled with the authority reason.
- S5: Contract errors are explained (for example RevenueRouter not set). EN/ES.

## Tasks
- T1 (S1): indexer schema, projection, handlers, endpoints (commit c500af8). Inline.
- T2 (S2-S5): lib/positions, hooks, panel, container, route, i18n. Inline.

## Decisions
- PositionManager has no admin "assign without application": assignment is `approveApplication`, so pending applications are projected and listed here; the apply form and review queue stay in SHI-217.
- Re-defining a type toggles activation (the contract has no separate toggle).
- Reuses `useModuleAdmin` hooks from SHI-103; no changes to them.

## Log
- L1: SHI-104 from Linear: position lifecycle with POSITION/ROLE SBT records, direct or via proposal.
Risk: item 2 (UI authority routing; contract enforces) and item 1 (new indexer tables only).
