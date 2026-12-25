# Contrato HousingManager

## 🎯 Propósito y Función

HousingManager gestiona **unidades de vivienda propiedad de la comunidad y sus reservas**. El alojamiento se vende a través de la tienda de la comunidad: una reserva es una orden del [Marketplace](Marketplace.md), pagada en la moneda de inversión, por lo que HousingManager no mueve dinero ni tiene staking.

- **Las unidades las crea la gobernanza** (`createUnit` es `restricted`) y **son propiedad de la comunidad**: el único token ERC-1155 de la unidad se acuña a la tesorería de la comunidad (una Safe). No hay anfitriones ni listados de terceros.
- **La oferta es una oferta `PROVIDER`** de [StoreCatalog](StoreCatalog.md), con este contrato como `provider` y la unidad como `productId`. El contrato debe ser un proveedor de stock aprobado; el despliegue lo aprueba.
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
    uint256 basePrice;              // por noche, en la moneda de inversión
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
- `createUnit(metadataURI, basePrice, capacity, cancellationPolicyBps)`: acuña exactamente un ERC-1155 por unidad a `communityTreasury` (`TreasuryNotSet` si no está fijada). No hay argumento `unitOwner`. `cancellationPolicyBps` es el reembolso propio de la unidad (0 = tramos por defecto) y no puede superar 10.000, es decir, 100% (SHI-344).
- `updateUnit(unitId, active, basePrice)`: activa o desactiva la disponibilidad o cambia el precio (`basePrice = 0` conserva el precio).
- `setParamController(paramController)`: fuente de política para el reembolso por cancelación (ver abajo).

La propiedad fraccionada y los tokens de tiempo compartido **no están soportados** (un token por unidad); quedan fuera del alcance actual.

### Integración con el Marketplace (`IModuleProduct`)

- `quote(unitId, params, basePrice)`: `unit.basePrice * nights`; `params` es `abi.encode(uint64 checkIn, uint64 checkOut)`. El `basePrice` sugerido se ignora.
- `consume(unitId, buyer, params, amountPaid, orderId)`: restringida al Marketplace (`HOUSING_MARKETPLACE_CALLER_ROLE`), no se puede llamar en pausa. Valida disponibilidad, marca los días como ocupados y crea una reserva `PENDING` vinculada a la orden. Emite `ReservationCreated(reservationId, unitId, orderId, guest, checkIn, checkOut)`.
- `onOrderSettled(unitId, reservationId, outcome)`: restringida al Marketplace. El resultado `2` (reembolsado) deja la reserva en `REFUNDED`, libera las fechas y emite `ReservationRefunded`; el resultado `1` (pagado) no requiere acción.

### Ciclo de vida de la reserva

- `checkIn(reservationId)`: solo el huésped, `PENDING`, en o después de la fecha de check-in.
- `checkOut(reservationId)`: solo el huésped, `CHECKED_IN`. Luego llama a `Marketplace.fulfillFromProduct`, que pasa la orden a `FULFILLED`. La ventana de reclamo de una estadía corre desde su fecha de check-out, no desde esta llamada; cuando termina, cualquiera puede llamar a `settleOrder`, aunque el huésped nunca haya hecho el check-out. La llamada es tolerante a propósito: una orden ya marcada como entregada no bloquea el check-out del huésped.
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
- **CommerceDisputes**: HousingManager **no** es receptor de disputas y no tiene función de disputa. El huésped reclama la orden del Marketplace de la reserva (`CommerceDisputes.claimOrder`) cuando hay un árbitro configurado; ver [CommerceDisputes](CommerceDisputes.md).
- **ParamController**: claves de la política de cancelación.
- **Roles**: `HOUSING_MARKETPLACE_CALLER_ROLE` para `consume`/`onOrderSettled`; ADMIN para el resto (ver [Matriz función-rol de acceso](../guides/Access-Role-Matrix.md)).

> **Manager:** la pantalla de housing muestra la vista previa del reembolso y una acción "Cancelar reserva" que llama a `cancelReservation` (`apps/web/components/commerce/housing-panel.tsx`).

## 📡 Eventos

`UnitCreated`, `UnitUpdated`, `CommunityTreasurySet`, `ParamControllerSet`, `ReservationCreated`, `CheckedIn`, `CheckedOut`, `ReservationCancelled`, `ReservationRefunded`.
