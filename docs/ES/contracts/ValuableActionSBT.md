# Contrato ValuableActionSBT

## 🎯 Propósito y rol

El **ValuableActionSBT** es el registro ERC-721 soulbound y tipado de las contribuciones de la comunidad. Una instancia sirve a una comunidad (`communityId` es inmutable y se fija en el despliegue). Almacena cinco tipos de tokens en un solo contrato: `WORK`, `ROLE`, `CREDENTIAL`, `POSITION` e `INVESTMENT`. Es un registro, no un libro de puntos: en este contrato no hay saldo de WorkerPoints, ni decaimiento temporal, ni sistema de logros.

Los usuarios nunca acuñan tokens directamente. ValuableActionRegistry es la puerta de emisión: Engagements, CredentialManager, PositionManager y los módulos de inversión llaman al registro, y el registro llama al SBT.

## 🏗️ Arquitectura principal

### Datos del token

```solidity
enum TokenKind { WORK, ROLE, CREDENTIAL, POSITION, INVESTMENT }

struct TokenData {
    TokenKind kind;
    uint256 communityId;
    bytes32 actionTypeId;   // WORK/CREDENTIAL: la acción o el tipo de credencial; ROLE: 0
    bytes32 roleTypeId;     // ROLE/POSITION: el tipo de rol o de posición
    uint256 cohortId;       // INVESTMENT: la cohorte
    uint32 points;          // POSITION/ROLE: puntos usados para el enrutamiento de ingresos y el historial
    uint128 weight;         // INVESTMENT: peso usado para la participación en ingresos de la cohorte
    uint64 issuedAt;
    uint64 endedAt;         // 0 mientras está activo; se fija al cerrar/revocar
    uint64 expiry;          // reservado, siempre 0 hoy
    uint8 closeOutcome;     // posiciones/roles: 0 success, 1 neutral, 2 negative
    address verifier;       // se fija solo en tokens ROLE acuñados desde una posición cerrada (el llamante que acuña)
}
```

`getTokenData(tokenId)` devuelve el struct; los bytes de metadatos sin procesar pasados al acuñar se almacenan por separado, y `tokenURI` puede actualizarse con `updateTokenURI`.

### Cumplimiento del carácter soulbound

```solidity
function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
    address from = _ownerOf(tokenId);
    if (from != address(0) && to != address(0)) revert Soulbound(); // solo se permiten las rutas de acuñación y quema
    return super._update(to, tokenId, auth);
}
// approve() y setApprovalForAll() siempre revierten con Soulbound()
```

## ⚙️ Funciones y lógica clave

Todas las funciones que cambian el estado son `restricted` a través del AccessManager de la comunidad. El rol `VALUABLE_ACTION_SBT_MANAGER_ROLE` (véase `apps/web/lib/deploy/access-matrix.json`) se otorga a ValuableActionRegistry (acuñación y cierre de posiciones), Engagements y CredentialManager (`setEndedAt` al revocar), PositionManager e InvestmentCohortManager.

| Función | Propósito |
|----------|---------|
| `mintEngagement(to, subtype, actionTypeId, metadata)` | Acuñar un token WORK, ROLE o CREDENTIAL (el tipo se asigna a partir del subtipo del engagement) |
| `mintPosition(to, positionTypeId, points, metadata)` | Acuñar un token POSITION |
| `mintRoleFromPosition(to, roleTypeId, points, issuedAt, endedAt, closeOutcome, metadata)` | Acuñar el registro ROLE derivado de una posición cerrada |
| `mintInvestment(to, cohortId, weight, metadata)` | Acuñar un token INVESTMENT (se acuña al invertir; usa una acuñación simple para que un inversor contrato que revierta no pueda bloquearlo). El reembolso total de una ronda fracasada lo marca como terminado (`setEndedAt`) |
| `setEndedAt(tokenId, endedAt)` | Registrar la hora de fin (revocación de credenciales) |
| `closePositionToken(tokenId, outcome)` | Cerrar un token POSITION con un resultado |
| `updateTokenURI(tokenId, newURI)` | Actualizar la URI de metadatos |

Cada acuñación emite `TokenIssued(tokenId, kind, communityId, subject)`. Los destinatarios con dirección cero y los ids de tipo vacíos revierten.

## 🧩 Add-ons

Una comunidad puede registrar contratos propios para que reciban un aviso cuando se emite o termina un SBT, sin cambiar el protocolo. El conector es `SBTAddons`, parte de este contrato porque todos los SBT de la comunidad se emiten aquí.

| Función | Quién | Propósito |
|---------|-------|-----------|
| `addAddon(addon)` | `ADMIN_ROLE` del AccessManager (el administrador durante la puesta en marcha, el timelock después del traspaso) | Registrar un contrato que declara `IShiftAddon` mediante ERC-165; como máximo `MAX_ADDONS` (4) |
| `removeAddon(addon)` | El mismo | Dejar de avisarle |
| `addons()` | Cualquiera | Listar los add-ons registrados |

Un add-on implementa `IShiftAddon`:

