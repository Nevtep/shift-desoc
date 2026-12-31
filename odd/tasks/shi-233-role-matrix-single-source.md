# SHI-233 Single source of truth for the admin function-to-role matrix
Branch claude/imp-shi-233-role-matrix-c10b00 (PR against ia/develop). Runner: `pnpm --filter @shift/web test:unit` (vitest) + `pnpm hh:compile` + `node scripts/copy-web-deploy-artifacts.js --check`. Delivery: ask-on-risk. Risk: item 2/3/5 (authority wiring, always high in Shift).

## Specs
- S1 One canonical registry `apps/web/lib/deploy/access-matrix.json` (module key, contract, signature, role name, plus the role-id table and the authority-mode rule: `ADMIN` entries require the timelock to hold ADMIN after handoff). Typed accessors in `apps/web/lib/deploy/access-matrix.ts`.
- S2 Every consumer reads that registry; no hand-copied selector/role list remains: `factory-step-executor.ts` (`selectorRoleAssignments`), `access-inspection.ts` (`ACCESS_WIRING_CHECKS`), `apps/web/scripts/verify-access-wiring.mjs` (`CHECKS`), `scripts/hardhat/community-deploy-lib.ts` (`wireCommunityRoles` setRole calls), the draft-composer allowlist generator / `permission-matrix.ts` (today regex-parse the executor source) and `base-sepolia-v1.json` (generated, drift-checked).
- S3 Behavior is identical: same selectors, same roles, same staged authority lifecycle. Proven by a snapshot of every consumer taken BEFORE the change (`apps/web/tests/unit/fixtures/access-matrix-before.json`). The only allowed differences are the drift fixes listed in L2, each asserted explicitly.
- S4 Guard tests: every `restricted` external function of the deployed modules (Solidity under `contracts/`) is in the matrix or in an explicit `unwired` list with a reason; every matrix signature exists in the bundled ABI; every consumer equals the source; role ids equal `scripts/roles.ts` / `contracts/libs/Roles.sol`.
- S5 Docs EN and ES name the single place to edit when adding a restricted function.

## Tasks
- T1 (S3) Snapshot fixture of the current effective matrix per consumer + this document. Inline. Done (feb994a).
- T2 (S1,S4) Registry JSON + typed module + guard tests (ABI, Solidity restricted scan, role ids, snapshot equivalence, allowlist, guided templates, no-copy). Inline. Done.
- T3 (S2) Web consumers: executor, access-inspection, verify-access-wiring.mjs, permission-matrix / allowlist generator. Inline. Done.
- T4 (S2) Hardhat `wireCommunityRoles` reads the registry (scripts/hardhat/access-matrix.ts); hardhat deploy tests pass. Inline. Done.
- T5 (S5) Docs EN/ES (docs/{EN,ES}/guides/Access-Role-Matrix.md). Inline. Done.
- T6 Independent verification pass over the diff; fix findings. PR, merge, Linear Done.

## Log
- L1 2026-12-12 Request (SHI-233): "Single source of truth for the admin function-to-role matrix (wizard, access inspection, allowlists, scripts)". Outcome: one canonical definition (module, signature, role, authority mode) from which every consumer reads, plus a test that fails when a consumer diverges or a `restricted` function is missing.
- L2 Snapshot findings (T1). Effective sets per consumer: executor 80, verify script 79, access inspection 79, hardhat 82, allowlist 58 (ADMIN only). Real drift found:
  - verify script + access inspection carry stale `proposeValuableAction` and `update` signatures (older struct without two bytes32 fields); the bundled ABI and the executor have the right ones, so the Base Sepolia verification and the Manager access panel probe the wrong selectors.
  - `CredentialManager.grantCredential` (SHI-210) is wired by the executor but missing from the verify script and the inspection.
  - hardhat wires `VerifierManager.selectJurorsExcluding` (CALLER role) and `HousingManager.setParamController` (ADMIN) but the wizard executor does not. Union adopted: the registry carries them, so the wizard now wires them too (selectJurorsExcluding moves from the default ADMIN role to the CALLER role; role GRANT to commerceDisputes is a separate matter, not in scope).
  - Restricted functions in no matrix: `CommerceDisputes.setJuryConfig`, all `DraftsManager` restricted functions, all `CommunityToken` restricted functions. They fall back to the AccessManager default (ADMIN_ROLE) today; wiring them is a policy decision, so they go into the registry `unwired` list with a reason, not into `entries`.
- L3 Deleted: ~150 hand-copied signature lines in the executor (`selectorRoleAssignments` + duplicated ROLES table), the 79-line `ACCESS_WIRING_CHECKS` and `CHECKS` copies, ~150 lines of hardhat `setRole` selector lists, and the regex parser of the executor source in `permission-matrix.ts`. Regenerated tracked artifacts: allowlist profile (+`housingManager.setParamController`, 58 -> 59), specs/010 timelock-surface (+setParamController, +createElection which the committed artifact lacked), permission-matrix.json (source file/line now the registry).
- L4 Unwired restricted functions (CommerceDisputes.setJuryConfig, DraftsManager.*, CommunityToken.*) are recorded under `unwired`; wiring them is a policy decision for a follow-up. Role grants are intentionally not part of the matrix (CommerceDisputes still lacks the VERIFIER_MANAGER_CALLER_ROLE grant in the wizard `roleGrants`; hardhat grants it).
