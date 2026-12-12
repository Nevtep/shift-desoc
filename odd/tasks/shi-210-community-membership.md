# SHI-210 Community membership (credential + invitations + isMember)
Branch feat/SHI-210/community-membership. Runner: forge test. Delivery: ask-on-risk.

## Specs
- S1 `CredentialManager.isMember(address)` / `memberTokenId(address)`: true iff the wallet holds an active credential of course `community-member`; other courses never make a member.
- S2 Revocation clears the holder's active credential (only if it is that very token), `isMember` becomes false and the wallet can apply again (absorbs SHI-189).
- S3 `grantCredential(courseId, applicant)` approver-only; resolves a pending application; rejects zero address, unknown course, duplicates.
- S4 `MembershipInvites`: `invite` (member only, not already a member, one open invite per invitee, per-inviter pending limit, TTL), `cancelInvite` (inviter only), `accept` (invitee; invalid if expired or inviter lost membership). TTL and limit from ParamController with defaults 7 days / 5.
- S5 No MembershipToken/voting power is minted on admission.
- S6 Wizard/bootstrap: approver selectors include `grantCredential`; course definition + deployer admission + MembershipInvites deployment/registration are wired with SHI-211 (needs registry/indexer discovery decision).

## Tasks
- T1 (S1-S3) CredentialManager views, revocation coherence, grantCredential + tests. Route inline. Done.
- T2 (S4) MembershipInvites + tests. Route inline. Done.
- T3 (S6) Role selectors + docs EN/ES. Done. Wizard course/admission wiring: deferred to SHI-211.

## Log
- L1 2026-12-12 Source: Linear SHI-210; membership design agreed with the owner: credential SBT only, no voting power, join by request or invitation.
- L2 Foundry full suite 556 passed. Risk: item 2/3 (new approver role, ABI consumed by others).
