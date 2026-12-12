import { describe, expect, it } from "vitest";

import { dateToUnix, encodeStayParams, reservationActions, stayQuote, validateStay } from "../../../lib/commerce/housing";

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
    expect(reservationActions({ status: "pending", isGuest: true, now: 10, checkIn: 50 })).toEqual([]);
    expect(reservationActions({ status: "checked_in", isGuest: true, now: 100, checkIn: 50 })).toEqual(["checkOut"]);
    expect(reservationActions({ status: "checked_in", isGuest: false, now: 100, checkIn: 50 })).toEqual([]);
  });
});
