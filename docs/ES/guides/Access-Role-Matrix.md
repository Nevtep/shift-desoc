# Matriz función-rol de acceso: el único lugar a editar

Cada función externa restringida (`restricted` de AccessManaged) se asigna a un rol del AccessManager. Esa asignación vive en **un solo archivo**:

`apps/web/lib/deploy/access-matrix.json`

Contiene la tabla de ids de rol (`roles`), las entradas cableadas (`entries`: clave del módulo, contrato Solidity, rol, firmas) y la lista explícita `unwired`. Las entradas `ADMIN` usan el `ADMIN_ROLE` del AccessManager; el timelock lo recibe en el traspaso a gobernanza, por lo que la matriz es la misma en modo Admin-managed y Governance-managed (es un archivo de datos, no política: el ciclo de autoridad por etapas no cambia).

## Quién la lee

| Consumidor | Cómo |
| --- | --- |
| Wizard de despliegue (`factory-step-executor.ts`) | arma las asignaciones de selectores de `bootstrapAccessAndRuntime` |
| Despliegue Hardhat (`scripts/hardhat/access-matrix.ts` → `wireCommunityRoles`) | `setTargetFunctionRole`, firmas resueltas contra el ABI compilado |
| Inspección de acceso del Manager (`access-inspection.ts`) | `ACCESS_WIRING_CHECKS` |
| `apps/web/scripts/verify-access-wiring.mjs` | verificación on-chain, vía `access-matrix-checks.mjs` |
| Allowlist del compositor de borradores (`pnpm generate:composer-allowlist`) | firmas ADMIN → `base-sepolia-v1.json`, `specs/010.../contracts/*.json` |

## Agregar una función restringida

1. Agregá la función Solidity con `restricted`.
2. Agregá su firma canónica al grupo correcto de `entries` en `access-matrix.json` (mismo módulo y rol; creá un grupo nuevo para un rol nuevo y sumá el id a `roles` y a `scripts/roles.ts` / `contracts/libs/Roles.sol`). Si deliberadamente no se cablea, agregala a `unwired` con el motivo.
3. `pnpm hh:compile && node scripts/copy-web-deploy-artifacts.js` para que el ABI empaquetado la incluya.
4. Si es ADMIN y gobernanza debe poder llamarla, ejecutá `pnpm generate:composer-allowlist` y commiteá los archivos regenerados.
5. Los **otorgamientos** de rol (qué cuenta tiene un rol no ADMIN) no forman parte de la matriz: siguen en `factory-step-executor.ts` (`roleGrants`) y `community-deploy-lib.ts` (`grantRole`).
6. Ejecutá `pnpm --filter @shift/web test:unit`. `tests/unit/lib/deploy/access-matrix.test.ts` falla si una función `restricted` no está ni en `entries` ni en `unwired`, si una firma no está en el ABI compilado, si los ids de rol se desvían de `scripts/roles.ts`, si la allowlist quedó vieja o si un consumidor vuelve a copiar la lista.

Nunca copies la lista en un consumidor: derivala del registro.
