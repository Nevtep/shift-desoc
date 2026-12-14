# Contrato HousingManager

## 🎯 Propósito y Función

HousingManager gestiona **unidades de vivienda propiedad de la comunidad y sus reservas**. El alojamiento se vende a través de la tienda de la comunidad: una reserva es una orden del [Marketplace](Marketplace.md), pagada en token comunitario, por lo que HousingManager no mueve ninguna stablecoin ni tiene staking.

- **Las unidades las crea la gobernanza** (`createUnit` es `restricted`) y **son propiedad de la comunidad**: el único token ERC-1155 de la unidad se acuña a la tesorería de la comunidad (una Safe). No hay anfitriones ni listados de terceros.
- **Las reservas son órdenes del Marketplace.** El Marketplace llama a `quote` y `consume`; HousingManager registra la reserva y el id de la orden.
- **Invertir en una casa** usa el mismo flujo de cohortes que cualquier proyecto (ver [InvestmentCohortManager](InvestmentCohortManager.md)); este contrato no tiene función para inversionistas.
- Se despliega un HousingManager por comunidad (constructor `(manager, communityId)`, `communityId` es inmutable).

Estado: implementado (código: `contracts/modules/HousingManager.sol`). Implementa `IModuleProduct`.

## 🏗️ Estructuras de Datos

```solidity
struct Unit {
    uint256 unitId;
    uint256 communityId;
    address owner;                  // la tesorería de la comunidad al crear la unidad
    string metadataURI;
    uint256 basePrice;              // por noche, en tokens comunitarios
    uint256 capacity;
    bool active;
    uint256 cancellationPolicyBps;  // 0 = usar los tramos por defecto
}

struct Reservation {
    uint256 reservationId;
    uint256 unitId;
    uint256 orderId;                // id de la orden del Marketplace
    address guest;
    uint64 checkInDate;
    uint64 checkOutDate;
    uint256 totalPrice;
    ReservationStatus status;
    uint64 checkedInAt;
    uint64 checkedOutAt;
}

enum ReservationStatus { NONE, PENDING, CHECKED_IN, CHECKED_OUT, CANCELLED, REFUNDED }
```

Además: `unitOccupied[unitId][day]` (ocupación por día, evita la doble reserva), `orderToReservation[orderId]`, `reservationMarketplace[reservationId]`, `communityTreasury`, `paramController`. Las estadías son de 1 a 90 noches (`MIN_STAY_NIGHTS`, `MAX_STAY_NIGHTS`); las noches se cuentan como días ocupados.

## ⚙️ Funciones Clave

### Unidades (restringidas: gobernanza, o el admin en modo Admin-managed)

- `setCommunityTreasury(treasury)`: fija el propietario de cada token de unidad. No puede cambiar una vez que existe una unidad (`UnitsExist`). El despliegue la cablea a la misma tesorería que el RevenueRouter.
- `createUnit(metadataURI, basePrice, capacity, cancellationPolicyBps)`: acuña exactamente un ERC-1155 por unidad a `communityTreasury` (`TreasuryNotSet` si no está fijada). No hay argumento `unitOwner`.
- `updateUnit(unitId, active, basePrice)`: activa o desactiva la disponibilidad o cambia el precio (`basePrice = 0` conserva el precio).
- `setParamController(paramController)`: fuente de política para el reembolso por cancelación (ver abajo).

La propiedad fraccionada y los tokens de tiempo compartido **no están soportados** (un token por unidad); quedan fuera del alcance actual.

### Integración con el Marketplace (`IModuleProduct`)

- `quote(unitId, params, basePrice)`: `unit.basePrice * nights`; `params` es `abi.encode(uint64 checkIn, uint64 checkOut)`. El `basePrice` sugerido se ignora.
- `consume(unitId, buyer, params, amountPaid, orderId)`: restringida al Marketplace (`HOUSING_MARKETPLACE_CALLER_ROLE`), no se puede llamar en pausa. Valida disponibilidad, marca los días como ocupados y crea una reserva `PENDING` vinculada a la orden. Emite `ReservationCreated(reservationId, unitId, orderId, guest, checkIn, checkOut)`.
- `onOrderSettled(unitId, reservationId, outcome)`: restringida al Marketplace. El resultado `2` (reembolsado) deja la reserva en `REFUNDED`, libera las fechas y emite `ReservationRefunded`; el resultado `1` (pagado) no requiere acción.

