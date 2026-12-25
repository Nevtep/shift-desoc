# SHI-236 Deployer and founders are real community members
Branch claude/fix-shi-236-member-sbt-401f26 (PR against ia/develop). Runner: Hardhat (deploy lib), vitest (web). Delivery: single PR, work-unit commits.
Risk: item 2/5 (deploy flow, authority wiring; AccessManager roles touched during bootstrap).

## Specs
- S1 "Deploy scripts (`scripts/hardhat/community-deploy-lib.ts` and entry scripts) and the wizard bootstrap define the `community-member` credential type and mint the member SBT to the deployer and to every founder wallet, before the authority handoff, in both authority modes."
- S2 "Verification scripts and the wizard post-deploy checks assert the deployer is a member and the type exists."
- S3 "rename \"course/curso\" to a neutral term in EN and ES (prefer \"credential type\" / \"tipo de credencial\", with \"certification\" only where it describes issued credentials). Keep on-chain identifiers untouched."
- S4 Idempotent: re-running the step changes nothing and never fails on an existing type or member.
- S5 Existing communities (like community 1) can be fixed without redeploying: script for admin-managed, proposal payload for governance-managed.

## Findings (L2)
- Member SBT = `CredentialManager.grantCredential(MEMBER_COURSE, wallet)` after `defineCourse(MEMBER_COURSE, verifier, true)` (ADMIN role) ; grant needs `CREDENTIAL_MANAGER_APPROVER_ROLE` (both already in access-matrix.json). `isMember`/`memberTokenId` read it; indexer already projects it.
- Wizard already admits the connected wallet through `BootstrapCoordinator.bootstrapMembership` (SHI-210); founders from SHI-231 get tokens only. Script path (`community-deploy-lib.ts`) never defines the type nor admits anyone.
- No Solidity change: `bootstrapMembership` is idempotent and takes one founder, so extra founders get one extra call each.

## Tasks
- T1 (S1,S4) Hardhat: `ensureCommunityMembers` in the deploy lib, called in `wireCommunityRoles` before handoff; tests first.
- T2 (S2) `verifyCommunityDeployment` asserts type + deployer membership; tests.
- T3 (S5) `scripts/hardhat/backfill-community-members.ts`.
- T4 (S1,S2) Wizard: admit every founder (extra planned txs), snapshot + checks for type and deployer membership; tests first.
- T5 (S3) Rename course wording: i18n EN/ES, components, docs EN/ES.

## Log
- L1 Original request: "Implement Linear SHI-236 ... right after deploy, the deployer and every founder wallet are active community members and the `community-member` credential type exists, in both authority modes, minted while the deployer still holds ADMIN and before the handoff." (session brief)
- L2 Findings above.
