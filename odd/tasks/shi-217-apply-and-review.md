# SHI-217 Credentials and positions: apply as a member and review queue
Branch: feat/SHI-217/apply-review (off ia/develop). Runners: vitest (web, indexer).

## Specs
- S1: Members apply for a credential course (`applyForCredential(courseId, evidence)`) or position type (`applyForPosition(roleTypeId, evidence)`) from the credentials and positions pages, with evidence as UTF-8 bytes (IPFS CID or link); only active options are offered.
- S2: Members see only their own applications and status (Pending/Approved).
- S3: Indexer projects `CredentialApplied`/`CredentialIssued` into `credential_applications` (pending -> approved, linked token) and exposes `/communities/:id/credential-applications[?applicant&status]`.
- S4: Approvers see a queue of pending credential applications and approve via `approveApplication(appId)` (direct when `canCall` is verified, otherwise governance proposal draft, otherwise disabled with the reason). EN/ES.

## Tasks
- T1 (S3): indexer table, projection, handler fold, endpoint (commit e10b476). T2 (S1,S2): `lib/applications`, apply panel. T3 (S4): credential queue, wiring. Inline.

## Decisions
- Position approver queue and close-position already shipped in SHI-104, so this issue adds the credential queue and both apply forms.
- Rejecting an application has no contract function (`CredentialManager`/`PositionManager` only approve), so there is no reject action.
- Apply calls are unrestricted: the executor needs the module address, not AccessManager authority.
- Ponder allows one handler per event, so the credential application projection is folded into the existing `CredentialApplied` handler.

## Log
- L1: SHI-217, both sides of Positions and Credentials flows: member apply/track, approver queue, close position.
Risk: item 2 (approval authority routing in UI; contract enforces) and item 1 (new table only).
