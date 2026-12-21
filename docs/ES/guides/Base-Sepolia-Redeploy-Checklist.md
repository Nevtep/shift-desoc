# Lista de verificación del redespliegue en Base Sepolia

Guía para copiar y pegar del redespliegue completo en Base Sepolia desde `ia/develop` ya integrada (contratos A1-A3, tesorería Safe, cableado del freeze gate, la tienda en USDC con reclamos, permisos SBT y sanciones de posición). Enumera los comandos reales en orden, los **nombres** de las variables de entorno que lee cada paso (nunca valores), qué escribe cada script, cómo verificar el resultado y qué hacer si un paso falla.

Todas las cifras salen de un ensayo local con las mismas funciones de la librería, en el mismo orden, sobre la red Hardhat en proceso (`pnpm deploy:rehearse`, 2026-12-20): pasaron todas las comprobaciones de invariantes. Esta lista **no** se ha ejecutado todavía en Base Sepolia; la primera ejecución es la prueba, y cualquier diferencia con los resultados esperados es un hallazgo que hay que registrar.

## 0. Qué reemplaza el redespliegue

| Capa | Antes | Después |
| --- | --- | --- |
| Infra compartida (ParamController, CommunityRegistry, BootstrapCoordinator, cinco fábricas de capas) | Despliegue anterior en `deployments/base_sepolia.json` | Direcciones nuevas; las viejas se abandonan, no se actualizan. Hay que redesplegarlas: `CoordinationLayerFactory.deployLayer` tiene una firma nueva (también crea WorkOffers y [JuryRandomness](../contracts/JuryRandomness.md)), y ParamController tiene el nuevo período de revisión |
| Stack de la comunidad (30 contratos más el helper de traspaso del Safe: el catálogo de la tienda, los permisos SBT, las sanciones de posición, InvestorApproval, WorkOffers y JuryRandomness forman parte) | Comunidad anterior | Comunidad nueva; el `communityId` sale del registro nuevo |
| Tesorería | EOA del deployer o un Safe anterior | Safe v1.5.0 (SafeL2) aprovisionado por el script, protegido por `TreasuryPolicyGuard` y con el Timelock de la comunidad como dueño tras el traspaso |
| Indexador | Indexa el registro viejo | Debe apuntar al nuevo `CommunityRegistry` y reprocesar desde el nuevo bloque inicial |
| Manager | Lee las direcciones compartidas viejas | Debe configurarse con las direcciones compartidas nuevas |

Requisitos en tu máquina: una clave de deployer con fondos disponible para Hardhat como `PRIVATE_KEY`, `jq`, Foundry (`cast`), `pnpm` y un RPC de Base Sepolia que sirva `eth_getLogs` para el indexador. Los contratos canónicos de Safe v1.5.0 ya existen en Base Sepolia (`config/safe-deployments.json`, cadena `84532`); el script verifica sus code hashes antes de usarlos y nunca los despliega.

## 1. Verificación previa (sin transacciones)

```bash
git status --short                                  # no debe imprimir nada: haz commit o stash de los cambios locales antes
git checkout ia/develop && git pull
pnpm install
pnpm hh:compile --force                              # recompilación completa; ver la nota de abajo
node scripts/copy-web-deploy-artifacts.js --check   # los artefactos del asistente no deben haber cambiado
pnpm forge:build                                     # regenera ABIs; un diff solo de metadatos es normal
# debe terminar en "ABI entries changed in: none"
node -e 'const x=require("child_process").execSync,fs=require("fs");const f=x("git diff --name-only -- apps/web/abis apps/indexer/abis").toString().split("\n").filter(Boolean);const bad=f.filter(p=>JSON.stringify(JSON.parse(x("git show HEAD:"+p,{maxBuffer:1e8})).abi)!==JSON.stringify(JSON.parse(fs.readFileSync(p)).abi));console.log(f.length+" files changed, ABI entries changed in: "+(bad.join(", ")||"none"))'
git restore apps/web/abis apps/indexer/abis          # solo si la línea anterior dice none
git status --short apps/web apps/indexer             # no debe imprimir nada
pnpm deploy:rehearse                                 # ensayo local de punta a punta, termina con "Rehearsal OK"
```

Compila con `--force`. La compilación usa `viaIR`, así que el bytecode de creación depende de qué archivos se compilan juntos: después de una compilación incremental, `--check` puede marcar contratos como desactualizados aunque su código y su ABI no hayan cambiado (reproducido con `PositionManager`, `CredentialManager` y `TreasuryAdapter`). Los scripts de despliegue y de ensayo usan los mismos artefactos de Hardhat, así que no cambies contratos ni recompiles entre este paso y el paso 3; si lo haces, repite este paso. Nunca hagas commit de un bundle regenerado a partir de una compilación incremental.

`pnpm forge:build` regenera los JSON de `apps/web/abis` y `apps/indexer/abis`. En un checkout limpio pueden quedar idénticos; en un checkout con una caché de compilación anterior pueden diferir todos, solo en los metadatos de compilación (`metadata`, `rawMetadata` y la cola de metadatos del bytecode). Las notas de lint de forge que imprime, y el aviso `Missing ... ISafeGuards.sol/ISafeGuards.json` de `[copy-web-abis]` / `[copy-ponder-abis]`, son esperados: `ISafeGuards.sol` solo declara un enum e interfaces con otros nombres, así que no existe un artefacto con ese nombre.

`pnpm deploy:rehearse` (`scripts/hardhat/rehearse-redeploy.ts`) despliega Safe v1.5.0 desde los artefactos de `@safe-global/safe-smart-account` en la red en proceso (sin fork), ejecuta infra compartida, stack con Safe y guard, cableado de roles con el traspaso a gobernanza y VERIFY, comprueba los invariantes de la sección 6 e imprime el gas por fase. Modifica `deployments/hardhat.json` y `deployments/latest.json`; descártalo con `git checkout deployments`.

Si el primer `git status --short` imprime algo, o la comprobación de ABIs nombra algún archivo, detente: los bundles y ABIs del repositorio deben ser los que despliegas.

## 2. Entorno (solo nombres)

