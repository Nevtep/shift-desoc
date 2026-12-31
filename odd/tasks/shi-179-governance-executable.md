# SHI-179 governance-managed communities executable

Objective: a Governance-managed community ends with a Governor that can queue/execute/cancel through the TimelockController and no EOA admin residue; members queue and execute proposals from the Manager. Branch: feat/SHI-179/governance-executable. Delivery: PR A (wizard + verification), PR B (proposal Queue/Execute panel). Runner: vitest.

## Specs
- S1 Governance-managed finalization grants the Governor PROPOSER, EXECUTOR and CANCELLER on the community TimelockController, then the deployer renounces the timelock DEFAULT_ADMIN_ROLE, then the AccessManager handoff runs. Every step is guarded by a fresh role read (resume never duplicates; nothing is renounced before the grants are confirmed).
- S2 The plan for governance_managed step 4 lists 7 transactions; admin_managed is unchanged (1).
- S3 Verification adds four governance-only checks (Governor proposer/executor/canceller held; deployer does not hold timelock DEFAULT_ADMIN_ROLE). Unreadable roles fail closed. Admin-managed adds none.
- S4 (PR B) Proposal detail shows Queue / Execute from on-chain `Governor.state` and `proposalEta`, validates the proposal hash (flat batch for binary, canonical OZ envelope plus optionsHash for multi-choice) before any wallet prompt, simulates before sending, and never calls the timelock directly.

## Tasks
- T1 (S1-S3) executor, plan, i18n, onchain probe, verification. Route: inline.
- T2 (S4) proposal execution panel. Route: inline.

## Log
- L1 Request: implement SHI-179 autonomously (full issue text in Linear).
- L2 Decision: TimelockController admin is the deployer (GovernanceLayerFactory timelockAdmin = sender), so the wizard grants the three roles itself and renounces; no contract change needed.
- Risk: item 2 (admin grants/revocation, execution authority).
