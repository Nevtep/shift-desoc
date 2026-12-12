import { describe, expect, it } from "vitest";

import { nightsBetween, summarizeHousing } from "../../src/commerce/housing";

describe("housing projection helpers", () => {
  it("counts whole nights between two unix timestamps", () => {
    expect(nightsBetween(0n, 3n * 86_400n)).toBe(3);
    expect(nightsBetween(10n, 10n)).toBe(0);
  });

  it("summarizes units and reservations", () => {
    const s = summarizeHousing(
      [
        { active: true, stakedBacking: 100n },
        { active: false, stakedBacking: 50n },
      ],
      [{ status: "pending" }, { status: "checked_in" }, { status: "checked_out" }, { status: "checked_out" }],
    );
    expect(s).toEqual({ units: 2, activeUnits: 1, totalStaked: 150n, reservations: { pending: 1, checked_in: 1, checked_out: 2, cancelled: 0, refunded: 0 } });
  });
});
