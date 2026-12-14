import { encodeAbiParameters } from "viem";

export const MIN_STAY_NIGHTS = 1;
export const MAX_STAY_NIGHTS = 90;
const DAY = 86_400;

export type ReservationStatus = "pending" | "checked_in" | "checked_out" | "cancelled" | "refunded";

export type UnitDto = { id: string; unitId: string; owner: string; basePrice: string; active: boolean };

export type ReservationDto = {
  id: string;
  reservationId: string;
  unitId: string;
  orderId: string;
  guest: string;
  checkInDate: string;
  checkOutDate: string;
  status: ReservationStatus;
};

export type HousingResponse = {
  communityId: number;
  summary: { units: number; activeUnits: number; reservations: Record<ReservationStatus, number> };
  units: UnitDto[];
  reservations: ReservationDto[];
};

/** `YYYY-MM-DD` to unix seconds at UTC midnight; null when malformed. */
export function dateToUnix(iso: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const ms = Date.parse(`${iso}T00:00:00Z`);
  return Number.isNaN(ms) ? null : ms / 1000;
}

export type StayError = "invalid-range" | "too-short" | "too-long" | null;

export function validateStay(checkIn: number, checkOut: number): StayError {
  if (checkOut <= checkIn) return "invalid-range";
  const nights = Math.floor((checkOut - checkIn) / DAY);
  if (nights < MIN_STAY_NIGHTS) return "too-short";
  if (nights > MAX_STAY_NIGHTS) return "too-long";
  return null;
}

/** Mirrors HousingManager.quote: the unit's own nightly price times whole nights. */
export function stayQuote(nightlyPrice: bigint, checkIn: number, checkOut: number) {
  const nights = Math.max(0, Math.floor((checkOut - checkIn) / DAY));
  return { nights, total: nightlyPrice * BigInt(nights) };
}

/** Marketplace.purchase `params` for HOUSING offers: abi.encode(uint64 checkIn, uint64 checkOut). */
export function encodeStayParams(checkIn: number, checkOut: number): `0x${string}` {
  return encodeAbiParameters([{ type: "uint64" }, { type: "uint64" }], [BigInt(checkIn), BigInt(checkOut)]);
}

export type ReservationAction = "checkIn" | "checkOut" | "cancel";

export function reservationActions(input: { status: ReservationStatus; isGuest: boolean; now: number; checkIn: number }): ReservationAction[] {
  if (!input.isGuest) return [];
  if (input.status === "pending") return input.now >= input.checkIn ? ["checkIn"] : ["cancel"];
  if (input.status === "checked_in") return ["checkOut"];
  return [];
}

export type CancelBlockReason = "not-guest" | "not-pending" | "check-in-started" | null;

/** Why `HousingManager.cancelReservation` would revert (OnlyGuest, InvalidStatus, "Check-in already started"). */
export function cancelBlockReason(input: { status: ReservationStatus; isGuest: boolean; now: number; checkIn: number }): CancelBlockReason {
  if (!input.isGuest) return "not-guest";
  if (input.status === "checked_in" || (input.status === "pending" && input.now >= input.checkIn)) return "check-in-started";
  if (input.status !== "pending") return "not-pending";
  return null;
}

/** Mirrors HousingManager.getCancellationRefundBps: refund share of the total, in bps (10000 = 100%). */
export function refundPreview(total: bigint, refundBps: bigint): { refund: bigint; retained: bigint } {
  const bps = refundBps > 10_000n ? 10_000n : refundBps < 0n ? 0n : refundBps;
  const refund = (total * bps) / 10_000n;
  return { refund, retained: total - refund };
}
