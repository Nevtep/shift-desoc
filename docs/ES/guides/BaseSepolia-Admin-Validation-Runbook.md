# Base Sepolia Admin Tool — Runbook de validación de punta a punta

Propósito: un escenario de staging repetible que demuestra que el Shift Manager puede llevar una comunidad desde el despliegue hasta la operación gobernada, y ejercitar cada capacidad descrita en `docs/ES`. Cada paso nombra la superficie del Manager, la evidencia on-chain a recolectar y el criterio de aprobación. Un paso sin superficie figura como brecha.

Estado de este documento: escrito contra `ia/develop` tras el esfuerzo de completitud del Manager (Linear SHI-25, SHI-223). Volver a correrlo después de cada redeploy de contratos.

## 0. Precondiciones

| Ítem | Cómo confirmarlo |
|---|---|
| Contratos desplegados una sola vez en Base Sepolia desde el `ia/develop` final | `deployments/base_sepolia.json` lista la infraestructura compartida y las factories; el hash del commit queda en el registro de la corrida |
| Los artefactos del wizard coinciden con los contratos | `pnpm hh:compile && node scripts/copy-web-deploy-artifacts.js` no produjo diferencias en `ia/develop` |
| Las ABIs coinciden | `pnpm forge:build` no produjo diferencias en las carpetas de ABIs de `apps/web` y `apps/indexer` |
| Indexer corriendo contra el nuevo despliegue | `GET /health` está listo y `GET /communities` responde; el bloque de inicio es el del redeploy (mantener bajo el uso de RPC) |
| El Manager apunta al indexer | `NEXT_PUBLIC_RPC_BASE_SEPOLIA` y la URL del indexer están definidas en el entorno web |
| Wallets de prueba | A: deployer/admin, B: miembro/comprador/huésped, C: segundo miembro, D: vendedor o anfitrión, E-G: verificadores. Con ETH de Base Sepolia **y USDC** según la sección 0.1. Las claves quedan en un almacén local y nunca en el registro de la corrida |

### 0.1 Wallets, tokens y faucets

