# SHI-212 Roles grant/revoke from the Manager
Branch feat/SHI-212/roles-admin. Runner: vitest. Delivery: single PR into ia/develop.

## Specs
- S1 Indexer projects AccessManager `RoleGranted/RoleRevoked` (via module discovery) and CommunityRegistry `CommunityRoleGranted/Revoked` into `community_roles`; `GET /communities/:id/roles`.
- S2 `/communities/[id]/governance/roles`: holder list, grant and revoke forms for AccessManager roles (grantRole/revokeRole) and community roles (moderator, curator).
- S3 Fail closed: unknown role ids, invalid addresses, the public role are rejected; revoking the last ADMIN is blocked; removing ADMIN from a protected account (timelock, connected wallet) needs explicit confirmation.
- S4 Simulate before send, never override gas; on a reverted simulation show the readable error and the governance fallback (community roles: prefilled proposal draft; AccessManager roles: target + calldata for the expert proposal builder).

## Tasks
- T1 (S1) indexer reducer, handlers, endpoint, ShiftAccessManager registered as discovered contract. Done.
- T2 (S2-S4) lib/roles, RoleChangeForm, RolesPanel, page, nav flag, EN/ES. Done.

## Log
- L1 2026-12-12 Source: Linear SHI-212. Decision: own simulate-then-write instead of ModuleCallForm because grantCommunityRole is gated by CommunityRegistry admins, not AccessManager.canCall, and AccessManager is not an allowlisted proposal target.
- L2 Risk: item 2 (authority wiring UI; no contract change). Independent verification and separate audit still required by the issue.