Defínelas en tu shell o en el `.env` sin versionar que cargan los scripts. No pegues valores en el repositorio, en un ticket ni en un chat.

| Nombre | Lo usa | Notas |
| --- | --- | --- |
| `PRIVATE_KEY` | todos los scripts Hardhat | Deployer. Es el administrador temporal y el dueño temporal del Safe. |
| `RPC_BASE_SEPOLIA` | scripts Hardhat, indexador | Si falta, usa el endpoint público. El indexador necesita un proveedor que sirva `eth_getLogs`. |
| `MAX_FEE_PER_GAS_GWEI`, `MAX_PRIORITY_FEE_PER_GAS_GWEI` | scripts Hardhat | Opcionales. En `base_sepolia` el script rechaza valores por encima de 0,1 y 0,02 gwei. Sin ellas usa la propina que sugiere el nodo, nunca por encima de esos límites. Si la tarifa base supera el límite, se detiene antes de la primera transacción, o espera hasta 15 minutos en medio de una ejecución. |
| `RPC_OPERATION_DELAY_MS` | scripts Hardhat | Pausa opcional entre operaciones si el RPC limita la tasa. |
| `FOUNDER_ADDRESS` | stack, cableado, verify | Fundador; guardián por defecto. Por defecto, el deployer. |
| `TREASURY_VAULT` | stack, cableado | El flujo Safe lo ignora: el Safe aprovisionado lo reemplaza. Déjala sin definir. |
| `TREASURY_GUARDIANS` | stack, cableado, verify | Lista opcional separada por comas. Por defecto, el fundador. En una comunidad gobernada, incluye al deployer solo si también es fundador: conserva el rol de guardián tras el traspaso y VERIFY no marca un deployer incluido por error. El asistente aplica la misma regla a sus billeteras fundadoras. |
| `INITIAL_MEMBERSHIP_TOKENS` | stack, cableado | Monto en wei acuñado al fundador. `> 0` elige **gobernanza** (traspaso al Timelock); `0` deja la comunidad administrada. |
| `HANDOFF_TO_GOVERNANCE` | stack, cableado | Opcional `true`/`false`. `true` exige `INITIAL_MEMBERSHIP_TOKENS > 0`. |
| `COMMUNITY_NAME`, `COMMUNITY_DESCRIPTION`, `COMMUNITY_METADATA_URI` | stack, cableado | Identidad de la comunidad. |
| `TREASURY_STABLE_TOKEN`, `SUPPORTED_TOKENS` | stack, cableado | El token de pago de la tienda (USDC de Base Sepolia; es el token con el que se paga cada pedido del Marketplace) y los tokens aceptados. **Se debe definir `TREASURY_STABLE_TOKEN`:** si falta, toma la dirección de la wallet del deployer, el Marketplace la conserva para siempre y VERIFY igual pasa. |
| `COMMERCE_ARBITRATOR` | cableado, verify | Contrato árbitro ERC-792 para los reclamos de la tienda. Si falta, no se puede reclamar ningún pedido, y después del traspaso solo lo fija una propuesta de gobernanza. |
| `INVESTMENT_ARBITRATOR` | cableado, verify | Contrato árbitro ERC-792 opcional para los hitos de inversión (`InvestmentCohortManager.setArbitrator`). Si falta, no se pueden crear rondas con hitos (las rondas de un solo tramo sí), y después del traspaso solo lo fija una propuesta de gobernanza. Kleros V2 todavía no tiene gateway en Base: el contrato que se configure aquí **no es un jurado externo** y así debe describirse en los términos de inversión. El script rechaza una dirección sin código. |
| `WORK_OFFERS_ARBITRATOR` | cableado, verify | Contrato árbitro ERC-792 opcional para las ofertas de trabajo (`WorkOffers.setArbitrator`). Si falta, no se puede publicar ninguna oferta de trabajo, y después del traspaso solo lo fija una propuesta de gobernanza. El script rechaza una dirección sin código. Ver "Árbitros" más abajo. |
| `JURY_VRF_WRAPPER` | stack, cableado, verify | Opcional. El Wrapper de Chainlink, que da el número aleatorio de cada jurado. Si falta, los scripts usan la dirección configurada para la red. En una red sin dirección configurada y sin esta variable, el despliegue se detiene antes de la primera transacción. Ver [el Wrapper de cada red](../contracts/JuryRandomness.md#ajustes). |
| `JURY_VRF_CONFIRMATIONS` | stack, cableado, verify | Opcional. Bloques que Chainlink espera antes de responder, un número entero de 0 a 200. Si falta, los scripts usan el valor configurado para la red. El contrato JuryRandomness lo conserva para siempre. |
| `EXECUTION_DELAY`, `PROPOSAL_THRESHOLD` | stack, cableado | Retraso del timelock en segundos, y umbral. El retraso (1 día) y el período de votación (5 días) no son variables: vienen de `contracts/libs/GovernanceTiming.sol`, y `VOTING_DELAY` y `VOTING_PERIOD` ya no se leen. |
| `VERIFIER_PANEL_SIZE`, `VERIFIER_MIN`, `MAX_PANELS_PER_EPOCH`, `USE_VPT_WEIGHTING`, `MAX_WEIGHT_PER_VERIFIER`, `COOLDOWN_AFTER_FRAUD`, `VPT_METADATA_URI` | stack, cableado | Parámetros de verificación. |
| `INVESTOR_SHARE_CAP_BPS`, `WORK_SHARE_BPS` | stack, cableado | Política de ingresos, en bps (0 a 10000). El tope es lo máximo de cada venta comprometido con cohortes de inversores; la parte de trabajo reparte el resto entre posiciones y tesorería. Valores por defecto `5000` y `5000`; la gobernanza puede cambiarlos después. |
| `SHIFT_FORCE_REDEPLOY_SHARED_INFRA` | infra compartida | `1` fuerza una infra compartida nueva aunque el registro apunte a código vivo. Ver el paso 3. |

Exporta la configuración de la comunidad una sola vez, en la misma shell, antes de los pasos 3.2 a 3.4. Reemplaza cada marcador `<...>`; ninguno es un secreto, y `PRIVATE_KEY` y `RPC_BASE_SEPOLIA` se quedan en tu entorno sin versionar. Los comandos `cast` de esta guía leen `RPC_BASE_SEPOLIA` de la shell: un valor que solo está en `.env` queda vacío allí, así que cárgalo también en la shell.

```bash
export COMMUNITY_NAME="<nombre de la comunidad>"
export FOUNDER_ADDRESS=<dirección de la billetera del fundador>
export TREASURY_GUARDIANS=<dirección de la billetera del fundador>[,<dirección del segundo guardián>]   # el deployer solo si es fundador
export INITIAL_MEMBERSHIP_TOKENS=<cantidad de tokens del fundador en wei>                               # > 0 => gobernanza; sin definir o 0 termina administrada
export TREASURY_STABLE_TOKEN=<dirección de USDC en Base Sepolia>
export SUPPORTED_TOKENS=<dirección de USDC en Base Sepolia>
export COMMERCE_ARBITRATOR=<dirección del contrato árbitro>   # sin definir = despliegue sin reclamos
export INVESTMENT_ARBITRATOR=<dirección del contrato árbitro> # sin definir = despliegue sin rondas con hitos
export WORK_OFFERS_ARBITRATOR=<dirección del contrato árbitro> # sin definir = despliegue sin ofertas de trabajo
# export JURY_VRF_WRAPPER=<dirección del Wrapper de VRF>     # solo para reemplazar la configurada para la red
# export JURY_VRF_CONFIRMATIONS=<bloques>                     # solo para reemplazar el valor configurado para la red
export INVESTOR_SHARE_CAP_BPS=5000                            # valor por defecto
export WORK_SHARE_BPS=5000                                    # valor por defecto
unset SHIFT_ENABLE_LEGACY_DEPLOY SHIFT_ENABLE_BACKFILL SHIFT_ENABLE_MIXED_MODE                          # cualquiera de estas hace fallar todos los pasos del despliegue
```

El cableado posterior y VERIFY reconstruyen la configuración con las mismas variables, así que **exporta los mismos valores en los pasos 3.3 y 3.4** que usaste en el despliegue del 3.2. Un `FOUNDER_ADDRESS` o `TREASURY_GUARDIANS` distinto hace fallar VERIFY en la comprobación de guardianes.

**Árbitros.** Los tres árbitros son independientes; pueden ser el mismo contrato. Los scripts y el asistente los fijan con `extraData` vacío (`0x`). Para elegir una corte, o para fijar un árbitro después, hay que llamar a `setArbitrator(address,bytes)` en el módulo:

- Comunidad administrada: la envía la wallet del admin, por ejemplo `cast send <workOffers> "setArbitrator(address,bytes)" <árbitro> <extraData> --rpc-url $RPC_BASE_SEPOLIA --account <nombre>`.
- Comunidad gobernada: la misma llamada va en una propuesta de gobernanza.

Las ofertas, rondas y disputas que ya existen conservan el árbitro que tenían. El árbitro tiene 90 días para fallar. El límite es una red de seguridad para un árbitro que nunca responde; la duración normal depende de la corte elegida en `extraData`, por lo que conviene elegir una con períodos cortos. Con Kleros, algunas cortes resuelven en cerca de una semana, y la general puede tardar varias semanas con apelaciones.

Los scripts rechazan las redes de producción, como Base, y las que no tienen límites de tarifas. Para otra red, consulta [Desplegar en otra red](./Deploy-On-Another-Network.md).

## 3. Despliegue, en orden

El comando único `pnpm deploy:base-sepolia` ejecuta los cuatro scripts seguidos. La primera vez ejecútalos de a uno, para capturar el bloque inicial (lo necesita el indexador) y detenerte ante un fallo.

**3.0 Reiniciar el registro de despliegue.** El registro anterior apunta a infra compartida vieja pero viva, que la librería reutilizaría. El registro viejo queda en el historial de git.

```bash
rm deployments/base_sepolia.json deployments/latest.json
```

(Alternativa: conserva los archivos y exporta `SHIFT_FORCE_REDEPLOY_SHARED_INFRA=1` para el paso 3.1. Entonces `startBlock` conserva el valor viejo, más bajo: usa como `START_BLOCK` y como `COMMUNITY_REGISTRY_START_BLOCK` del indexador el bloque del registro nuevo (el de su transacción de despliegue). El valor viejo no rompe nada, pero el indexador reprocesa más bloques de los necesarios.)

**3.1 Infra compartida** (9 transacciones, unos 13,6 M de gas)

```bash
npx hardhat run scripts/hardhat/deploy-shared-infra.ts --network base_sepolia
START_BLOCK=$(jq -r .startBlock deployments/base_sepolia.json); echo "$START_BLOCK"
```

Escribe `deployments/base_sepolia.json` y `deployments/latest.json` (`addresses`: `paramController`, `communityRegistry`, `bootstrapCoordinator` y las cinco `*LayerFactory`; `startBlock`). Imprime las líneas `NEXT_PUBLIC_*` para el Manager (sección 5).

Anota ahora el valor de `START_BLOCK`. El paso 3.2 reemplaza `startBlock` en el registro con el bloque donde **empezó** el despliegue de esa comunidad. El indexador necesita el anterior, para ver todas las comunidades del registro.

**3.2 Stack de la comunidad con Safe, guard y helper** (66 transacciones, unos 73,4 M de gas)

```bash
npx hardhat run scripts/hardhat/deploy-community-stack.ts --network base_sepolia
```

En orden: `AccessManager`, el Safe (`SafeProxyFactory.createProxyWithNonce`, determinista por id de comunidad, y otro si ese Safe ya tiene un guard, como cuando este deployer creó la comunidad 1 de un registro anterior; dueño = deployer, umbral 1, singleton y fallback handler canónicos), los contratos de la comunidad, `SafeHandoffHelper`, `TreasuryPolicyGuard` (fija el code hash del helper), el guard instalado en el Safe (primero el module guard, luego el transaction guard, mediante `execTransaction`), `TreasuryAdapter.setGuard`, el resto de los módulos, `registerCommunity` y las 27 llamadas `setModuleAddress`. Imprime `✅ Community stack deployed (communityId=N)` y el modo de autoridad al que llegará.

Escribe el registro completo (`communityId`, todas las direcciones de módulos, más `treasurySafe`, `treasuryGuard`, `safeHandoffHelper`, `safeSingleton`, `safeFallbackHandler`, `safeProxyFactory`, `safeCodeHashes`, `configuration`).

Comprobar el token de pago antes de seguir; después no se puede cambiar:

```bash
cast call "$(jq -r .addresses.marketplace deployments/base_sepolia.json)" "usdc()(address)" --rpc-url $RPC_BASE_SEPOLIA
```

Tiene que imprimir la dirección de USDC en Base Sepolia.

**3.3 Cableado de roles y traspaso a gobernanza** (111 transacciones, unos 8,4 M de gas)

```bash
npx hardhat run scripts/hardhat/post-deploy-role-wiring.ts --network base_sepolia
```

Aplica cada fila de la matriz de acceso (`apps/web/lib/deploy/access-matrix.json`, 143 filas de selectores), otorga el rol de guardián y `INVESTOR_APPROVAL_OBJECTION_ROLE` (22) al Marketplace, cablea los contratos de inversores (InvestorApproval fijado una vez en el CohortRegistry y en el Marketplace, el router y el cohort manager del CohortRegistry, el router del Marketplace y el árbitro de inversión cuando `INVESTMENT_ARBITRATOR` está definido), permite `RevenueRouter.withdrawTreasury` como llamada de la tesorería para que el Safe pueda cobrar su parte de las ventas, cablea las ofertas de trabajo (registra WorkOffers como módulo de extensión `workOffers`, permite `WorkOffers.publish` como llamada de la tesorería y fija su árbitro cuando `WORK_OFFERS_ARBITRATOR` está definido), cablea los sorteos de jurados (rol 23 a Engagements, rol 24 a JuryRandomness y `Engagements.setJuryRandomness`; hasta entonces nadie puede enviar trabajo), acuña los tokens del fundador, vincula el guard al Timelock y, en modo gobernanza, traspasa el Safe al Timelock (`SafeHandoffHelper.completeHandoff`), transfiere el admin del registro, rota el verificador del curso de miembro de la comunidad y revoca el ADMIN del deployer. Imprime `✅ Role wiring complete (communityId=N, authority=governance-managed)`.

**3.4 VERIFY** (solo lectura)

```bash
npx hardhat run scripts/hardhat/verify-community-deployment.ts --network base_sepolia
```

Imprime `✅ Verification checks passed for communityId=N (governance-managed)`. Cualquier error indica el invariante que falló; no sigas con el indexador hasta que pase.

**3.5 Registrar el helper de traspaso (opcional, ahorra gas en la próxima comunidad).** El paso 3.2 desplegó un `SafeHandoffHelper` porque `config/safe-deployments.json` tiene `"safeHandoffHelper": null` para la cadena `84532`. Para reutilizarlo en comunidades posteriores (scripts y asistente), asigna a ese campo la dirección desplegada (`jq -r .addresses.safeHandoffHelper deployments/base_sepolia.json`) y haz commit. El despliegue compara su code hash con el artefacto compilado antes de instalar un guard que lo fija.

## 4. Commit del registro de despliegue

```bash
git add deployments/base_sepolia.json deployments/latest.json config/safe-deployments.json
git commit -m "chore(deployments): record the Base Sepolia redeploy"
```

Las direcciones son datos públicos de la cadena; ningún archivo contiene claves ni URLs de RPC. `deployments/latest.json` lo sobrescribe la ejecución de cada red, así que haz commit solo si su `network` es `base_sepolia`.

## 5. Indexador y Manager

**Indexador (variables del servicio en Railway, solo nombres):** `PONDER_NETWORK` (`base_sepolia`), `COMMUNITY_REGISTRY_ADDRESS` (el nuevo `communityRegistry`), `COMMUNITY_REGISTRY_START_BLOCK` (el `START_BLOCK` del paso 3.1), `COMMUNITY_REGISTRY_CHAIN_ID` (`84532`), `RPC_BASE_SEPOLIA`, `DATABASE_URL`, `TREASURY_TRACKED_TOKENS` (la dirección de USDC en Base Sepolia; sin ella no se registran las transferencias directas de USDC al Safe) y las variables opcionales de ajuste `PONDER_RPC_MAX_BLOCK_RANGE`, `PONDER_MAX_REQUESTS_PER_SECOND`, `PONDER_POLLING_INTERVAL_MS`, `PONDER_HISTORICAL_MIN_BLOCK_RANGE`. La lectura de lo anterior de un módulo recién registrado (catch-up) también tiene límites opcionales, con valores por defecto adecuados para Base Sepolia: `INDEXER_CATCH_UP_MAX_BLOCKS` (1.296.000), `INDEXER_CATCH_UP_MAX_REQUESTS` (5.000), `INDEXER_CATCH_UP_RETRIES` (5), `INDEXER_CATCH_UP_RETRY_MS` (1.000); ver `apps/indexer/README.md`. El indexador crea el esquema `shift_indexer_state` en esa base de datos (una tabla, `catch_up_failures`); borrarlo solo olvida las fallas contadas hasta ese momento.

1. Define las tres variables del registro y vuelve a desplegar el servicio. Agrega `/config/**` a sus rutas vigiladas en Railway: el indexador lee de ahí la lista de redes y, sin eso, un cambio solo en esa carpeta no lo reconstruye.
2. Al arrancar, `apps/indexer/scripts/prepare-start.js` compara `COMMUNITY_REGISTRY_START_BLOCK` con el valor guardado en la base de datos. Si cambió, borra los metadatos de la app de Ponder para que la indexación reinicie desde el nuevo bloque; las filas de la comunidad vieja no se borran, pero pertenecen a un registro inaccesible. Para un modelo de lectura limpio, apunta `DATABASE_URL` a una base vacía.
3. Espera la puesta al día y comprueba `GET /health` y `GET /communities`. La comunidad nueva debe listar los módulos nuevos, el Safe de tesorería y el guard.

Usa como bloque inicial el bloque del final de la infra compartida (paso 3.1), no el posterior que guarda el paso 3.2: el registro emite `ModuleAddressUpdated` durante el despliegue de la comunidad y el indexador descubre cada módulo a partir de esos eventos.

**Manager (variables de entorno del host, solo nombres):** `NEXT_PUBLIC_COMMUNITY_REGISTRY`, `NEXT_PUBLIC_PARAM_CONTROLLER`, `NEXT_PUBLIC_BOOTSTRAP_COORDINATOR`, `NEXT_PUBLIC_GOVERNANCE_LAYER_FACTORY`, `NEXT_PUBLIC_VERIFICATION_LAYER_FACTORY`, `NEXT_PUBLIC_ECONOMIC_LAYER_FACTORY`, `NEXT_PUBLIC_COMMERCE_LAYER_FACTORY`, `NEXT_PUBLIC_COORDINATION_LAYER_FACTORY` (las líneas que imprime el paso 3.1), más `NEXT_PUBLIC_CHAIN_IDS` (`84532`), `NEXT_PUBLIC_RPC_BASE_SEPOLIA` (RPC del navegador que lee `createShiftConfig` en `packages/shared/src/wagmi.ts`; si falta usa `RPC_BASE_SEPOLIA` y luego el endpoint público), `NEXT_PUBLIC_INDEXER_API_URL`, `NEXT_PUBLIC_GRAPHQL_URL`. Vuelve a desplegar el Manager tras cambiarlas.

## 6. Verificación posterior

```bash
D=deployments/base_sepolia.json
RPC=$RPC_BASE_SEPOLIA
SAFE=$(jq -r .addresses.treasurySafe $D);  GUARD=$(jq -r .addresses.treasuryGuard $D)
TL=$(jq -r .addresses.timelock $D);        AM=$(jq -r .addresses.accessManager $D)
REG=$(jq -r .addresses.communityRegistry $D); CID=$(jq -r .communityId $D)
DEPLOYER=$(jq -r .deployer $D);            GUARDIAN=${FOUNDER_ADDRESS:-$DEPLOYER}
ENG=$(jq -r .addresses.engagements $D);    JR=$(jq -r .addresses.juryRandomness $D)
VM=$(jq -r .addresses.verifierManager $D)
```

| Comprobación | Comando | Esperado |
| --- | --- | --- |
| Dueños del Safe | `cast call $SAFE "getOwners()(address[])" --rpc-url $RPC` | `[<Timelock>]` |
| Umbral del Safe | `cast call $SAFE "getThreshold()(uint256)" --rpc-url $RPC` | `1` |
| Transaction guard | `cast storage $SAFE 0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8 --rpc-url $RPC` | la dirección del guard, con relleno a la izquierda |
| Module guard | `cast storage $SAFE 0xb104e0b93118902c651344349b610029d694cfdec91c589c91ebafbcd0289947 --rpc-url $RPC` | la dirección del guard, con relleno a la izquierda |
| Sin módulos en el Safe | `cast call $SAFE "getModulesPaginated(address,uint256)(address[],address)" 0x0000000000000000000000000000000000000001 10 --rpc-url $RPC` | `[]` |
| Guard vinculado al Timelock | `cast call $GUARD "timelock()(address)" --rpc-url $RPC` | `<Timelock>` |
| El guard fija el helper | `cast call $GUARD "handoffHelper()(address)" --rpc-url $RPC` | el `safeHandoffHelper` registrado |
| El Timelock es ADMIN | `cast call $AM "hasRole(uint64,address)(bool,uint32)" 0 $TL --rpc-url $RPC` | `true, 0` |
| El deployer perdió ADMIN | `cast call $AM "hasRole(uint64,address)(bool,uint32)" 0 $DEPLOYER --rpc-url $RPC` | `false, 0` |
| Guardianes otorgados | `cast call $AM "hasRole(uint64,address)(bool,uint32)" 18 $GUARDIAN --rpc-url $RPC`, una vez por cada dirección de `TREASURY_GUARDIANS` (sin definir: `$GUARDIAN` como está arriba) | `true, 0` |
| Rol de guardián del deployer | `cast call $AM "hasRole(uint64,address)(bool,uint32)" 18 $DEPLOYER --rpc-url $RPC` | `true, 0` si el deployer es uno de esos guardianes (el caso por defecto cuando el fundador es el deployer); si no, `false, 0` |
| Admin del registro = solo el Timelock | `cast call $REG "communityAdmins(uint256,address)(bool)" $CID $DEPLOYER --rpc-url $RPC` (y con `$TL`); `communityAdminCount(uint256)(uint256)` | `false`; `true`; `1` |
| Consumidores de la tesorería | `RevenueRouter.communityTreasuries()`, `HousingManager.communityTreasury()`, `getCommunityModules(cid).treasuryVault` | todos `<Safe>` |
| Cableado de inversores (SHI-333) | `CohortRegistry.revenueRouter()`, `cohortManager()`, `investorApproval()`; `Marketplace.revenueRouter()`, `investorApproval()` | el RevenueRouter, el InvestmentCohortManager y el InvestorApproval de la comunidad; el router del Marketplace igual al del registro |
| Rol de objeción del Marketplace | `cast call $AM "hasRole(uint64,address)(bool,uint32)" 22 <marketplace> --rpc-url $RPC` | `true, 0` |
| Árbitro de inversión | `InvestmentCohortManager.arbitrator()` | `INVESTMENT_ARBITRATOR`, o cero si no está definido |
| RequestHub de esta comunidad | `cast call <requestHub> "communityId()(uint256)" --rpc-url $RPC` | `$CID` |
| Ofertas de trabajo registradas | `cast call $REG "extensionModules(uint256,bytes32)(address)" $CID $(cast keccak workOffers) --rpc-url $RPC` | el `workOffers` registrado |
| La tesorería puede cobrar sus ventas | `TreasuryAdapter.callAllowed(<revenueRouter>, <selector de withdraw>)`; el selector es `cast sig "withdrawTreasury(address,uint256,address)"` | `true` |
| La tesorería puede publicar ofertas | `TreasuryAdapter.callAllowed(<workOffers>, <selector de publish>)`; el selector es `cast sig "publish(uint256,address,uint256,uint32,address,string)"` | `true` |
| Árbitro de ofertas de trabajo | `WorkOffers.arbitrator()` | `WORK_OFFERS_ARBITRATOR`, o cero si no está definido |
| Sorteos de jurados: proveedor | `cast call $ENG "juryRandomness()(address)" --rpc-url $RPC` | `$JR` |
| Sorteos de jurados: Wrapper | `cast call $JR "wrapper()(address)" --rpc-url $RPC` | el [Wrapper de la red](../contracts/JuryRandomness.md#ajustes), o `JURY_VRF_WRAPPER` |
| Sorteos de jurados: confirmaciones | `cast call $JR "confirmations()(uint16)" --rpc-url $RPC` | el valor configurado para la red, o `JURY_VRF_CONFIRMATIONS` |
| Sorteos de jurados: roles de Engagements | `cast call $AM "hasRole(uint64,address)(bool,uint32)" 23 $ENG --rpc-url $RPC`, y lo mismo con `15` | `true, 0` en los dos |
| Sorteos de jurados: rol de JuryRandomness | `cast call $AM "hasRole(uint64,address)(bool,uint32)" 24 $JR --rpc-url $RPC` | `true, 0` |
| Sorteos de jurados: funciones restringidas | `cast call $AM "getTargetFunctionRole(address,bytes4)(uint64)" <contrato> $(cast sig "<función>") --rpc-url $RPC`, para `$JR` `request(uint256,uint256)`, `$ENG` `assignJury(uint256,uint256)`, `$VM` `freezeJury(uint256,uint256,address[])` y `$VM` `drawJury(uint256,uint256)` | `23`, `24`, `15`, `15` |
| Política de ingresos | `ParamController.getRevenuePolicy(cid)(uint16,uint16)` | `INVESTOR_SHARE_CAP_BPS`, `WORK_SHARE_BPS` (por defecto `5000`, `5000`) |
| Interruptores de pausa | `paused()(bool)` en cohortRegistry, commerceDisputes, investmentCohortManager, housingManager, marketplace, storeCatalog, revenueRouter, treasuryAdapter, workOffers; `pausedUntil()(uint256)` en el guard | `false`; `0` |

La tabla corresponde a una comunidad gobernada por el Timelock. En una administrada por el deployer, estas filas cambian:

| Comprobación | Esperado si la administra el deployer |
| --- | --- |
| Dueños del Safe | `[<deployer>]` |
| El Timelock es ADMIN | `false, 0` |
| El deployer perdió ADMIN | `true, 0` |
| Admin del registro | `true` para el deployer, `false` para el Timelock, `1` |

`verify-community-deployment.ts` se detiene en el primer problema y lo nombra. Comprueba:

- **Registro de despliegue:** cada módulo que lista CommunityRegistry es el del registro de despliegue y tiene código. Si la tesorería es un contrato, el registro de despliegue debe nombrarla como `treasurySafe` junto con su `treasuryGuard`; `ALLOW_MISSING_MODULES` no omite esta comprobación. Una tesorería que es una wallet no se comprueba. Un contrato se rechaza en una comunidad desplegada sin un Safe con guard (flujo anterior), que solo acepta una wallet.
- **Funciones:** cada fila de la matriz de acceso tiene su rol en el AccessManager, ningún contrato del registro de despliegue está cerrado y solo `ADMIN_ROLE` administra cada rol.
- **Roles:** cada módulo tiene sus roles sin demora, incluidos el de acuñación (`11`) y el rol `15` de Engagements. Nadie más tiene los roles 15, 23 y 24. Si el RPC no entrega el historial de roles, VERIFY lo advierte y revisa solo las cuentas conocidas. Lo mismo vale para el punto siguiente.
- **Otras wallets con poder:** nadie más tiene `ADMIN_ROLE`, ni el rol de administrador, proponente o cancelador del Timelock. El mensaje nombra la wallet y el comando que revoca el rol. VERIFY falla en una comunidad en modo gobernanza y solo advierte en una administrada.
- **Timelock:** el Governor tiene sus tres roles. El deployer tiene solo `DEFAULT_ADMIN_ROLE` en una comunidad administrada, y ninguno en una en modo gobernanza.
- **Cableado:** la comunidad del RequestHub, inversores, la llamada con la que la tesorería cobra las ventas, ofertas de trabajo, sorteos de jurados (proveedor, Wrapper y confirmaciones), los árbitros que definas, los code hashes del guard y del helper, y el verificador del curso de miembro.

El traspaso (paso 3.3 o `handoff-community-governance.ts`) comprueba los mismos puntos antes de su primera transacción y no empieza si otra wallet tiene uno de esos poderes. El asistente de despliegue y la página "Mover a gobernanza" del Manager también los comprueban. Si el nodo de la red no responde, lo dicen y piden intentarlo de nuevo; nunca siguen con algo que no pudieron leer.

Los dos traspasos necesitan el historial completo de roles otorgados, porque una wallet que no aparezca en él podría conservar su poder sin que nadie lo vea:

- **Manager y asistente de despliegue:** si el nodo limita el rango de una consulta, leen el historial por partes desde el bloque en que se creó el AccessManager, y muestran el progreso y los minutos que faltan. Con 500 bloques por consulta, una comunidad de una semana tarda unos 7 minutos. Si la lectura va a tardar más de 10 minutos, la pantalla lo avisa al empezar: para este paso conviene usar un RPC que entregue un rango mayor. Si la lectura se detiene, volver a intentarlo sin recargar la página sigue desde donde quedó. El traspaso se detiene si falta alguna parte. La verificación posterior, y la de una comunidad administrada, muestran en cambio una advertencia. Un nodo que limita el rango también debe conservar el estado antiguo, para encontrar ese bloque; el asistente no lo necesita para una comunidad que acaba de desplegar. Todo nodo debe tener también el recibo de la transacción que creó el AccessManager, que prueba que el historial empieza ahí. Si no, hay que usar otro RPC. El asistente y la página vuelven a leer los permisos nuevos justo antes de cada paso que no se puede deshacer, y se detienen si otra wallet recibió uno de esos poderes. Revóquelo y reanude el traspaso.
- **`handoff-community-governance.ts` y VERIFY:** leen el historial de la misma forma, desde el bloque del registro de despliegue, e imprimen el progreso. El traspaso se detiene si falta alguna parte, y VERIFY muestra una advertencia. El traspaso también vuelve a leer los permisos nuevos justo antes de cada paso que no se puede deshacer. Para traspasar sin él, primero hay que revisar a mano cada evento `RoleGranted` del AccessManager y del Timelock, y luego definir `ALLOW_UNREAD_ROLE_HISTORY=true`. `ALLOW_MISSING_MODULES` no lo acepta.

No comprueba estos puntos, así que ejecuta tú sus comandos `cast`:

- Los interruptores de pausa y la tesorería de `HousingManager`.
- Si una dirección fuera de los guardianes esperados tiene el rol de guardián. Esto incluye la fila del deployer cuando espera `false`.
- Otras cuentas que tengan los roles restantes, y funciones fuera de la matriz que hayan recibido un rol.

El resto de los comandos son una lectura independiente de la cadena para el registro de la ejecución. En una comunidad en modo gobernanza, este también lee la matriz sin usar los scripts (se espera `"ok": true`):

```bash
pnpm --filter @shift/web verify:access-wiring --rpcUrl $RPC --chain base_sepolia $(jq -r '.addresses | to_entries[] | "--\(.key) \(.value)"' $D)
```

Después ejecuta la validación de administración en Base Sepolia de [BaseSepolia-Admin-Validation-Runbook.md](BaseSepolia-Admin-Validation-Runbook.md).

## 6b. Prueba de humo de la tienda (después de VERIFY)

El paso de cableado abre la tienda (`StoreCatalog.setCommunityActive(true)`). Esta prueba recorre de punta a punta la compra, la entrega y los reclamos con una oferta de prueba pequeña. Se hace desde el Manager; cada escritura se simula primero y avisa si la wallet puede hacerla directamente o necesita una propuesta.

En una comunidad en **modo gobernanza** ninguna wallet es "el admin": los pasos que dicen "como admin" pasan por una propuesta, o por el titular de una posición que la gobernanza haya autorizado. El Manager todavía no permite proponer `createOffer`, así que esta prueba es más simple en una comunidad en modo admin.

1. **Oferta.** Abrir `/communities/<id>/commerce/marketplace/admin` como admin y crear una oferta: tipo de stock `0` (contado), precio base `1000000` (1 USDC, 6 decimales), stock `3`, rol cero como rol de entrega y id de token de posición `0` (actuando como autoridad). La oferta aparece en `/communities/<id>/commerce/marketplace` cuando el indexer se pone al día.
2. **Compra.** Desde una segunda wallet con USDC de Base Sepolia, presionar Aprobar USDC y luego Comprar. El pedido queda En custodia y el stock de la oferta baja a `2`.
3. **Entrega.** En la página de administración, marcar el pedido como entregado (id de token de posición `0`). El pedido pasa a Entregado y empieza la ventana de reclamo (3 días por defecto).
4. **Cancelar sin entrega.** Comprar una vez más y no entregar; pasado el plazo de entrega (14 días por defecto, `STORE_DELIVERY_PERIOD` en ParamController) aparece el botón Cancelar del comprador en Mis pedidos, y el botón Reembolsar al comprador en la gestión de la tienda. El segundo se prueba desde una wallet del admin: el pago completo vuelve al comprador.
5. **Liquidación.** Cuando termina la ventana de reclamo, liquidar el pedido desde cualquier wallet; el USDC llega al RevenueRouter. Para probar más rápido, la gobernanza puede fijar `STORE_CLAIM_WINDOW` en un mínimo de 1 día.
6. **Reclamos (solo con árbitro).** Sin `CommerceDisputes.setArbitrator` el comprador no puede reclamar y la oferta lo avisa antes de comprar. Si hay un árbitro configurado, reclamar desde la wallet compradora, responder desde la del admin (aceptar, contraoferta o enviar al jurado) y revisar el estado final del pedido.
7. **Sanciones.** En `/communities/<id>/commerce/sanctions`, sancionar un token de posición de prueba y levantar la sanción. Mientras está suspendida, su parte de ingresos va a la tesorería.

Esperado: cada paso muestra su estado en la lista de transacciones y ninguno toca fondos que no sean los del pedido de prueba.

Para probar el sorteo de un jurado, seguir la [sección 2.7 del runbook de validación de administración](BaseSepolia-Admin-Validation-Runbook.md#27-probar-el-sorteo-de-un-jurado). Quien envía trabajo o una apelación paga el sorteo en la moneda nativa de la red, así que esas wallets también necesitan fondos.

Para probar las ofertas de trabajo, seguir la sección 2.6 del [runbook de validación de administración](BaseSepolia-Admin-Validation-Runbook.md). Antes de reemplazar el contrato Engagements de una comunidad, leer las notas de operación de [WorkOffers](../contracts/WorkOffers.md): el anterior debe conservar sus roles hasta que se decida el trabajo ya tomado.

## 7. Gas y costo esperados

Unidades de gas del ensayo local (gas de ejecución; los contratos de Safe son canónicos y no se redespliegan). Medidas el 2026-12-20 con los contratos finales:

| Fase | Script | Transacciones | Gas |
| --- | --- | ---: | ---: |
| Infra compartida | `deploy-shared-infra.ts` | 9 | 13.618.241 |
| Stack de la comunidad, Safe, guard, helper | `deploy-community-stack.ts` | 66 | 73.389.895 |
| Cableado de roles y traspaso a gobernanza | `post-deploy-role-wiring.ts` | 111 | 8.406.391 |
| VERIFY | `verify-community-deployment.ts` | 0 | 0 |
| **Total** | | **186** | **95.414.527** |

Una segunda comunidad sobre la misma infra compartida cuesta solo los pasos 3.2 y 3.3: unos 81,8 M de gas (unos 81,4 M si se reutiliza el helper).

Despliegues más grandes: CommunityRegistry 5,79 M, ShiftGovernor 4,82 M, Engagements 4,20 M, InvestmentCohortManager 3,95 M, DraftsManager 3,56 M, ValuableActionRegistry 3,52 M, VerifierElection 3,47 M, TreasuryPolicyGuard 3,31 M, HousingManager 3,21 M, WorkOffers 3,17 M. El aprovisionamiento del Safe es barato: creación del proxy 0,25 M, instalación del guard 0,18 M, traspaso 0,27 M.

El costo es un **supuesto**, no una medición: el gas de ejecución en Base Sepolia ha costado recientemente mucho menos de 0,1 gwei, que además es el máximo que aceptan los scripts. En ese tope, 95,4 M de gas son unos 0,0095 ETH; a 0,01 gwei, unos 0,001 ETH. La tarifa de datos de L1 por el bytecode de creación no está incluida y es la mayor incógnita. Fondea el deployer con al menos **0,05 ETH** (de 5 a 50 veces la estimación de ejecución) y mide el consumo real en la primera ejecución.

Estos límites se aplican a los scripts. En el asistente de despliegue y en la página "Mover a gobernanza" la billetera elige las comisiones: antes de confirmar, comprueba que la comisión de prioridad no esté muy por encima de 0,02 gwei y, si lo está, bájala en la billetera.

## 8. Si un paso falla

Los cuatro scripts pueden detenerse tras cualquier transacción; ninguno revierte lo hecho. Decide según dónde se detuvo:

| Se detuvo en | Estado | Qué hacer |
| --- | --- | --- |
| 3.1 infra compartida | Algunos contratos compartidos desplegados, registro incompleto | Repite 3.1 con `SHIFT_FORCE_REDEPLOY_SHARED_INFRA=1`. Los contratos huérfanos son inofensivos. |
| 3.2 antes de registrar la comunidad | Contratos nuevos sin comunidad registrada | Repite 3.2 con el mismo entorno. Despliega un stack nuevo para el mismo id de comunidad. Un Safe sin guard se vuelve a usar. Un Safe con guard no se toca, y el stack nuevo recibe otro Safe. |
| 3.2 después de registrar la comunidad | Una comunidad incompleta en el registro, que el indexador y el Manager también muestran, y sin archivo de despliegue | Repite 3.2 con el mismo entorno. Despliega una comunidad completa con el id siguiente. Usa el `communityId` del archivo nuevo y deja la incompleta sin uso. |
| 3.3 antes de revocar el ADMIN del deployer | Comunidad registrada, faltan roles o pasos del traspaso | Repite 3.3 con el mismo entorno. Las asignaciones de rol omiten los roles ya otorgados y cada paso del traspaso (Safe, verificador del curso de miembro, admin del registro, ADMIN) comprueba su propio estado primero. |
| 3.3 después de que el timelock recibió el ADMIN | VERIFY informa un estado de autoridad ambiguo, que el deployer tiene un rol en el timelock o que sigue siendo dueño del Safe de la tesorería | Repite 3.3 con el mismo entorno, o ejecuta `handoff-community-governance.ts`. Cualquiera de los dos termina lo que falta, también cuando el deployer ya entregó su ADMIN. Si el Safe quedó atrás porque el registro de despliegue no lo nombraba, agrega antes `treasurySafe` y `treasuryGuard` al registro. Si un paso que falta solo lo puede hacer la gobernanza, el mensaje nombra el contrato y la llamada para la propuesta. Después vuelve a ejecutar VERIFY. |
| 3.4 VERIFY falla | El mensaje nombra el invariante | Corrige la brecha indicada y vuelve a ejecutar VERIFY. `handoff-community-governance.ts` termina el traspaso de una comunidad administrada que debe pasar a gobernanza; `fix-admin-handoff.ts` solo mueve el ADMIN del AccessManager (no mueve el Safe ni el admin del registro), así que conviene repetir 3.3. Nunca edites a mano el registro de despliegue para que VERIFY pase. |
| Transacción sin minar | El script nombra la transacción cada minuto, con lo máximo que paga y la tarifa base. Las siguientes quedan en cola | Lo normal es esperar: se mina cuando baja la tarifa base. Para reemplazarla, detén el script, ejecuta `npx hardhat run scripts/hardhat/bump-nonce.ts --network base_sepolia`, que envía una autotransferencia de valor cero con el mismo nonce, y repite el mismo paso. Ofrece los límites de la red (0,1 / 0,02 gwei), o menos con `MAX_FEE_PER_GAS_GWEI` y `MAX_PRIORITY_FEE_PER_GAS_GWEI`. El nodo solo la acepta si ambas tarifas superan al menos en un 10 % las de la transacción atascada; si la rechaza, solo queda esperar. |
| Tarifa base por encima del límite | Antes de la primera transacción, el script se detiene y no envía nada. Después, espera hasta 15 minutos y luego se detiene y dice cuántas transacciones envió | Repite el mismo paso cuando la tarifa base sea menor. |

Para abandonar todo el intento: deja sin uso los contratos nuevos, restaura el registro anterior con `git checkout deployments` y vuelve a apuntar el indexador y el Manager al registro viejo. Los contratos desplegados no se pueden borrar y el Safe no se puede mover a otro guard sin el flujo administrativo anunciado del propio guard, de modo que un intento fallido cuesta gas, no fondos: el Safe de tesorería no guarda nada hasta que una comunidad lo usa.

## 9. Límites conocidos de esta lista

- El ensayo corre en una red en proceso con Safe v1.5.0 desplegado desde artefactos. No ejercita el comportamiento del RPC de Base Sepolia (límites de tasa, huecos de nonce, límites de rango de `eth_getLogs`) ni la comprobación del code hash canónico del Safe; la ejecución real sí.
- `deploy-hardhat-staged.ts` (`pnpm deploy:hardhat`) todavía usa la bandera de tesorería EOA y no prueba el flujo Safe. Usa `pnpm deploy:rehearse` para el flujo Safe.
- La mainnet (8453) la rechaza el flujo Safe hasta completar la auditoría independiente.
