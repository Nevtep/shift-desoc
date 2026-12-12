# SHI-115 Project shells

Objective: list and create project shells through ProjectFactory from the Manager. Branch: feat/SHI-115/project-shells. Runner: vitest.

## Specs
- S1: Indexer projects `ProjectCreated` (`projects`) and serves `/communities/:id/projects` with a summary.
- S2: Manager route `/communities/:id/projects` lists projects (creator, cid, token).
- S3: Create form calls `ProjectFactory.create(cid, token1155)` with input validation (cid required, valid token address).
- S4: Community without the module shows a not-deployed state.

## Tasks
- T1 (S1) indexer schema, handler, helpers + test (RED first).
- T2 (S2-S4) validation helper + test (RED first), panel, EN/ES, route.

## Log
- L1: `ProjectFactory.create` has no access restriction on-chain (no AccessManaged), so there is no authority gate or proposal fallback; the issue's "non-admin disabled" QA step does not apply. Only a missing wallet disables the form.
- Risk: none (additive indexer table and a new route).
