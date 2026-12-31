# SHI-103 Credentials admin
Branch: feat/SHI-103/credentials-admin (off ia/develop). Runners: vitest (web), vitest (indexer). Delivery: single PR.

## Specs
- S1: Indexer projects CredentialManager courses (`CourseDefined`, `CourseActivationUpdated`) and issued credentials (`CredentialIssued`, `CredentialRevoked`) for every course; `/communities/:id/credentials` (filters holder, courseId, status), `/credential-courses`, `/credentials/readiness`.
- S2: Manager route `/communities/[communityId]/credentials` lists courses and credentials with their CREDENTIAL SBT token per holder.
- S3: Admin actions `grantCredential`, `revokeCredential` (reason required, sent as bytes), `defineCourse`, `setCourseActive`, executed simulate-first when AccessManager `canCall` is `verified`.
- S4: Wallets without direct authority get the same call as a `module_call` governance proposal draft; with no governor the actions stay disabled with the authority reason.
- S5: Indexer errors/lag are shown, never fabricated state. EN/ES strings.

## Tasks
- T1 (S1): indexer schema + projection + handlers + endpoints (commit 856d37d). Inline.
- T2 (S3,S4): `lib/credentials`, generic `useModuleAdmin` hooks (reusable by SHI-104), panel. Inline.
- T3 (S2,S5): container, page, header link, i18n. Inline.

## Decisions
- Ponder 0.7 allows one handler per event, so the credential projection lives inside the existing `CredentialManager` handlers of `membership/member-handlers.ts` (member projection unchanged).
- The "typed SBT record" is the credential row itself (tokenId of the CREDENTIAL token); no separate `/sbt?kind=` endpoint or table to avoid duplicating `ValuableActionSBT` projection.
- Applications (pending requests) belong to SHI-217; only issued/revoked credentials here.

## Log
- L1: SHI-103 from Linear: list/issue/revoke credentials with typed SBT records, direct or via proposal.
- Verification: indexer unit+integration pass (pre-existing failure: rpc-get-logs-range-limit patch absent in worktree); web suite passes.
Risk: item 2 (UI authority routing; contract enforces) and item 1 (new indexer tables only; no data migration).
