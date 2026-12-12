# SHI-211 Community members in the Manager
Branch feat/SHI-211/community-members. Runner: vitest (web, indexer). Delivery: single PR into ia/develop.

## Specs
- S1 Indexer projects `CredentialManager` events of the `community-member` course (`CredentialApplied/Issued/Revoked`) into `community_members` (requested | member | revoked) and `MembershipInvites` events into `membership_invites` (open | accepted | cancelled). A revocation only ends membership when it is the current token; an application never downgrades a member.
- S2 Endpoints: `GET /communities/:id/members?status=`, `/members/:account`, `/invites?invitee=&status=`.
- S3 Manager `/communities/[id]/members` (list, pending requests, approve via `grantCredential` through the module-call authority flow, join request), `/members/invitations` (invite form, link, cancel), `/join` (accept invite or request to join). Membership badge from `CredentialManager.isMember`.
- S4 MembershipInvites address discovery: `CommunityRegistry.extensionModules(communityId, keccak256("membershipInvites"))` (the key the wizard registers); no struct change.
- S5 EN/ES copy in `lib/i18n-members.ts`; nav items `members` and `invitations` enabled.

## Tasks
- T1 (S1,S2) indexer reducers, handlers, endpoints, tests. Done.
- T2 (S3-S5) hooks, panels, pages, nav flags, tests. Done.

## Log
- L1 2026-12-12 Source: Linear SHI-211. Wizard course/admission wiring already landed with SHI-210 (#89).
- L2 Risk: item 3 (new indexer tables/endpoints consumed by the Manager; additive). Review: assess not due.
