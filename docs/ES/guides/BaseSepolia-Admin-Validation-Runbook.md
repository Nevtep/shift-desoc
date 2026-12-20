# Base Sepolia Admin Tool — Runbook de validación de punta a punta

Propósito: un procedimiento manual de staging que demuestra que una comunidad puede ir del despliegue a la operación gobernada en Base Sepolia, y que ejercita las capacidades descritas en `docs/EN`. Cada paso nombra la superficie, la evidencia on-chain a recolectar y el criterio de aprobación.

Estado de este documento: escrito contra los contratos de `ia/develop` ya integrados (storefront, ingresos e inversores, autoridad y gobernanza, tesorería Safe, cableado del freeze gate). **Este runbook no se ejecutó contra el despliegue final.** Se corre UNA sola vez, después del redeploy final de los contratos, de las actualizaciones del Manager y del indexer, del hook de disputas y de la tesorería Safe. Hasta entonces, cada resultado de abajo es una expectativa, no un registro.

Etiquetas usadas en las tablas de pasos:

| Etiqueta | Significado |
|---|---|
| `[Gov-only]` | Solo es posible en modo gobernada. En un despliegue del wizard el Governor no puede encolar ni ejecutar mientras la comunidad está administrada por admin (los roles del timelock se otorgan recién en la finalización de gobernanza); es por diseño (ciclo de autoridad por etapas). Correr estos pasos después de 2.1.6. |
| `[Planned (SHI-xxx)]` | El comportamiento del contrato ya está integrado, pero la superficie del Manager o del wizard no (o todavía no está verificada). Ejercitar el paso con `cast` contra el contrato desplegado, o registrarlo como no probable desde el Manager. Nunca marcar un paso así como aprobado desde la UI. |

## 0. Precondiciones

El redespliegue en sí (comandos, nombres de variables, gas y reversión) está en [Lista de verificación del redespliegue en Base Sepolia](Base-Sepolia-Redeploy-Checklist.md); ejecútala primero.

| Ítem | Cómo confirmarlo |
|---|---|
| Contratos desplegados una sola vez en Base Sepolia desde el `ia/develop` final | `deployments/base_sepolia.json` lista la infraestructura compartida y las factories; el hash del commit queda en el registro de la corrida |
| Los artefactos del wizard coinciden con los contratos | `pnpm hh:compile && node scripts/copy-web-deploy-artifacts.js` no produjo diferencias en `ia/develop` |
| Las ABIs coinciden | `pnpm forge:build` no produjo diferencias en las carpetas de ABIs de `apps/web` / `apps/indexer` |
| Indexer corriendo contra el nuevo despliegue | `GET /health` está listo y `GET /communities` responde; el bloque inicial es el bloque del redeploy (mantener bajo el uso de RPC) |
| El Manager apunta al indexer | `NEXT_PUBLIC_RPC_BASE_SEPOLIA` y la URL del indexer están definidos en el entorno web |
| Tesorería | La tesorería de la comunidad es un Safe aprovisionado por el wizard (ver [Tesorería con Safe](Safe-Treasury.md)). Una tesorería EOA del deployer se permite solo como opt-in explícito de staging y el registro debe decir entonces "solo staging, no lanzable" |
| Wallets de prueba | A: deployer/admin, B: miembro/comprador/huésped/inversor, C: segundo miembro, D: titular de la posición de entrega, E-G: verificadores. Fondeadas con ETH de Base Sepolia **y USDC** como indica la sección 0.1. Las claves quedan en un almacén local de secretos y nunca se escriben en el registro de la corrida |

### 0.1 Wallets, tokens y faucets

