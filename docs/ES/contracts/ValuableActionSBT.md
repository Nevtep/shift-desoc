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
| `addAddOn(addOn)` / `removeAddOn(addOn)` | Registrar o quitar un complemento (solo gobernanza, véase Complementos) |

Cada acuñación emite `TokenIssued(tokenId, kind, communityId, subject)` y luego avisa a los complementos registrados. Los destinatarios con dirección cero y los ids de tipo vacíos revierten.

## 🔌 Complementos

Una comunidad puede registrar en su SBT sus propios contratos **complemento**. Un complemento recibe un aviso cuando se emite un SBT y cuando uno termina; el SBT no lleva ninguna regla de producto. El conector se escribe una sola vez, en el SBT, y sirve a todos los tipos de token (trabajo, rol, credencial, posición, inversión).

```solidity
interface IValuableActionAddOn is IERC165 {
    function onSbtIssued(uint256 tokenId, TokenData calldata data, address subject, bytes calldata metadata) external;
    function onSbtEnded(uint256 tokenId, TokenData calldata data, address subject) external;
}
```

| Elemento | Comportamiento |
|----------|----------------|
| Registro | `addAddOn(address)` / `removeAddOn(address)`, solo gobernanza (`ADMIN` en la matriz de acceso: el timelock de la comunidad una vez gobernada, el deployer mientras es administrada). Ningún rol de gestión del SBT puede registrar complementos |
| Validación | Revierten la dirección cero, los duplicados, una dirección que no es contrato o un contrato que no declara `IValuableActionAddOn` por ERC-165; quitar un complemento desconocido también revierte. Quitar nunca llama al complemento |
| Límites | Máximo `MAX_ADD_ONS` = 8 complementos; cada aviso recibe `ADD_ON_GAS` = 150.000 de gas y no se copian datos de retorno |
| Aviso de emisión | Después de escribir el estado del token y emitir `TokenIssued`, en cada acuñación (`mintEngagement`, `mintPosition`, `mintRoleFromPosition`, `mintInvestment`), una vez por complemento y en orden de registro. `metadata` son los metadatos sin procesar pasados al acuñar, así un complemento puede distinguir, por ejemplo, un crédito de revisor de un engagement de autor |
| Aviso de cierre | Cuando `endedAt` pasa de 0 a una marca de tiempo mediante `setEndedAt` o `closePositionToken`. Reabrir (`setEndedAt(id, 0)`), cambiar la hora de fin de un token ya terminado y un registro ROLE acuñado ya terminado no son cierres |
| Fallos | Un complemento que revierte, se queda sin gas o devuelve datos de tamaño excesivo nunca bloquea ni revierte la acuñación o el cierre, y no afecta a los demás: el SBT emite `AddOnFailed(addOn, tokenId, ended)`. Si quien llama aportó poco gas para un aviso completo, el aviso se omite con el mismo evento |
| Autoridad | Los complementos no tienen ningún rol en el SBT, así que si intentan llamar a una función restringida revierten y se reportan como `AddOnFailed` |
| Vistas | `getAddOns()`, `addOnCount()`, `isAddOn(address)` |

Eventos: `AddOnAdded(addOn)`, `AddOnRemoved(addOn)`, `AddOnFailed(addOn, tokenId, ended)`. Los engagements rechazados no acuñan nada, por lo que no avisan a nadie. Los avisos son de mejor esfuerzo: quien envía la transacción controla su gas, así que un aviso puede omitirse (se reporta con `AddOnFailed`), y un complemento cuya dirección ya no tiene código se reporta igual. Un complemento no debe ser la única fuente de verdad de lo que registra; siempre puede reconciliarse con `TokenIssued` y `getTokenData`. Cada complemento filtra lo que le interesa a partir de `data` (tipo, `actionTypeId`, `roleTypeId`, ...); no hay configuración por acción.

El indexador proyecta los tres eventos en `sbt_add_ons` y `sbt_add_on_failures` (`GET /communities/:communityId/sbt-add-ons`, `/sbt-add-on-failures`), y el Manager los lista en los ajustes de la comunidad, donde un administrador registra o quita un complemento (un borrador de propuesta de gobernanza cuando solo el timelock puede).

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

## QA: cómo probar (Base Sepolia)

1. Como ADMIN de la comunidad, abrí los ajustes de la comunidad > Complementos del SBT y registrá un complemento de prueba que cuente avisos. Aparece como Activo.
2. Aprobá un engagement: el complemento recibe un aviso de `emisión` para el token WORK, y el crédito de revisor también llega como `emisión`.
3. Revocá una credencial (o retirá de una ronda de inversión FALLIDA): el complemento recibe un aviso de `cierre`.
4. Registrá un complemento que siempre revierte: los pasos 2 y 3 siguen funcionando y el fallo aparece en "Avisos que fallaron" en el Manager.
5. Con una cuenta que no es admin, intentá registrar un complemento: se rechaza con un mensaje legible.
6. Registrá complementos hasta llegar a 8 e intentá un noveno: se rechaza con un mensaje legible.

---

ValuableActionSBT es un libro mayor mínimo y auditable: tipado, soulbound, cerrable y emitido únicamente a través del registro.