- `onTokenIssued(tokenId, subject)`: después de emitir un SBT de cualquier tipo.
- `onTokenEnded(tokenId, subject)`: un SBT sin fecha de fin recibe una (credencial revocada, posición cerrada, inversión reembolsada por completo).

Una acción puede dar dos avisos: cerrar una posición con resultado exitoso termina la posición y emite un registro de rol que ya nace terminado. Un add-on que premia la emisión debe comprobar el tipo y `endedAt`, o paga por los dos. Si alguna vez se borra una fecha de fin y se vuelve a poner, el SBT termina dos veces; hoy ningún módulo lo hace.

El aviso lleva solo el id del token y su titular; el add-on lee el resto de `getTokenData`. Dentro del aviso no puede saber de qué engagement salió el SBT (`Engagements.engagementSbtId` se escribe justo después), ni distinguir un crédito de revisor de un trabajo común enviado para la misma acción. Un add-on debe comprobar que quien lo llama es el ValuableActionSBT de la comunidad.

**Un add-on que falla no frena un SBT.** Cada aviso recibe como máximo `ADDON_GAS` (200.000). Si el add-on revierte, se queda sin gas o ya no tiene código, el SBT se emite o termina igual y se emite `AddonCallFailed(addon, tokenId, notice)`; el aviso no se repite. El Manager lista los últimos 50 avisos fallidos en la configuración de la comunidad, y el indexer permite recorrerlos todos (`/communities/:communityId/addon-failures`), para que la comunidad lo corrija con las funciones del propio add-on. Una transacción enviada sin el gas que corresponde a los add-ons revierte con `NotEnoughGasForAddons`, de modo que nadie puede hacer que un add-on pierda un aviso enviando poco gas.

El límite es una transacción que termina muchos SBT: retirar de una ronda fallida termina todas las inversiones que el inversor tiene en ella. Con cuatro add-ons que gastan todo su gas, 19 inversiones entran en el tope de 2^24 de gas de EIP-7825 y 20 no. No se pierde nada: al quitar los add-ons que fallan, el retiro pasa.

Durante un aviso solo `getTokenData` es confiable: el módulo que emitió o terminó el SBT puede no haber terminado de actualizar sus propios registros. Un add-on no puede emitir ni terminar otro SBT dentro de un aviso, porque el gas que recibe no alcanza; debe hacerlo en otra transacción.

**Un add-on no tiene permisos en el core por estar registrado.** Si necesita llamar a un contrato del core, la gobernanza le otorga un rol en el AccessManager como a cualquier otro. Revise su código antes de agregarlo: corre dentro de las transacciones de la comunidad.

## 🛡️ Características de seguridad

- **Soulbound**: sin transferencias ni aprobaciones, nunca.
- **Única puerta de emisión**: solo el registro (a través del rol del AccessManager) puede acuñar tokens, y el interruptor `issuancePaused` del registro detiene la emisión controlada por el registro, incluidos los engagements verificados.
- **La revocación es un cierre**: revocar una credencial establece `endedAt`; el token se conserva como historial y los consumidores leen `endedAt` para saber que ya no cuenta. La gobernanza no elimina tokens.
- **Sin poder en el SBT**: la membresía de la comunidad es la credencial de Miembro de la Comunidad (CredentialManager), que por sí misma no otorga poder de voto. El peso de gobernanza proviene de MembershipToken, no de los SBT. Un SBT INVESTMENT no acuña tokens de membresía por defecto.

## 🔗 Puntos de integración

- **ValuableActionRegistry**: único emisor; véase su documento para las funciones de emisión.
- **Engagements**: los engagements aprobados y los créditos de verificación se convierten en tokens WORK (CREDENTIAL para una acción de categoría CREDENTIAL) a través del registro.
- **CredentialManager**: tokens CREDENTIAL; la revocación llama a `setEndedAt`.
- **PositionManager**: tokens POSITION y el registro ROLE al cerrar con éxito.
- **RevenueRouter**: lee los puntos del token POSITION y la comunidad del token para la contabilidad de ingresos.
- **Cohortes de inversión**: los tokens INVESTMENT llevan `cohortId` y `weight`.

## 📈 Lectura de reputación

La reputación entre comunidades es legible hoy porque el SBT de cada comunidad es público en la cadena: los tokens de una wallet en cada comunidad pueden leerse a partir de los eventos y `getTokenData`.

> **Perfil entre comunidades:** el indexador y el Manager agregan la reputación de SBT, WORK y verificador de una wallet entre comunidades (`GET /wallets/:address/reputation`, `/profile/[address]`). Es un modelo de lectura, no un cambio de protocolo.

> **Planificado ([SHI-279](https://linear.app/phantom-cortex/issue/SHI-279)):** la reputación acumulada del trabajador de engagements por comunidad (puntos WORK) está especificada pero no implementada; hoy los tokens WORK llevan `points = 0`.

---

ValuableActionSBT es un libro mayor mínimo y auditable: tipado, soulbound, cerrable y emitido únicamente a través del registro.