### Ciclo de vida de la reserva

- `checkIn(reservationId)`: solo el huésped, `PENDING`, en o después de la fecha de check-in.
- `checkOut(reservationId)`: solo el huésped, `CHECKED_IN`. Luego llama a `Marketplace.fulfillFromProduct`, que pasa la orden a `FULFILLED` e inicia la ventana de disputa de 3 días; después cualquiera puede llamar a `settleOrder`. La llamada es tolerante a propósito: una orden que el operador ya cumplió no bloquea el check-out del huésped.
- `cancelReservation(reservationId)`: solo el huésped, `PENDING`, antes de la fecha de check-in, no se puede llamar en pausa. Libera las fechas y llama a `Marketplace.cancelFromProduct(reservationId, refundBps)`, que reembolsa `refundBps` del escrow al huésped y enruta el resto al RevenueRouter. Emite `ReservationCancelled(reservationId, refundAmount)` y, cuando el reembolso no es cero, `ReservationRefunded`.

### Política de reembolso por cancelación

`getCancellationRefundBps(reservationId)` se resuelve en este orden:

1. **Política de la comunidad** (ParamController, indexada por `communityId`), cuando `paramController` está fijado y el corte es distinto de cero: `HOUSING_CANCEL_CUTOFF` es el número de segundos antes del check-in a partir del cual el reembolso es 100%; dentro del corte el reembolso es `HOUSING_CANCEL_LATE_REFUND_BPS` (con tope en 10000).
2. El `cancellationPolicyBps` propio de la unidad, cuando es mayor que cero.
3. Tramos por defecto: 7 o más días antes del check-in 100%, de 3 a 7 días 50%, menos de 3 días 0%.

Pasada la hora de check-in el reembolso es 0. Las vías de despliegue (script de hardhat y wizard del Manager) llaman a `setParamController` y `setCommunityTreasury`; las dos claves de ParamController las fija un llamador autorizado mediante `ParamController.setUint256`.

## 🛡️ Características de Seguridad

- **Control con AccessManager**: la gestión de unidades y los callbacks del Marketplace son `restricted`; las acciones del huésped se verifican contra `reservation.guest`.
- **Protección contra doble reserva** mediante ocupación por día.
- **Pausa (SHI-284)**: `pause()` bloquea `consume`, `onOrderSettled` y `cancelReservation`; `pause`/`unpause` son `restricted` (ADMIN).
- **Sin fondos en este contrato**: el escrow permanece en el Marketplace, por lo que aquí no hay nada que retirar.

## 🔗 Puntos de Integración

- **Marketplace**: `quote`, `consume`, `onOrderSettled`, y los `fulfillFromProduct` / `cancelFromProduct` iniciados por el producto.
- **CommerceDisputes**: HousingManager **no** es receptor de disputas y no tiene función de disputa. El huésped disputa la orden del Marketplace de la reserva (`Marketplace.openOrderDispute`) cuando hay un árbitro configurado; ver [CommerceDisputes](CommerceDisputes.md).
- **ParamController**: claves de la política de cancelación.
- **Roles**: `HOUSING_MARKETPLACE_CALLER_ROLE` para `consume`/`onOrderSettled`; ADMIN para el resto (ver [Matriz función-rol de acceso](../guides/Access-Role-Matrix.md)).

> **Planificado (SHI-296):** la pantalla de housing del Manager muestra la vista previa del reembolso pero todavía no tiene un botón "Cancelar reserva", y su formulario de administración de unidades aún apunta al ABI anterior.

> **Planificado (SHI-320):** el indexador todavía tiene handlers para los eventos eliminados `UnitStaked`/`UnitUnstaked`.

## 📡 Eventos

`UnitCreated`, `UnitUpdated`, `CommunityTreasurySet`, `ParamControllerSet`, `ReservationCreated`, `CheckedIn`, `CheckedOut`, `ReservationCancelled`, `ReservationRefunded`.