El ETH solo paga gas. Todo paso que mueve valor necesita además un token, y el runbook usa USDC de Base Sepolia (6 decimales, `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, la misma dirección de `supportedTokens` en `deployments/base_sepolia.json` y del registro de cadenas del Manager) como activo de pago y de respaldo. El token propio de la comunidad y el token de membresía nunca se consiguen en un faucet: el token de comunidad se acuña contra USDC (si está respaldado) o por gobernanza, y los de membresía se ganan o se acuñan en el bootstrap.

| Wallet | Rol en la corrida | ETH (gas) | USDC |
|---|---|---|---|
| A | Deployer y admin; luego proponente y votante; rutea ingresos | El más alto: todo el deploy, el handoff y las transacciones de admin | Sí: rutea ingresos (2.4.3) y siembra la reserva si el token de comunidad está respaldado (2.4.1) |
| B | Primer miembro, votante, trabajador de engagements, comprador y huésped | Sí | Sí: paga órdenes del marketplace (2.5.2, 2.5.3) y housing (2.5.4), y acuña el token de comunidad (2.4.1) |
| C | Segundo miembro y votante | Sí | No |
| D | Vendedor y anfitrión de housing | Sí | No (recibe USDC; necesita ETH para crear ofertas, cumplir y liquidar) |
| E, F, G | Tres verificadores (2.3.2); E y F son además los candidatos de la elección (2.3.8) | Sí (cada voto de jurado y de elección es una transacción) | No |

Saldos iniciales sugeridos (estimaciones, no medidas: ajustalos tras la primera corrida y anotá el consumo real en el registro): A 0,05 ETH y 10 USDC; B 0,02 ETH y 25 USDC; C, D, E, F, G 0,01 ETH cada una. Los precios de ofertas y housing del escenario deben ser chicos (1 a 5 USDC) para que una ronda de fondeo alcance para varias corridas.

Fondos necesarios por paso (lo que no figura necesita solo ETH):

| Paso | Quién | Token necesario |
|---|---|---|
| 2.4.1 | B (y A para sembrar) | USDC, solo cuando el token de comunidad está **respaldado**. En un token sin respaldo, `mint` y `redeem` del miembro revierten (`NotBacked`) y solo funciona `mintTo` por gobernanza; en ese caso el criterio de aprobación es que el Manager muestre ambas acciones no disponibles con el motivo. Verificá con `cast call <token> "backingMode()(uint8)"` antes de correr |
| 2.4.2 | A | Ninguno: `issueInvestment` registra el peso y emite el SBT INVESTMENT; no mueve tokens |
| 2.4.3 | A (o quien rutea) | USDC: `RevenueRouter.routeRevenue` toma el token del llamador y solo acepta tokens soportados |
| 2.5.2, 2.5.3 | B | El token de pago de la oferta: USDC cuando la oferta acepta stablecoin (usá la dirección de USDC de arriba), o el token de comunidad cuando la oferta lo acepta (B lo obtiene en 2.4.1). Dos transacciones: `approve` y luego la compra. Cada orden necesita sus propios fondos; un reembolso los devuelve |
| 2.5.4 | B | USDC por noches por precio: las reservas de housing son órdenes del Marketplace. Los inversores que hacen staking en una unidad (`stakeForUnit`) también pagan USDC, si ejercitás ese camino |

Cómo conseguir los fondos:

1. Pedí ETH y USDC a un faucet de Base Sepolia para una wallet central. El faucet de Coinbase Developer Platform ofrece ETH y USDC en Base Sepolia; el de Circle ofrece USDC (elegí Base Sepolia). Los faucets limitan los reclamos por dirección y por período, por eso conviene fondear una wallet central y transferir al resto en vez de reclamar para cada wallet.
2. Transferí ETH y USDC desde la central a A-G con los montos de arriba.
3. Verificá antes de empezar: `cast balance <dirección> --rpc-url $RPC_BASE_SEPOLIA` y `cast call 0x036CbD53842c5426634e7929541eC2318f3dCF7e "balanceOf(address)(uint256)" <dirección> --rpc-url $RPC_BASE_SEPOLIA`. Anotá los saldos antes y después de la corrida; nunca las claves.

La automatización del fondeo está en SHI-278.

Cableado del lado de contratos que debe cumplirse tras el redeploy (ver el traspaso de contratos):

1. `VerifierManager.selectJurorsExcluding(uint256,uint256,uint256,bool,address[])` está en la lista de roles de llamada; Engagements y CommerceDisputes tienen el rol de llamada.
2. `VerifierElection.createElection` tiene el mismo rol que `setVerifierSet`.
3. Opcional: la gobernanza llama a `CommerceDisputes.setJuryConfig(verifierManager, 3, 3 days)` para habilitar el camino de jurado comercial.
4. Token de comunidad sin respaldo: la capa económica se despliega con `treasuryStableToken = 0x0`. Ojo: el paso 2.4.1 (mint y redeem del miembro) necesita un token con respaldo; la sección 0.1 explica qué implica cada modo para la corrida.

## 1. Chequeos por script (correr primero, todos deben pasar)

```bash
forge test
pnpm --filter @shift/web test:unit
pnpm --filter @shift/indexer run test:unit
pnpm --filter @shift/indexer run check:events
pnpm --filter @shift/indexer run check:compat
pnpm deploy:verify-community        # scripts/hardhat/verify-community-deployment.ts
npx tsx scripts/verify-handoff-admin-role.ts   # después del traspaso a gobernanza
node apps/web/scripts/verify-access-wiring.mjs
```

Aprobado: todos los comandos terminan con código 0. Registrar los códigos de salida y el hash del commit.

## 2. Escenario

Cada fila: superficie (ruta del Manager) | acción | evidencia | criterio de aprobación.

### 2.0 Despliegue con los scripts (administrada por admin vs gobernada)

Todos los scripts de despliegue (`deploy-community-stack.ts`, `post-deploy-role-wiring.ts`, `factory-deploy.ts`, `deploy-hardhat-staged.ts`, `benchmark-community-gas.ts`) comparten una regla, controlada por `INITIAL_MEMBERSHIP_TOKENS` (monto en wei) y el opcional `HANDOFF_TO_GOVERNANCE`:

| `INITIAL_MEMBERSHIP_TOKENS` | Resultado tras `post-deploy-role-wiring.ts` |
|---|---|
| sin definir o `0` | **Administrada por admin**: el deployer conserva `ADMIN_ROLE` del AccessManager y `DEFAULT_ADMIN_ROLE` del timelock; sin traspaso; el script imprime cómo traspasar después |
| `> 0` | Se mintea primero al fundador (`FOUNDER_ADDRESS`, por defecto el deployer) y luego se traspasa a **gobernada** |
| `0` + `HANDOFF_TO_GOVERNANCE=true` | Falla de inmediato con un error claro (traspasar sin poder de voto dejaría la comunidad sin nadie que pueda gobernarla) |

Desplegar en modo administrada por admin (el deployer conserva el admin; recomendado para validar antes de traspasar):

```bash
npx hardhat run scripts/hardhat/deploy-community-stack.ts --network base_sepolia
npx hardhat run scripts/hardhat/post-deploy-role-wiring.ts --network base_sepolia
npx hardhat run scripts/hardhat/verify-community-deployment.ts --network base_sepolia   # informa "admin-managed"
```

Desplegar directamente en modo gobernada (el fundador se mintea antes del traspaso):

```bash
INITIAL_MEMBERSHIP_TOKENS=1000000000000000000000 npx hardhat run scripts/hardhat/deploy-community-stack.ts --network base_sepolia
INITIAL_MEMBERSHIP_TOKENS=1000000000000000000000 npx hardhat run scripts/hardhat/post-deploy-role-wiring.ts --network base_sepolia
npx hardhat run scripts/hardhat/verify-community-deployment.ts --network base_sepolia   # informa "governance-managed"
```

Traspasar más tarde una comunidad administrada por admin (mintea primero el poder del fundador; se niega mientras `totalSupply` sea 0):

```bash
INITIAL_MEMBERSHIP_TOKENS=1000000000000000000000 npx hardhat run scripts/hardhat/handoff-community-governance.ts --network base_sepolia
```

`verify-community-deployment.ts` acepta ambas fases y rechaza estados ambiguos (el deployer y el timelock tienen admin a la vez, o ninguno, o una comunidad gobernada con supply 0).

### 2.1 Despliegue y traspaso (administrada por admin → gobernada)

| Paso | Superficie | Acción | Evidencia | Aprobado |
|---|---|---|---|---|
| 2.1.1 | wizard de despliegue en `/` | Crear una comunidad con autoridad administrada por admin; completar todas las transacciones planificadas | hashes de tx, `CommunityRegistered` | el wizard llega a listo; `verify-community-deployment` pasa |
| 2.1.2 | `/communities/[id]` resumen | Leer el panel de preparación de autoridad | captura | todos los chequeos en verde, ninguno `unknown` |
| 2.1.3 | `/communities/[id]/settings` | Editar el metadata URI | `CommunityMetadataURIUpdated` | el resumen muestra el nombre nuevo |
| 2.1.4 | `/communities/[id]/governance/roles` | Otorgar moderador a la wallet B y luego revocarlo | eventos de rol | B puede moderar y luego no |
| 2.1.5 | `/communities/[id]/parameters` | Cambiar un parámetro directamente (modo admin) | valor de `ParamController` con `cast call` | el valor del Manager coincide con la cadena; el historial lista el cambio |
| 2.1.6 | traspaso en el wizard | Pasar a gobernada (finalización de 7 transacciones) | permisos del timelock, `renounceRole` del deployer | chequeos de roles del timelock en verde; chequeo del ex admin en verde |
| 2.1.7 | parámetros | Intentar una escritura directa | estado deshabilitado | escritura deshabilitada con el motivo "gobernada por votos" |

### 2.2 Membresía y gobernanza

| Paso | Superficie | Acción | Aprobado |
|---|---|---|---|
| 2.2.1 | `/communities/[id]/members/invitations`, `/join` | Invitar a la wallet B; B acepta | B figura como miembro y tiene la credencial community-member |
| 2.2.2 | `/communities/[id]/governance/voting-power` | B se autodelega | el poder de voto iguala el saldo |
| 2.2.3 | `/communities/[id]/governance/proposals/new` | Crear una propuesta de cambio de parámetro desde la superficie de Parámetros | el calldata se decodifica en el detalle |
| 2.2.4 | detalle de propuesta | Votar (A, B), encolar, ejecutar | la propuesta llega a Executed; el parámetro cambió en cadena |
| 2.2.5 | proposals/new | Crear una propuesta multi-opción | se guarda el sobre de `proposeMultiChoice`; votar con `castVoteMultiChoice` |
| 2.2.6 | requests y drafts de coordinación | Crear un request con comentario; crear un draft, revisarlo, escalarlo | eventos visibles; la escalada produce un borrador de propuesta |

### 2.3 Verificación y reputación

| Paso | Superficie | Acción | Aprobado |
|---|---|---|---|
| 2.3.1 | `/community/[id]/valuable-actions` | Crear una acción valiosa | entrada legible en `ValuableActionRegistry` |
| 2.3.2 | `/communities/[id]/verifiers` | Agregar tres verificadores con poder 100 (se muestra el diff antes de firmar) | el roster iguala `balanceOf` del VPT |
| 2.3.3 | `/engagements` | B envía un engagement; se elige el panel después del bloque semilla | el panel coincide con `JurorsSelected`; se ven el panel de jurado y la sección de fraude |
| 2.3.4 | detalle del engagement | Los jurados votan; se resuelve; B recibe la recompensa de membresía y el SBT WORK | `/profile` y la ruta de SBT del miembro listan el token |
| 2.3.5 | detalle del engagement | Rechazar un engagement, apelar, votan los jurados de apelación | se emite `AppealResolved`; el resultado se aplica |
| 2.3.6 | detalle del engagement | Dejar vencer la ventana con votos parciales | quedan registrados los que no votaron (`JurorsNonParticipation`) |
| 2.3.7 | detalle del engagement | Revocar un engagement aprobado (directo, y por propuesta en modo gobernado) | `EngagementRevoked` y efectos de la revocación |
| 2.3.8 | `/communities/[id]/verification/elections` | Abrir una elección, dos candidatos se postulan, los miembros votan, finalizar | los ganadores pasan a ser el roster (ciclo SHI-225) |
| 2.3.9 | `/communities/[id]/credentials`, `/positions` | Un miembro aplica; el aprobador aprueba; cerrar una posición SUCCESS | se ven los registros SBT de CREDENTIAL, POSITION y ROLE |

### 2.4 Economía

| Paso | Superficie | Acción | Aprobado |
|---|---|---|---|
| 2.4.1 | `/communities/[id]/economy/token` | El miembro acuña y luego canjea; el admin ve reserva y margen | saldos y reserva iguales a `cast call`; un token pausado deshabilita ambas acciones con el motivo |
| 2.4.2 | `/communities/[id]/economy/cohorts`, `/investments` | Crear una cohorte; emitir una inversión | `InvestmentIssued`; SBT INVESTMENT |
| 2.4.3 | `/communities/[id]/economy/revenue` | Rutear ingresos; la wallet con derecho reclama | lo reclamable queda en cero; modelo pull, sin distribución push |
| 2.4.4 | `/communities/[id]/economy/treasury` | Previsualizar un payload listo para Safe para un destino permitido y uno no permitido | el permitido muestra el payload; el no permitido muestra el error de validación; nada se ejecuta |
| 2.4.5 | `/communities/[id]/projects` | Crear un project shell | `ProjectCreated` listado |

### 2.5 Comercio

| Paso | Superficie | Acción | Aprobado |
|---|---|---|---|
| 2.5.1 | `/communities/[id]/commerce/marketplace/admin` | Configurar el marketplace (token, router, disputas) | la configuración coincide con la cadena |
| 2.5.2 | `/marketplace/offers` | D crea una oferta; B compra (approve + escrow); D cumple; D liquida pasada la ventana | liquidación ruteada por RevenueRouter; settle es solo del vendedor |
| 2.5.3 | detalle de oferta/orden | Segunda orden: B abre una disputa; el admin finaliza REFUND_BUYER (o el camino de jurado si está habilitado) | resultado registrado; estado de la orden consistente |
| 2.5.4 | `/housing/reservations`, `/communities/[id]/commerce/housing` | El anfitrión crea una unidad; el huésped reserva; check-in y check-out; liquidación | reserva y liquidación visibles; se muestra la vista previa de la política de reembolso |
| 2.5.5 | página de la reserva | El huésped cancela antes del check-in según la política (SHI-226) | `ReservationCancelled` y reembolso |

## 3. Chequeos transversales

| Chequeo | Cómo | Aprobado |
|---|---|---|
| Atraso del indexer | Detener el indexer y recargar cualquier página | los valores leídos de la cadena siguen apareciendo; los que dependen de la proyección muestran `unavailable`, nada inventado |
| Idioma | Cambiar EN/ES en cada ruta de arriba | sin textos sin traducir; el test de paridad de i18n en verde |
| Móvil | Viewport de 375 px en los formularios de 2.2–2.5 | sin scroll horizontal; controles alcanzables |
| Accesibilidad | Recorrido solo con teclado en un formulario por sección | etiquetas, roles de error y orden de foco correctos |
| Sin permisos | Conectar una wallet sin roles en las pantallas de admin | toda acción deshabilitada con su motivo, ninguna habilitada |

## 4. Evidencia a recolectar por corrida

* Hash del commit de `ia/develop`, bloque de despliegue, direcciones de las factories (de `deployments/base_sepolia.json`).
* Códigos de salida de cada comando de la sección 1.
* Hash de transacción por paso del escenario y el evento correspondiente.
* Una captura por superficie en las secciones 2.1–2.5 (antes y después).
* La lista de pasos que fallaron, cada uno con su issue de Linear.

## 5. Brechas conocidas (con seguimiento)

* Los puntos WORK no se muestran: `ValuableActionSBT.mintEngagement` acuña con cero puntos y el registro no tiene campo de puntos WORK.
* La cancelación de housing por el huésped ya está implementada on-chain (SHI-226: `HousingManager.cancelReservation` emite `ReservationCancelled`) y el indexer procesa el evento, pero el Manager todavía no tiene botón de cancelar en la página de la reserva. El paso 2.5.5 solo se puede ejecutar llamando al contrato directamente hasta que llegue la UI.
* La ejecución real en Base Sepolia de este runbook la corre un operador: necesita wallets de prueba fondeadas y gasta gas, por lo que no forma parte del CI.

## 6. Veredicto

El objetivo de entrega de la Admin Tool se aprueba cuando las secciones 1 a 3 pasan con evidencia adjunta y la sección 5 no contiene brechas nuevas.