El ETH paga el gas y el sorteo de cada jurado: quien envía trabajo o una apelación paga ese sorteo en la misma transacción (sección 2.7). Los demás pasos que mueven valor necesitan un token. El runbook usa USDC de Base Sepolia (6 decimales, `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, la misma dirección que `supportedTokens` en `deployments/base_sepolia.json` y el registro de cadenas del Manager) como moneda de pago y de inversión.

La tienda no tiene un token propio. Cada oferta tiene una moneda: USDC, u otra que la comunidad aceptó. El comprador aprueba esa moneda al Marketplace y llama a `purchase`. El token de membresía (poder de voto) no es dinero: se acuña en el bootstrap o con el rol de minter.

| Wallet | Rol en la corrida | ETH (gas) | USDC |
|---|---|---|---|
| A | Deployer y admin; proponente y votante; dueña del Safe de staging hasta el traspaso | Más alto: todo el despliegue, el traspaso y las transacciones de admin | Sí: fondea el Safe y las compras de prueba de las ofertas si hace falta |
| B | Primer miembro, votante, trabajador de engagements, comprador, inversor y huésped de housing | Sí | Sí: compra ofertas y housing, invierte en una ronda |
| C | Segundo miembro y votante | Sí | No |
| D | Titular de la posición de entrega (marca las órdenes como entregadas; nunca es beneficiario de pagos) | Sí | No |
| E, F, G | Tres verificadores (2.3.2); E y F también son candidatos de la elección (2.3.8) | Sí (cada voto de jurado y de elección es una transacción) | No |

Saldos iniciales sugeridos (estimaciones, no medidos: ajustar tras la primera corrida y anotar el consumo real en el registro): A 0.05 ETH y 10 USDC; B 0.02 ETH y 25 USDC; C, D, E, F, G 0.01 ETH cada una. Los montos de ofertas, housing e inversión del escenario deben ser pequeños (1 a 5 USDC) para que una sola ronda de fondeo alcance para varias corridas.

Fondos necesarios por paso (todo lo que no figura necesita solo ETH):

| Paso | Quién | Token necesario |
|---|---|---|
| 2.4.2 | B | Moneda de inversión para la inversión (`approve`, luego `invest`); queda en el escrow de la ronda hasta que la ronda cierra |
| 2.4.3, 2.5.2, 2.5.3 | B | La moneda de cada oferta (`approve` al Marketplace, luego `purchase`). Cada orden necesita sus propios fondos; un reembolso devuelve la misma moneda |
| 2.5.4 | B | La moneda de la oferta, para noches por el precio de la oferta: las reservas de housing son órdenes del Marketplace |
| 2.6 | A, B | USDC: A paga cada oferta (1 USDC cada una) y el Safe paga la oferta de la tesorería. ETH para el costo del arbitraje, si el árbitro de prueba lo tiene |

Cómo conseguir los fondos:

1. Pedir ETH y USDC a un faucet de Base Sepolia para una wallet central. El faucet de Coinbase Developer Platform ofrece ETH y USDC en Base Sepolia; el faucet de Circle ofrece USDC (elegir Base Sepolia). Los faucets limitan los reclamos por dirección y por período, por eso es más fácil fondear una wallet central y transferir al resto que reclamar para cada wallet.
2. Transferir ETH y USDC desde la central a A-G con los montos de arriba.
3. Verificar antes de empezar: `cast balance <dirección> --rpc-url $RPC_BASE_SEPOLIA` y `cast call 0x036CbD53842c5426634e7929541eC2318f3dCF7e "balanceOf(address)(uint256)" <dirección> --rpc-url $RPC_BASE_SEPOLIA`. Registrar los saldos antes y después de la corrida; nunca registrar claves.

La automatización del fondeo tiene seguimiento en SHI-278.

Cableado del lado de los contratos que debe cumplirse después del redeploy (confirmar con los chequeos de la sección 1 y con `cast call`):

1. Tienda: `StoreCatalog.communityActive()` es true y `RevenueRouter.supportedTokens(<USDC>)` es true (si no, toda compra revierte con `RoutingUnavailable`). El Marketplace tiene el rol 6 (`RevenueRouter.routeRevenue`) y el rol 19 (`StoreCatalog.takeUnit`, `restoreUnit`). Ninguna wallet tiene esos roles.
2. `CommerceDisputes`: `disputeReceiver()` es el Marketplace, y CommerceDisputes tiene los roles 13 (`Marketplace.holdOrder`) y 20 (`Marketplace.onDisputeResolved`). El árbitro es **opcional**: sin uno (`arbitrator() == address(0)`) no se puede reclamar ninguna orden y `claimOrder` revierte con `NoArbitrator`.
3. `HousingManager`: `communityTreasury()` está definido (la comunidad es dueña de todas las unidades), `StoreCatalog.stockProviders(<HousingManager>)` es true, y el Marketplace tiene el rol 14 (`HousingManager.consume`, `onOrderSettled`).
4. Sorteos de jurados: `Engagements.juryRandomness()` es el JuryRandomness de la comunidad. Engagements tiene los roles 15 (`VerifierManager.freezeJury`, `drawJury`, `reportFraud`) y 23 (`JuryRandomness.request`), y JuryRandomness tiene el rol 24 (`Engagements.assignJury`). `VerifierElection.createElection` tiene el mismo rol que `setVerifierSet`. Los comandos están en la sección 6 de la [lista de verificación del redespliegue](Base-Sepolia-Redeploy-Checklist.md).
5. Tesorería: el guard (`TreasuryPolicyGuard`) está instalado en el Safe, `TreasuryAdapter.guard()` está definido y USDC es un token permitido. El despliegue registra `RevenueRouter.withdrawTreasury` como llamada permitida, y el router no es un destino permitido.
6. `WorkOffers`: está registrado como módulo de extensión `workOffers` del CommunityRegistry, y `TreasuryAdapter.callAllowed` es true para su `publish`. El árbitro es opcional: sin uno, `publish` revierte con `NoArbitrator`.
7. El rol 16 (`CREDENTIAL_MANAGER_APPROVER_ROLE`) lo tiene la wallet A antes del paso 2.3.9 (ver 2.1.5b).

### 0.2 Comprobar y completar el cableado de la tienda

El wizard y los scripts envían y verifican los puntos 1 y 2 de arriba. Si una compra revierte con `RoutingUnavailable`, o cerrar un reclamo revierte con `NoReceiver`, leer primero estos valores y enviar solo lo que falte.

```bash
D=deployments/base_sepolia.json
RPC=$RPC_BASE_SEPOLIA
AM=$(jq -r .addresses.accessManager $D);      ROUTER=$(jq -r .addresses.revenueRouter $D)
CATALOG=$(jq -r .addresses.storeCatalog $D);  MARKETPLACE=$(jq -r .addresses.marketplace $D)
DISPUTES=$(jq -r .addresses.commerceDisputes $D)
USDC=$(cast call $MARKETPLACE "usdc()(address)" --rpc-url $RPC)
cast call $ROUTER "supportedTokens(address)(bool)" $USDC --rpc-url $RPC      # debe ser true
cast call $CATALOG "communityActive()(bool)" --rpc-url $RPC                  # debe ser true
cast call $DISPUTES "disputeReceiver()(address)" --rpc-url $RPC              # debe ser el Marketplace
cast call $DISPUTES "arbitrator()(address)" --rpc-url $RPC                   # cero = sin árbitro (válido)
cast call $AM "hasRole(uint64,address)(bool,uint32)" 6 $MARKETPLACE --rpc-url $RPC    # true 0; repetir con 14, 19
cast call $AM "hasRole(uint64,address)(bool,uint32)" 13 $DISPUTES --rpc-url $RPC      # true 0; repetir con 20
cast call $AM "hasRole(uint64,address)(bool,uint32)" 16 <wallet admin> --rpc-url $RPC   # administrada por admin: true 0
```

Comunidad administrada por admin: firmar con la wallet admin (`--account <nombre del keystore>`, `--ledger` o `--interactive`; nunca se escribe una clave privada en la línea de comandos).

| Falta | Pantalla del Manager | `cast` |
|---|---|---|
| Moneda no soportada | `/communities/<id>/economy/revenue`, formulario `setSupportedToken` | `cast send $ROUTER "setSupportedToken(address,bool)" $USDC true --rpc-url $RPC --account <nombre>` |
| Tienda cerrada | `/communities/<id>/commerce/marketplace/admin`, el formulario que abre la tienda | `cast send $CATALOG "setCommunityActive(bool)" true --rpc-url $RPC --account <nombre>` |
| Receptor de disputas | no hay | `cast send $DISPUTES "setDisputeReceiver(address)" $MARKETPLACE --rpc-url $RPC --account <nombre>` |
| Un rol de un módulo, o el rol 16 de la wallet admin (solo administrada por admin) | `/communities/<id>/governance/roles` | `cast send $AM "grantRole(uint64,address,uint32)" <rol> <dirección> 0 --rpc-url $RPC --account <nombre>` |
| Árbitro (opcional) | no hay | `cast send $DISPUTES "setArbitrator(address,bytes)" <árbitro> 0x --rpc-url $RPC --account <nombre>` |

Comunidad gobernada: ninguna wallet puede enviar esto; las mismas llamadas (destinos y calldata con `cast calldata`) van en una propuesta de gobernanza.

Esta sección se hace antes de cualquier traspaso a gobernanza: `handoff-community-governance.ts` se detiene antes de su primera transacción si falta algo que VERIFY exige. Después del traspaso, corregir un faltante requiere una propuesta de gobernanza.

## 1. Chequeos por script (correr primero, todos deben pasar)

```bash
forge test
pnpm --filter @shift/web test:unit
pnpm --filter @shift/indexer run test:unit
pnpm --filter @shift/indexer run check:events
pnpm --filter @shift/indexer run check:compat
pnpm deploy:verify-community        # scripts/hardhat/verify-community-deployment.ts
npx tsx scripts/verify-handoff-admin-role.ts   # después del paso de traspaso a gobernanza
node apps/web/scripts/verify-access-wiring.mjs
```

Aprobado: todos los comandos terminan con código 0. Registrar los códigos de salida y el hash del commit.

## 2. Escenario

Cada fila: superficie (ruta del Manager) | acción | evidencia | criterio de aprobación. Las rutas están bajo `/communities/[communityId]/...`.

### 2.0 Despliegue con los scripts (administrada por admin vs gobernada)

Todos los scripts de despliegue (`deploy-community-stack.ts`, `post-deploy-role-wiring.ts`, `factory-deploy.ts`, `deploy-hardhat-staged.ts`, `benchmark-community-gas.ts`) comparten una regla, determinada por `INITIAL_MEMBERSHIP_TOKENS` (monto en wei) y el opcional `HANDOFF_TO_GOVERNANCE`:

| `INITIAL_MEMBERSHIP_TOKENS` | Resultado tras `post-deploy-role-wiring.ts` |
|---|---|
| sin definir o `0` | **Administrada por admin**: el deployer conserva `ADMIN_ROLE` del AccessManager y `DEFAULT_ADMIN_ROLE` del timelock; sin traspaso; el script imprime cómo traspasar después |
| `> 0` | Primero se acuña al fundador (`FOUNDER_ADDRESS`, por defecto el deployer) y luego la comunidad pasa a **gobernada** |
| `0` + `HANDOFF_TO_GOVERNANCE=true` | Falla temprano con un error claro (un traspaso con poder de voto cero dejaría a nadie capaz de gobernar) |

Desplegar en modo administrada por admin (el deployer conserva el admin; recomendado para validar antes de traspasar):

```bash
npx hardhat run scripts/hardhat/deploy-community-stack.ts --network base_sepolia
npx hardhat run scripts/hardhat/post-deploy-role-wiring.ts --network base_sepolia
npx hardhat run scripts/hardhat/verify-community-deployment.ts --network base_sepolia   # informa "admin-managed"
```

Desplegar directamente en modo gobernada (fundador acuñado antes del traspaso):

```bash
INITIAL_MEMBERSHIP_TOKENS=1000000000000000000000 npx hardhat run scripts/hardhat/deploy-community-stack.ts --network base_sepolia
INITIAL_MEMBERSHIP_TOKENS=1000000000000000000000 npx hardhat run scripts/hardhat/post-deploy-role-wiring.ts --network base_sepolia
npx hardhat run scripts/hardhat/verify-community-deployment.ts --network base_sepolia   # informa "governance-managed"
```

Traspasar más tarde una comunidad administrada por admin (acuña primero el poder del fundador; se niega mientras `totalSupply` sea 0). Este script es la transición admin → gobernanza; el Manager tiene la misma transición en `/communities/<id>/governance/handoff` ("Mover a gobernanza": precondiciones, confirmación escrita `MOVE TO GOVERNANCE`, una transacción de wallet por paso y verificación final en modo gobernada). Las operaciones demoradas del AccessManager (programar, ejecutar, cancelar) están en `/communities/<id>/governance/delayed-operations`:

```bash
INITIAL_MEMBERSHIP_TOKENS=1000000000000000000000 npx hardhat run scripts/hardhat/handoff-community-governance.ts --network base_sepolia
```

Para una comunidad desplegada antes de que existieran MembershipInvites, WorkOffers o JuryRandomness, o antes de que su RequestHub tuviera `communityId()`, se agrega `ALLOW_MISSING_MODULES=true`. VERIFY los informa entonces como advertencias, y cada VERIFY posterior de esa comunidad necesita la misma variable.

El traspaso se detiene si el RPC no entrega el historial de roles otorgados. Hay que usar otro RPC. `ALLOW_UNREAD_ROLE_HISTORY=true` lo acepta, solo después de comprobar a mano que ninguna otra wallet recibió `ADMIN_ROLE` ni un rol del Timelock.

`verify-community-deployment.ts` acepta ambas fases y rechaza estados ambiguos (que el deployer y el timelock tengan admin a la vez o ninguno, o una comunidad gobernada con supply cero).

Una comunidad administrada por admin sin tokens de membresía iniciales tiene **poder de voto cero** y nunca podrá pasar a gobernanza hasta que un fundador reciba tokens. El wizard advierte ese caso en los pasos de fundadores y de revisión, y mantiene "Crear comunidad" deshabilitado hasta que se reconoce la advertencia. Los scripts solo imprimen las instrucciones de traspaso, así que verificar a mano después de un despliegue por script (2.2.2).

### 2.1 Despliegue y traspaso (administrada por admin → gobernada)

| Paso | Superficie | Acción | Evidencia | Aprobado |
|---|---|---|---|---|
| 2.1.1 | wizard de despliegue en `/` | Crear una comunidad con autoridad administrada por admin y tesorería Safe; completar todas las transacciones planificadas (incluida `PROVISION_TREASURY_SAFE`) | hashes de tx, `CommunityRegistered` | el wizard llega a listo; `verify-community-deployment` pasa; la dirección de tesorería en el registro es el Safe |
| 2.1.2 | `/communities/[communityId]` resumen | Leer el panel de preparación de autoridad | captura | todos los chequeos en verde, ninguno `unknown` |
| 2.1.3 | `/communities/[communityId]/settings` | Editar el metadata URI | `CommunityMetadataURIUpdated` | On-chain, `CommunityRegistry.updateCommunityMetadataURI` solo acepta al timelock de la comunidad cuando hay un timelock registrado, así que una escritura de la wallet admin revierte con `NotAuthorized`. Aprobado: el cambio solo se aplica mediante una propuesta (ejecución `[Gov-only]`, paso 2.2.4). Que el Manager reetiquete la acción a la vía de propuesta, o la deshabilite con un motivo, es `[Planned]` ([SHI-301](https://linear.app/phantom-cortex/issue/SHI-301)): hasta entonces se registra lo que hace la pantalla y se confía en la cadena |
| 2.1.3b | `/communities/[communityId]/settings`, "Add-ons" | Desplegar `RecordingAddon` y `RevertingAddon` de `test/SBTAddons.t.sol` con `forge create` y agregar los dos. Aprobar un engagement, y después emitir y revocar una credencial. Quitar los dos add-ons | `AddonAdded`, `TokenIssued`, `AddonCallFailed`, `AddonRemoved` | los dos add-ons figuran en la lista; los SBT se emiten y la credencial se revoca; `issued()` de `RecordingAddon` sube con cada SBT y `ended()` con la revocación; el panel lista los avisos fallidos de `RevertingAddon`, de emisión y de fin, con su SBT |
| 2.1.3c | `/communities/[communityId]/settings`, "Token de la comunidad" | Crear el token con un nombre y un símbolo, comprobar que el panel diga que es el token original de la comunidad, agregarlo como add-on y definir una cantidad para una acción. Aprobar un engagement de esa acción | `AddonAdded`, `AmountSet`, `TokenIssued`, `WorkPaid` | el miembro recibe el SBT y los tokens en una sola transacción; el panel muestra los tokens emitidos y el saldo del miembro; un engagement de una acción sin cantidad no da tokens |
| 2.1.4 | `/communities/[communityId]/governance/roles` | Otorgar moderador a la wallet B y luego revocarlo | eventos de rol | B puede moderar y luego no |
| 2.1.5 | `/communities/[communityId]/parameters` | Intentar cambiar un parámetro directamente | reversión o estado deshabilitado | Las escrituras de `ParamController` también son exclusivas del timelock cuando hay uno registrado: la escritura directa revierte y el valor no cambia (`cast call`). El Manager debe mostrar la vía de propuesta o un estado deshabilitado con motivo `[Planned]` ([SHI-301](https://linear.app/phantom-cortex/issue/SHI-301)); el cambio real se hace en 2.2.3-2.2.4 |
| 2.1.6 | script de traspaso (sección 2.0) | Correr la transición admin → gobernanza (`handoff-community-governance.ts`) | permisos del timelock, `renounceRole` del deployer, admin del registro traspasado al timelock | `verify-community-deployment` informa "governance-managed"; chequeo del ex admin en verde. La vía de finalización del wizard para despliegues gobernados produce el mismo estado |
| 2.1.7 | `/communities/[communityId]/parameters` | Después del traspaso, intentar una escritura directa | vía de propuesta | La escritura ya no está disponible como transacción directa: el Manager muestra la vía de propuesta (o un estado deshabilitado con el motivo "gobernada por votos"). Nunca envía una transacción directa que revierta. Contrastar la pantalla observada con `[Planned]` ([SHI-301](https://linear.app/phantom-cortex/issue/SHI-301)) si todavía reetiqueta y guarda un borrador |

#### Variante administrada por admin (pasos 2.1.5a-2.1.5c)

Correr estos pasos después de 2.1.5 y antes de 2.1.6, con la comunidad todavía administrada por admin. Cubren lo que una wallet admin puede hacer directamente. Todo lo que necesite al Governor o al timelock es `[Gov-only]` y espera a 2.1.6.

| Paso | Superficie | Acción | Evidencia | Aprobado |
|---|---|---|---|---|
| 2.1.5a | salida del script | Correr `verify-community-deployment.ts` | salida de consola | informa "admin-managed"; A tiene `ADMIN_ROLE`; A también tiene `DEFAULT_ADMIN_ROLE` del timelock |
| 2.1.5b | `cast` (AccessManager) | Verificar que A tiene el rol 16: `cast call <accessManager> "hasRole(uint64,address)(bool,uint32)" 16 <A>` | solo lectura | devuelve `true 0`. La finalización del wizard y los scripts dejan el rol 16 en la wallet admin en modo administrada por admin, y `verify-community-deployment` falla con el comando `grantRole` exacto si falta. El traspaso a gobernanza por script lo revoca. La aprobación de posiciones necesita `ADMIN`, no el rol 16 |
| 2.1.5c | llamadas de módulo solo admin | Confirmar que las funciones invocables por admin funcionan directamente: por ejemplo `StoreCatalog.createOffer` (2.5.1) y `HousingManager.createUnit` (2.5.4) | hashes de tx | las llamadas tienen éxito desde A, que tiene `ADMIN` |

### 2.2 Membresía y gobernanza

| Paso | Superficie | Acción | Aprobado |
|---|---|---|---|
| 2.2.1 | `/communities/[communityId]/members/invitations`, `/communities/[communityId]/join` | Invitar a la wallet B; B acepta | B figura como miembro, credencial de miembro de la comunidad vigente |
| 2.2.2 | `/communities/[communityId]/governance/voting-power` | Confirmar que al fundador (A) se le acuñaron tokens de membresía iniciales y luego B se autodelega | el `totalSupply` del token de membresía es mayor que 0 y el poder de voto iguala el balance. Una comunidad desplegada administrada por admin sin fundadores ni monto falla aquí (el wizard lo advirtió y el admin lo reconoció): redesplegar o acuñar a un fundador antes de seguir |
| 2.2.3 | `/communities/[communityId]/governance/proposals/new` | Crear una propuesta de cambio de parámetro desde la superficie Parámetros | el calldata se decodifica en el detalle |
| 2.2.4 `[Gov-only]` | detalle de la propuesta | Votar (A, B), encolar, ejecutar | la propuesta llega a Executed; el valor del parámetro cambió on-chain. El quórum es 51% del supply total de voto, contado por participación (A favor más Abstención), y A favor debe superar a En contra |
| 2.2.5 `[Gov-only]` | proposals/new | Crear una propuesta de opción múltiple | sobre `proposeMultiChoice` guardado; votar con `castVoteMultiChoice` |
| 2.2.6 | solicitudes y borradores de coordinación | Crear una solicitud con un comentario; crear un borrador, revisarlo, escalarlo | eventos visibles; la escalada produce un borrador de propuesta |

### 2.3 Verificación y reputación

| Paso | Superficie | Acción | Aprobado |
|---|---|---|---|
| 2.3.1 | `/community/[id]/valuable-actions` | Crear una acción valiosa y luego **activarla**: una acción creada por un miembro queda pendiente hasta que `activateFromGovernance` (admin o gobernanza con la referencia de propuesta) la activa, y una acción pendiente vencida no puede activarse | entrada de `ValuableActionRegistry` legible; `isActive(id)` es true después de la activación |
| 2.3.2 | `/communities/[communityId]/verifiers` | Agregar tres verificadores con poder 100 (diff mostrado antes de firmar) | el roster iguala `balanceOf` en el VPT |
| 2.3.3 | `/engagements` | B envía un engagement. La página muestra el precio del sorteo; B lo paga en esa misma transacción. El jurado se asigna cuando llega el número aleatorio, sin otra acción | B recupera lo que pagó por encima del precio; `JuryRequested` y después `JurorsAssigned`; el panel coincide con `getEngagementJurors(engagementId)`; B no está en él; se muestran el panel del jurado y la sección de fraude. Para seguir el sorteo paso a paso, ver [2.7](#27-probar-el-sorteo-de-un-jurado) |
| 2.3.4 | detalle del engagement | Los jurados votan; el engagement se resuelve; B recibe la recompensa de membresía y el SBT WORK | `/profile` y la ruta de SBT del miembro listan el token. Con una recompensa de 10, `/communities/[communityId]/governance/voting-power` le muestra a B 10 tokens más y 10 votos más |
| 2.3.4b | detalle del engagement | Con una acción de verificación definida (`Engagements.setVerificationAction`), un jurado que votó igual que el resultado final toca "Reclamar crédito", y cualquier wallet toca "Cerrar verificación". Abrirlo también con un jurado que votó en contra | `VerificationCreditClaimed` y un SBT WORK para el jurado; no se ofrece un segundo reclamo; `VerificationFinalized`; el jurado que votó en contra no puede reclamar y la página dice por qué |
| 2.3.5 | detalle del engagement | Rechazar un engagement. B apela con un motivo y paga otro sorteo; el jurado de la apelación se asigna cuando llega su número, y vota con `voteAppeal` | `AppealSubmitted`, `AppealJurorsAssigned`, `AppealResolved`; ningún jurado original está en el de la apelación; el resultado sigue al voto. Usar `cast` para cualquier llamada que el panel de apelación no muestre |
| 2.3.6 | detalle del engagement | Dejar vencer una ventana con votos parciales | los que no votaron quedan registrados (`JurorsNonParticipation`) |
| 2.3.8 | `/communities/[communityId]/verification/elections` | Abrir una elección, dos candidatos se postulan, los miembros votan, finalizar | los ganadores pasan a ser el roster (ciclo SHI-225) |
| 2.3.9 | `/communities/[communityId]/credentials`, `/communities/[communityId]/positions` | Credenciales: definir un curso cuyo verificador es la wallet E, B aplica, E aprueba su propio curso (`approveApplication`); una wallet que no es el verificador del curso ni tiene el rol 16 no puede aprobar; rechazar con un motivo y volver a aplicar. Posiciones: B aplica, A aprueba (requiere `ADMIN`, no el rol 16), cerrar la posición como SUCCESS | registros SBT de CREDENTIAL, POSITION y ROLE visibles. El aprobador general (rol 16, que tiene A, ver 2.1.5b) es el respaldo para cualquier curso |

### 2.4 Economía

| Paso | Superficie | Acción | Aprobado |
|---|---|---|---|
| 2.4.2 | `/communities/[communityId]/economy/cohorts`, `/communities/[communityId]/economy/investments` | Abrir una ronda con `createRound` (participación, meta de retorno, monto objetivo, mínimo, plazo, hash de términos con la declaración de riesgo en lenguaje claro; un solo tramo no necesita árbitro, los hitos necesitan `INVESTMENT_ARBITRATOR`); B aprueba la moneda de inversión y llama a `InvestmentCohortManager.invest(cohortId, amount, termsHash, metadata)`; cualquiera llama a `closeRound` una vez alcanzado el monto objetivo o vencido el plazo | `Invested`: el dinero queda en el escrow del manager (`escrowOf`) y el SBT de INVERSIÓN registra un peso igual al monto. Al cierre, `RoundClosed` y `TrancheReleased`: el tramo 0 llega al Safe de la comunidad (el `treasuryVault` del registro) y la cohorte queda `COLLECTING`. Por debajo del mínimo, `RoundFailed` y B retira todo con `withdraw` (el SBT queda marcado como terminado). Variante con hitos: `submitMilestone`, y luego o bien no hay objeción mayoritaria (`finalizeMilestone` al terminar la ventana libera el siguiente tramo) o bien una mayoría llama a `objectMilestone` y `requestArbitration` ante el árbitro configurado (el fallo 2 abre los reembolsos). La página de la ronda en el Manager tiene estas acciones |
| 2.4.3 | `/communities/[communityId]/commerce/marketplace`, luego `/communities/[communityId]/economy/revenue` | Comprar una oferta en la moneda de inversión y otra en una segunda moneda aceptada (2.5.2) y liquidar ambas; luego una wallet con derecho reclama con `claimPosition` o `claimInvestment` | la venta en la moneda de inversión pagó primero a la cohorte que cobra (`CohortsAllocated`) y repartió el resto según `WORK_SHARE_BPS` entre posiciones y tesorería; la venta en la otra moneda no pagó a ninguna cohorte; el monto reclamable queda en cero tras el reclamo; basado en pull, sin distribución push. Los ingresos nunca se enrutan a mano: la función de enrutamiento del router está restringida al rol del Marketplace y ninguna wallet puede llamarla |
| 2.4.4 | `/communities/[communityId]/economy/treasury` | Previsualizar un payload listo para Safe para un destino permitido y uno no permitido | el permitido muestra el payload (`buildERC20TransferTx`); el no permitido muestra el error de validación de `validateSpend`; no se ejecuta nada |
| 2.4.5 | `/communities/[communityId]/economy/treasury` y el Safe | El Safe cobra su parte de las ventas con `RevenueRouter.withdrawTreasury(token, amount, safe)` (payload de `buildRouterTreasuryWithdrawTx`); el despliegue ya permite la llamada, y el comando que está debajo de esta tabla muestra el monto. Por último, un gasto de USDC a un destino permitido | `TreasuryWithdrawn`, y el saldo del Safe sube por ese monto; un receptor que no es el Safe se rechaza. En el estado de staging administrado por admin firma la transacción del Safe el único dueño (A) (`buildSafeExecTxFor`); en modo gobernada es una propuesta de gasto de gobernanza ejecutada por el Timelock y el Safe (`buildSafeExecTx`). El constructor de gasto del Manager crea la propuesta de gasto; usar `cast` y los constructores de payload para los pasos del lado del Safe. Los límites de gasto son opcionales y vienen **APAGADOS**; las listas permitidas (tokens, destinos, llamadas registradas) siempre aplican. Si la tesorería es una EOA del deployer, registrar "solo staging, no lanzable" |
| 2.4.6 | `/communities/[communityId]/projects` | Crear un shell de proyecto | `ProjectCreated` listado |

Comando del paso 2.4.5. Solo lee:

```bash
ROUTER=$(jq -r .addresses.revenueRouter deployments/base_sepolia.json)
cast call $ROUTER "treasuryAccrual(address)(uint256)" <USDC> --rpc-url $RPC   # lo que el Safe puede retirar
```

### 2.5 Comercio

La tienda es de la comunidad. StoreCatalog guarda las ofertas y su stock; el Marketplace guarda el dinero de cada orden. Las ofertas las crea el admin, un titular de la posición que la gobernanza autorizó, o una propuesta. No hay vendedores de terceros ni comisión de vendedor, y toda venta pasa íntegra por el RevenueRouter. Las ofertas se pagan en una moneda aceptada: la moneda de inversión u otra que la comunidad agregó.

| Paso | Superficie | Acción | Aprobado |
|---|---|---|---|
| 2.5.1 | `/communities/[communityId]/commerce/marketplace/admin` | Abrir la tienda si está cerrada. El admin crea una oferta con `StoreCatalog.createOffer`: tipo de stock, stock, precio, rol de entrega, `projectId` (0 = ninguno) y `currency` (0 = la moneda de inversión). Una segunda moneda se agrega con `Marketplace.proposeCurrency` (se acepta de inmediato mientras no se adeude nada a ninguna cohorte; si no, tras la ventana de objeción de los inversores con `acceptCurrency`) y el RevenueRouter debe admitirla | `OfferCreated`; la oferta coincide con la cadena; un `createOffer` desde una wallet sin la autoridad ni la posición autorizada revierte |
| 2.5.2 | `/communities/[communityId]/commerce/marketplace` | B aprueba la moneda de la oferta al Marketplace y compra con `purchase(offerId, params, maxPrice)`. D, que tiene la posición de entrega, la marca con `markOrderDelivered(orderId, positionTokenId)`. Tras la ventana de reclamo (3 días por defecto) **cualquiera** llama a `settleOrder`. Si nadie entrega dentro del plazo de entrega (14 días por defecto), cualquiera llama a `cancelUndeliveredOrder` y B recupera todo | `OrderCreated`, `OrderFulfilled`, `OrderSettled`; el stock baja en uno; el monto completo pasa por el RevenueRouter |
| 2.5.3 | detalle de oferta y orden | Comprar una segunda orden y reclamarla antes de que termine la ventana de reclamo. Sin árbitro, comprobar que la tienda avise antes de comprar y no ofrezca reclamo. Con un árbitro de prueba, B reclama con `CommerceDisputes.claimOrder(orderId, refundAmount, reason)` y la comunidad responde: acepta, hace una contraoferta o va al jurado. Los pasos están en la sección 6b de la [lista de verificación del redespliegue](Base-Sepolia-Redeploy-Checklist.md#6b-prueba-de-humo-de-la-tienda-después-de-verify) | sin árbitro, `claimOrder` revierte con `NoArbitrator`; con árbitro, la orden queda retenida y se cierra con el reembolso acordado o fallado |
| 2.5.4 | `/communities/[communityId]/commerce/housing/admin`, `/communities/[communityId]/commerce/housing` | La gobernanza o el admin crea una unidad con `createUnit(metadataURI, basePrice, capacity, cancellationPolicyBps)` (la dueña es la comunidad), luego una oferta con tipo de stock PROVIDER, `provider` = HousingManager y `productId` = id de la unidad, en la moneda de inversión. B reserva por el Marketplace con params `abi.encode(uint64 checkIn, uint64 checkOut)`; check-in y check-out; liquidar tras la ventana de reclamo, que se cuenta desde la fecha de check-out de la reserva | `UnitCreated`, `OrderCreated`, `ReservationCreated`, `CheckedIn`, `CheckedOut`, `OrderSettled`; el precio es el de la unidad por cada noche. Housing no guarda dinero ni pide stake |
| 2.5.5 | `/communities/[communityId]/commerce/marketplace`, Mis pedidos | El huésped cancela antes de la fecha de check-in bajo la política de la unidad (`HousingManager.cancelReservation`) | `ReservationCancelled`, y el reembolso en la moneda de la orden; la parte que retiene la política pasa por el RevenueRouter |
| 2.5.6 | `cast` o Manager | Pausar y reanudar un módulo que maneja fondos (StoreCatalog, Marketplace, CommerceDisputes, HousingManager, RevenueRouter, InvestmentCohortManager, CohortRegistry, TreasuryAdapter o WorkOffers) con `pause()` / `unpause()` desde el admin (una propuesta en modo gobernada) | Con el Marketplace pausado, `purchase` y `settleOrder` revierten; al reanudar se restablecen. La página de la tienda del Manager pausa el StoreCatalog; usar `cast` para los demás. Lo que detiene cada módulo está en el [Runbook de emergencia de tesorería](Treasury-Emergency-Runbook.md). El Safe de la tesorería se pausa por su guard, no por este interruptor |
| 2.5.7 | token de membresía | Tope de votos: con al menos 4 tenedores (el umbral de bootstrap, por defecto) intentar acuñar o transferir de modo que un tenedor supere el 33.33% del supply | el mint o la transferencia revierte con `HoldingCapExceeded`; el poder de voto delegado no tiene tope. Por debajo del umbral de miembros el tope no aplica. Acuñar con `MembershipTokenERC20Votes.mint` (rol minter) y transferir con una transferencia ERC-20 normal |

### 2.6 Ofertas de trabajo

Estos pasos usan `cast`, así que no dependen de las pantallas del Manager. Necesitan una comunidad con tres verificadores (2.3.2) y, para dictar fallos, un árbitro controlado por quien prueba.

**Preparación de la prueba**

- `MockArbitrator` (`test/mocks/MockArbitrator.sol`) es un contrato de prueba: cualquiera puede dictar su fallo con `giveRuling(disputeId, ruling)`. Se usa solo en una red de prueba. Se despliega con `forge create`.
- Crear y activar una ValuableAction con panel de 1, 1 aprobación necesaria, una ventana de verificación de 1 hora (el mínimo) y un tiempo de espera corto. Con tres verificadores quedan jurados para la apelación, así que un rechazo puede ser definitivo el mismo día. Sin apelación tarda 7 días.
- Cada `submit` y cada `submitAppeal` paga el sorteo de un jurado. Calcular `$VALUE` como en el paso 2.7.1, enviarlo con `--value $VALUE` y esperar a que el jurado esté asignado antes de votar.
- A publica como miembro, así que A necesita la credencial de miembro (2.2.1). A y B usan montos pequeños, por ejemplo 1 USDC.

```bash
OFFERS=$(jq -r .addresses.workOffers deployments/base_sepolia.json)
ENG=$(jq -r .addresses.engagements deployments/base_sepolia.json)
cast send $OFFERS "setArbitrator(address,bytes)" <árbitro de prueba> 0x --rpc-url $RPC --account <A>   # administrada por admin; si no, una propuesta
cast send <USDC> "approve(address,uint256)" $OFFERS 1000000 --rpc-url $RPC --account <A>
cast send $OFFERS "publish(uint256,address,uint256,uint32,address,string)" <actionTypeId> <USDC> 1000000 86400 0x0000000000000000000000000000000000000000 "ipfs://<tarea>" --rpc-url $RPC --account <A>
cast call $OFFERS "lastOfferId()(uint256)" --rpc-url $RPC
```

| Paso | Quién | Acción | Aprobado |
|---|---|---|---|
| 2.6.1 | A | Sin árbitro configurado, intentar `publish`; después fijar el árbitro | la primera llamada revierte con `NoArbitrator`; `ArbitratorUpdated` |
| 2.6.2 | A | Aprobar 1 USDC y llamar a `publish` con un plazo de entrega de 1 día. Después intentar `take` desde A | `OfferPublished`; A tiene 1 USDC menos y el contrato 1 más; el `take` revierte con `OwnOffer` |
| 2.6.3 | B | `take(offerId)` | `OfferTaken`; `taskOf(B)` es la oferta |
| 2.6.4 | B | `Engagements.submit(actionTypeId, evidenceCID)` con el precio del sorteo, después `deliver(offerId, engagementId)` | `OfferDelivered`; `taskOf(B)` es `0` |
| 2.6.5 | jurados, cualquiera, A | Con el jurado asignado, el jurado aprueba con `verify(engagementId, true)`; cualquiera llama a `startReview(offerId)`; A llama a `accept(offerId, 0)` | `ReviewStarted` con `approved` en true; `OfferClosed`; B recibe 1 USDC y el SBT WORK |
| 2.6.6 | A, B | **Devolución de la tarea.** Publicar otra vez, B la toma y llama a `giveBack`, B intenta tomarla de nuevo, A llama a `chooseWorker(offerId, B, 0)`, B la toma | el segundo `take` revierte con `CannotTakeAgain`; después de ser elegido pasa |
| 2.6.7 | B, jurados | **Rechazo.** Pasado el tiempo de espera, B envía y entrega; el jurado rechaza. B llama a `submitAppeal(engagementId, reason)` con el precio del sorteo; una vez asignado, el jurado de apelación rechaza con `voteAppeal(appealId, false)`; `startReview(offerId)` | antes de que el rechazo sea definitivo `startReview` revierte con `NotFinal`; después, `ReviewStarted` con `approved` en false |
| 2.6.8 | A | Intentar `cancel(offerId, 0)` y `reopen(offerId)` durante la revisión | ambas revierten con `TooEarly`: el dinero espera al trabajador |
| 2.6.9 | B, árbitro de prueba | **Recurso del trabajador.** Leer `arbitrationCost(offerId)`; B llama a `disputeRejection(offerId, evidenceURI)` con ese valor; `giveRuling(disputeId, 1)`; cualquiera llama a `settle(offerId)` | `OfferDisputed`, `OfferRuled` a favor del trabajador, `OfferClosed`; B recibe 1 USDC; el compromiso sigue rechazado, sin SBT |
| 2.6.10 | A, árbitro de prueba | **Objeción.** Repetir 2.6.2 a 2.6.4, aprobar el trabajo e iniciar la revisión. A llama a `object(offerId, evidenceURI, 0)` con el costo; `giveRuling(disputeId, 2)`; `settle(offerId)` | A recupera 1 USDC |
| 2.6.11 | A o la gobernanza | **Oferta de la tesorería.** Desde el Safe, `approve` de la moneda para WorkOffers y después `publish`. La autoridad llama a `cancel(offerId, 0)` | las dos transacciones del Safe pasan el guard; `fromTreasury` es true; el dinero vuelve al Safe |
| 2.6.12 | A o la gobernanza | `pause()`, intentar `publish` y `take`, liquidar o cancelar una oferta existente, `unpause()` | las dos primeras revierten con `EnforcedPause`; la oferta igual se cierra |

Al terminar, cerrar las ofertas de prueba y volver a fijar el árbitro real, o la dirección cero para impedir ofertas nuevas. Las ofertas publicadas con el árbitro de prueba lo conservan.

No se cubren aquí por el tiempo que llevan: el fin del período de revisión (7 días por defecto, y al menos 1 día con `WORK_OFFER_REVIEW_PERIOD`) y un árbitro que nunca falla. `forge test --match-contract WorkOffers` cubre ambos.

### 2.7 Probar el sorteo de un jurado

Esta sección sigue un sorteo desde el pago hasta el jurado, con `cast`. Necesita tres verificadores (2.3.2) y una ValuableAction activa con panel de 1 o de 3 (2.3.1). Cómo funciona está en [JuryRandomness](../contracts/JuryRandomness.md).

```bash
D=deployments/base_sepolia.json
RPC=$RPC_BASE_SEPOLIA
ENG=$(jq -r .addresses.engagements $D)
JR=$(jq -r .addresses.juryRandomness $D)
AM=$(jq -r .addresses.accessManager $D)
ACTION=<actionTypeId>
```

**2.7.1 Consultar el precio.** El precio depende del precio del gas. Enviar el doble cubre una subida; lo que sobra vuelve.

```bash
GAS=$(cast gas-price --rpc-url $RPC)
PRICE=$(cast call $ENG "juryPrice(uint256,uint256)(uint256)" $ACTION $GAS --rpc-url $RPC | cut -d' ' -f1)
VALUE=$((PRICE * 2))
echo "precio: $PRICE wei, se envían: $VALUE wei"
```

**2.7.2 Enviar el trabajo y pagar.**

```bash
BLOCK=$(cast block-number --rpc-url $RPC)
cast send $ENG "submit(uint256,string)" $ACTION "ipfs://<evidencia>" --value $VALUE --rpc-url $RPC --account <B>
ENGAGEMENT=$(cast call $ENG "lastEngagementId()(uint256)" --rpc-url $RPC)   # si nadie más envió trabajo mientras tanto
```

Aprobado: B paga el gas y el precio, no `$VALUE`. Sin `--value`, la transacción revierte con `InsufficientPayment`.

**2.7.3 Encontrar el pedido.** El id del pedido es el cuarto topic del evento.

```bash
REQUEST=$(cast logs --address $ENG --from-block $BLOCK --json --rpc-url $RPC \
  "JuryRequested(uint256 indexed engagementId, uint256 indexed appealId, uint256 indexed requestId, address randomness, uint256 price)" \
  $ENGAGEMENT | jq -r '.[-1].topics[3]')
```

**2.7.4 Seguir el sorteo.** Repetir estas lecturas hasta que el jurado esté asignado.

```bash
cast call $JR "requests(uint256)(address,uint8,uint256,uint256)" $REQUEST --rpc-url $RPC   # el segundo valor es el estado
cast call $ENG "getEngagementJurors(uint256)(address[])" $ENGAGEMENT --rpc-url $RPC
```

| Estado | Significado | Qué hacer |
|---|---|---|
| `1` | Pagado; el número no llegó | Esperar. Si tarda mucho, ver 2.7.5 |
| `2` | El número llegó, el jurado no está asignado | Terminar la asignación, ver 2.7.6 |
| `3` | Terminado | Los jurados están en la segunda lectura. Una lista vacía significa que el trabajo se cerró antes de que llegara el número |

Aprobado: estado `3`, tantos jurados como el tamaño del panel, y B no es uno de ellos. El plazo para votar empieza ahora: `verifyDeadline` en `getEngagement` es la hora de la asignación más la ventana de verificación.

**2.7.5 Un número que se demora.** El estado sigue en `1` y no hay evento `NumberReceived`. La página del engagement avisa a los 5 minutos que el sorteo está tardando más de lo normal, y el indexer lista el pedido con `GET /communities/<communityId>/jury-requests?status=WAITING_NUMBER`. Nadie puede pedir otro número, y enviar el trabajo otra vez no ayuda. Leer el límite:

```bash
cast call $ENG "getEngagement(uint256)(uint256,address,string,uint8,uint64,uint64,address[],uint32,uint32,bool)" $ENGAGEMENT --rpc-url $RPC   # el sexto valor es verifyDeadline
```

- Si el número llega mientras el trabajo está abierto, el jurado se asigna y tiene su plazo completo para votar, incluso después de `verifyDeadline`.
- Si `verifyDeadline` pasa sin jurado, cualquiera puede cerrar el trabajo con `cast send $ENG "resolveExpired(uint256)" $ENGAGEMENT ...`. Termina rechazado, y B tiene que apelar y pagar de nuevo.

Una demora no se puede provocar a propósito en una red pública. Anotar en el registro de la corrida el tiempo entre `JuryRequested` y `NumberReceived` de cada sorteo.

**2.7.6 Terminar una asignación.** Esta prueba hace fallar una asignación a propósito. Necesita una comunidad administrada por admin, porque A le quita un rol a JuryRandomness por unos minutos. Ejecutarla cuando ningún otro trabajo esté esperando su jurado.

1. A quita el rol, y B envía otro trabajo (2.7.2 y 2.7.3):

   ```bash
   cast send $AM "revokeRole(uint64,address)" 24 $JR --rpc-url $RPC --account <A>
   ```

2. Esperar a que el estado sea `2`. JuryRandomness emite `NumberReceived` y `AssignmentFailed`, y `jury-requests?status=NUMBER_RECEIVED` lista el pedido.
3. A devuelve el rol:

   ```bash
   cast send $AM "grantRole(uint64,address,uint32)" 24 $JR 0 --rpc-url $RPC --account <A>
   ```

4. Cualquier wallet termina la asignación, o usa el botón "Asignar el jurado" de la página del engagement:

   ```bash
   cast send $JR "finishAssignment(uint256)" $REQUEST --rpc-url $RPC --account <C>
   ```

Aprobado: el estado es `3`, el jurado se asigna con el número que estaba guardado, y llamar a `finishAssignment` otra vez revierte con `NothingToFinish`. Ejecutar `verify-community-deployment.ts` al final, para confirmar que el rol volvió.

**2.7.7 El jurado de una apelación.** Los jurados rechazan el trabajo y B apela con un precio nuevo (2.7.1):

```bash
cast send $ENG "submitAppeal(uint256,string)" $ENGAGEMENT "<motivo>" --value $VALUE --rpc-url $RPC --account <B>
```

Aprobado: otro evento `JuryRequested` con el mismo id de engagement y un `appealId` mayor que 0; después `AppealJurorsAssigned`, sin ningún jurado del primer jurado. La lista necesita verificadores suficientes para los dos jurados. Si el número no llega nunca, cualquiera puede llamar a `resolveExpiredAppeal(appealId)` a los 7 días, y el rechazo queda definitivo.

## 3. Chequeos transversales

| Chequeo | Cómo | Aprobado |
|---|---|---|
| Retraso del indexer | Detener el indexer, recargar cualquier página | los valores respaldados por la cadena siguen mostrándose; los campos que dependen de la proyección muestran `unavailable`, nada se fabrica |
| Idioma | Cambiar EN/ES en cada ruta de arriba | sin textos sin traducir; test de paridad de `i18n` en verde |
| Móvil | Viewport de 375 px en los formularios de 2.2–2.5 | sin scroll horizontal; controles alcanzables |
| Accesibilidad | Pasada solo con teclado en un formulario por sección | etiquetas, roles de error y orden de foco correctos |
| No admin | Conectar una wallet sin roles en las pantallas de admin | toda acción deshabilitada con el motivo, ninguna habilitada |

## 4. Evidencia a recolectar por corrida

* Hash del commit de `ia/develop`, bloque de despliegue, direcciones de factories (de `deployments/base_sepolia.json`).
* Códigos de salida de cada comando de la sección 1.
* Hash de transacción por paso del escenario y el evento correspondiente.
* Saldos (ETH y USDC) de cada wallet y del Safe antes y después de la corrida; el chequeo del escrow de la tienda ([Security Runbook D-1](../../EN/guides/security-runbook-d1.md), en inglés).
* Una captura por superficie de las secciones 2.1–2.5 (antes y después).
* La lista de pasos que fallaron, cada uno con un issue de Linear, y la lista de pasos `[Planned]` ejercitados con `cast` en lugar del Manager.

## 5. Brechas conocidas (con seguimiento)

* Los puntos WORK no se muestran: `ValuableActionSBT.mintEngagement` acuña con cero puntos y el registro no tiene campo de puntos WORK (SHI-279).
* Todavía no hay superficie del Manager para: la pausa de los módulos que no son el StoreCatalog, `TreasuryAdapter.setCallAllowed`, y la vía de propuesta para escrituras de metadatos y parámetros ([SHI-301](https://linear.app/phantom-cortex/issue/SHI-301)).
* No hay pantalla del Manager para `setDisputeReceiver` ni para ninguno de los `setArbitrator` (disputas comerciales, hitos de inversión, ofertas de trabajo) después del despliegue (usar `cast` o una propuesta).
* La ejecución real en Base Sepolia de este runbook la corre un operador: necesita wallets de prueba fondeadas y gasta gas, por lo que no forma parte del CI.

## 6. Veredicto

El objetivo de entrega de la Admin Tool se aprueba cuando las secciones 1 a 3 pasan con evidencia adjunta, cada paso `[Planned]` se ejercitó con `cast` o se registró como no probable, y la sección 5 no contiene brechas nuevas.
