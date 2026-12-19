export type ReservationStatus = "pending" | "checked_in" | "checked_out" | "cancelled" | "refunded";

/**
 * Next reservation status for an incoming lifecycle event. A cancellation emits ReservationCancelled and then
 * ReservationRefunded in the same transaction; the refund must not overwrite the more specific cancelled state.
 */
export function nextReservationStatus(current: ReservationStatus | undefined, incoming: ReservationStatus): ReservationStatus {
  if (current === "cancelled" && incoming === "refunded") return "cancelled";
  return incoming;
}

export function nightsBetween(checkIn: bigint, checkOut: bigint): number {
  if (checkOut <= checkIn) return 0;
  return Number((checkOut - checkIn) / 86_400n);
}

export function summarizeHousing(units: Array<{ active: boolean; stakedBacking: bigint }>, reservations: Array<{ status: ReservationStatus }>) {
  const counts: Record<ReservationStatus, number> = { pending: 0, checked_in: 0, checked_out: 0, cancelled: 0, refunded: 0 };
  for (const r of reservations) counts[r.status] += 1;
  return {
    units: units.length,
    activeUnits: units.filter((u) => u.active).length,
    totalStaked: units.reduce((acc, u) => acc + u.stakedBacking, 0n),
    reservations: counts,
  };
}
