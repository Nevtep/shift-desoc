# redeploy-checklist

Objective: a rehearsed, copy-paste Base Sepolia redeploy checklist (EN + ES) for the merged `ia/develop`, backed by a local end-to-end rehearsal and a gas estimate.
Branch: docs/redeploy-checklist. Delivery: single PR against ia/develop. Test runner: `pnpm deploy:rehearse` (Hardhat, in-process).

## Specs

- S1 Run a FULL community deploy on a local Hardhat network with the real lib functions in the real order: shared infra, community stack with Safe provisioning + guard, role wiring with governance handoff, VERIFY.
- S2 Confirm: treasury is a Safe owned by the Timelock (threshold 1, guard and module guard installed, no modules); deployer lost ADMIN, guardian and registry admin; the community-member course verifier rotated; the access-matrix rows are applied; CommunityToken, RevenueRouter, HousingManager and the registry point at the Safe; cohort, marketplace wiring; pause switches present and gated.
- S3 Estimate gas per script and per contract from the local run; state the Base Sepolia gas price as an assumption.
- S4 `docs/EN/guides/Base-Sepolia-Redeploy-Checklist.md` and the ES counterpart: exact commands in order, env var NAMES only, outputs and where records are written, indexer and Manager steps, verification commands and expected results, rollback.
- S5 One PR against ia/develop; do not merge. No secrets, no `.env*` reads, no AI attribution.

## Tasks

- T1 (S1, S2) `scripts/hardhat/rehearse-redeploy.ts` + `pnpm deploy:rehearse`: inline. Done.
- T2 (S3) gas per phase and per target from the same script: inline. Done.
- T3 (S4) EN and ES checklist; links from the admin validation runbook: inline. Done.
- T4 (S5) commit, push, PR.

## Log

- L1 Request (peer session): LOCAL REDEPLOY REHEARSAL + CHECKLIST on a new branch from origin/ia/develop; fix any breakage with tests first; gas estimate; EN/ES checklist; one PR; run `gentle-ai review assess` and relay the consent envelope verbatim if `review_due`.
- L2 Rehearsal result: all 31 invariant checks pass on the first full run of the real functions (no breakage found, so no code fix was needed). Total 88,168,241 gas over 156 transactions (two guardians, after L7): shared infra 13,467,798 (9), community stack + Safe + guard + helper 67,600,285 (58), wiring + governance handoff 7,100,158 (89), VERIFY 0.
- L3 In-process Hardhat never reuses shared infra (`deploySharedInfraIfMissing` ignores the record on `hardhat`), so `deployCommunityStack` redeploys it there. The rehearsal excludes that redundant 13,467,810 gas from the community-stack phase; on a real network the record written by `deploy-shared-infra.ts` is reused.
- L4 Findings recorded in the checklist (not code changes): (a) `deploy-community-stack.ts` overwrites `startBlock` in the record with the block at the END of the stack deploy, so the indexer start block must be captured right after shared infra (the registry emits `ModuleAddressUpdated` during the stack deploy); (b) the previous record points at live old shared infra and would be reused, so the record must be removed (or `SHIFT_FORCE_REDEPLOY_SHARED_INFRA=1`, which keeps the old, lower `startBlock`); (c) `config/safe-deployments.json` has `safeHandoffHelper: null` for 84532, so every community deploys its own helper until the address is recorded; (d) wiring and VERIFY rebuild the config from env, so deploy and verify must share `FOUNDER_ADDRESS` / `TREASURY_GUARDIANS`; (e) the interrupted-guard recovery path and the post-ADMIN-revoke recovery are not rehearsed.
- L5 Out of scope, left as follow-ups: `deploy-hardhat-staged.ts` and `benchmark-community-gas.ts` still deploy an EOA treasury (`allowLegacyEoaTreasury`); `factory-deploy.ts` is stale.
- L6 Native review: `gentle-ai review assess` result is recorded in the PR; consent is the human's.
- L7 Peer verification of #194: (1) `post-deploy-role-wiring.ts` never read `TREASURY_GUARDIANS` while VERIFY did (multi-guardian runs failed 3.4). Fixed with RED test `test/hardhat/communityEnvConfig.test.ts`: `scripts/hardhat/env-config.ts` `communityConfigFromEnv` is now the single env-to-config path of deploy-community-stack, post-deploy-role-wiring and the rehearsal, which now uses two guardians and lets VERIFY read the env. (2) Docs: export block, `TREASURY_VAULT` note, unset of the legacy flags, start block wording, prepare-start path, safe step 1. (3) `bump-nonce.ts` now defaults to 0.05/0.01 gwei on base_sepolia and refuses above 0.1/0.02. (4) `NEXT_PUBLIC_RPC_BASE_SEPOLIA` stays: it is read by `createShiftConfig` in `packages/shared/src/wagmi.ts`, which apps/web uses; the doc now names that file.
