# Access Role Matrix: the one place to edit

Every restricted (AccessManaged `restricted`) external function maps to an AccessManager role. That mapping lives in **one file**:

`apps/web/lib/deploy/access-matrix.json`

It holds the role-id table (`roles`), the wired entries (`entries`: module key, Solidity contract, role, signatures) and the explicit `unwired` list. `ADMIN` entries use the AccessManager `ADMIN_ROLE`; the timelock holds it after the governance handoff, so the matrix is the same in Admin-managed and Governance-managed mode (this is a data file, not a policy: the staged authority lifecycle is unchanged).

## Who reads it

| Consumer | How |
| --- | --- |
| Deploy wizard (`factory-step-executor.ts`) | builds the `bootstrapAccessAndRuntime` selector assignments |
| Hardhat deploy (`scripts/hardhat/access-matrix.ts` → `wireCommunityRoles`) | `setTargetFunctionRole`, signatures resolved against the compiled ABI |
| Manager access inspection (`access-inspection.ts`) | `ACCESS_WIRING_CHECKS` |
| `apps/web/scripts/verify-access-wiring.mjs` | on-chain verification, via `access-matrix-checks.mjs` |
| Draft-composer allowlist (`pnpm generate:composer-allowlist`) | ADMIN signatures → `base-sepolia-v1.json`, `specs/010.../contracts/*.json` |

## Adding a restricted function

1. Add the Solidity function with `restricted`.
2. Add its canonical signature to the right `entries` item in `access-matrix.json` (same module + role group; create a new item for a new role, and add the role id to `roles` and `scripts/roles.ts` / `contracts/libs/Roles.sol`). If you deliberately do not wire it, add it to `unwired` with the reason.
3. `pnpm hh:compile && node scripts/copy-web-deploy-artifacts.js` so the bundled ABI contains it.
4. If it is ADMIN-gated and governance should be able to call it, run `pnpm generate:composer-allowlist` and commit the regenerated files.
5. Role **grants** (which account holds a non-ADMIN role) are not part of the matrix: they stay in `factory-step-executor.ts` (`roleGrants`) and `community-deploy-lib.ts` (`grantRole`).
6. Run `pnpm --filter @shift/web test:unit`. `tests/unit/lib/deploy/access-matrix.test.ts` fails when a `restricted` function is missing from both `entries` and `unwired`, when a signature is not in the compiled ABI, when role ids drift from `scripts/roles.ts`, when the allowlist is stale or when a consumer copies the list again.

Never copy the list into a consumer: derive it from the registry.

## Treasury guardian role

`TREASURY_GUARDIAN_ROLE = 18` (`contracts/libs/Roles.sol`, `scripts/roles.ts`, `access-matrix.json` `roles`). It only lets its holders call `TreasuryPolicyGuard.pause()`; the guard checks `hasRole` directly, so no selector is mapped. `TreasuryPolicyGuard` admin operations are `ADMIN` and are added to `entries` at the freeze gate (see SHI-244, "Integration wiring needed at freeze"). See [Safe Treasury](Safe-Treasury.md).
