import { describe, expect, it } from "vitest";

import { cancelBlockReason, dateToUnix, encodeStayParams, reservationActions, stayQuote, validateStay } from "../../../lib/commerce/housing";

const DAY = 86_400;

describe("housing helpers", () => {
  it("converts an ISO date to UTC midnight seconds", () => {
    expect(dateToUnix("1970-01-02")).toBe(DAY);
    expect(dateToUnix("not-a-date")).toBeNull();
  });

  it("validates stay length against the contract bounds (1-90 nights)", () => {
    expect(validateStay(0, 0)).toBe("invalid-range");
    expect(validateStay(DAY, 0)).toBe("invalid-range");
    expect(validateStay(0, 91 * DAY)).toBe("too-long");
    expect(validateStay(0, 3 * DAY)).toBeNull();
  });

  it("quotes unit price per night", () => {
    expect(stayQuote(50n, 0, 3 * DAY)).toEqual({ nights: 3, total: 150n });
  });

  it("encodes (uint64,uint64) params", () => {
    expect(encodeStayParams(1, 2)).toBe(
      "0x00000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000002",
    );
  });

  it("derives guest reservation actions", () => {
    expect(reservationActions({ status: "pending", isGuest: true, now: 100, checkIn: 50 })).toEqual(["checkIn"]);
    expect(reservationActions({ status: "checked_in", isGuest: true, now: 100, checkIn: 50 })).toEqual(["checkOut"]);
    expect(reservationActions({ status: "checked_in", isGuest: false, now: 100, checkIn: 50 })).toEqual([]);
  });

  it("offers cancel to the guest before check-in only (HousingManager.cancelReservation)", () => {
    expect(reservationActions({ status: "pending", isGuest: true, now: 10, checkIn: 50 })).toEqual(["cancel"]);
    expect(reservationActions({ status: "pending", isGuest: true, now: 50, checkIn: 50 })).toEqual(["checkIn"]);
    expect(reservationActions({ status: "pending", isGuest: false, now: 10, checkIn: 50 })).toEqual([]);
    expect(reservationActions({ status: "checked_in", isGuest: true, now: 10, checkIn: 50 })).toEqual(["checkOut"]);
  });

  it("explains why cancel is not available", () => {
    expect(cancelBlockReason({ status: "pending", isGuest: true, now: 10, checkIn: 50 })).toBeNull();
    expect(cancelBlockReason({ status: "pending", isGuest: true, now: 60, checkIn: 50 })).toBe("check-in-started");
    expect(cancelBlockReason({ status: "checked_in", isGuest: true, now: 10, checkIn: 50 })).toBe("check-in-started");
    expect(cancelBlockReason({ status: "cancelled", isGuest: true, now: 10, checkIn: 50 })).toBe("not-pending");
    expect(cancelBlockReason({ status: "pending", isGuest: false, now: 10, checkIn: 50 })).toBe("not-guest");
  });
});

import { refundPreview } from "../../../lib/commerce/housing";

describe("housing refund preview", () => {
  it("applies the refund bps to the reservation total", () => {
    expect(refundPreview(1000n, 10_000n)).toEqual({ refund: 1000n, retained: 0n });
    expect(refundPreview(1000n, 5_000n)).toEqual({ refund: 500n, retained: 500n });
    expect(refundPreview(1000n, 0n)).toEqual({ refund: 0n, retained: 1000n });
  });

  it("clamps bps above 100%", () => {
    expect(refundPreview(1000n, 20_000n)).toEqual({ refund: 1000n, retained: 0n });
  });
});
