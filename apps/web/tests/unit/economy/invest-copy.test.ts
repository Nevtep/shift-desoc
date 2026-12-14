import { describe, expect, it } from "vitest";

import { getInvestI18n } from "../../../lib/i18n-invest";
import { getEconomyI18n } from "../../../lib/i18n-economy";

const strings = (value: unknown): string[] =>
  typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];

const FORBIDDEN = /\b(guarantee[sd]?|guaranteeing|roi|returns?|garantiz\w*|garant[ií]as?|retornos?)\b/i;

describe("investor-facing wording (S5: risk is total and stated plainly)", () => {
  for (const locale of ["en", "es"] as const) {
    it(`${locale}: no investor string says guaranteed, guarantee, ROI or return`, () => {
      const e = getEconomyI18n(locale);
      const all = [...strings(getInvestI18n(locale)), ...strings(e.investments), ...strings(e.cohorts)];
      expect(all.length).toBeGreaterThan(20);
      expect(all.filter((s) => FORBIDDEN.test(s))).toEqual([]);
    });
  }

  it("en: the statement says the money enters the treasury, no withdrawal, repayment only from future sales up to the recovery target, total loss possible", () => {
    const s = getInvestI18n("en").statement.join(" ").toLowerCase();
    expect(s).toMatch(/treasury/);
    expect(s).toMatch(/cannot (be )?withdraw|no withdrawal|not be able to withdraw/);
    expect(s).toMatch(/future sales/);
    expect(s).toMatch(/revenue waterfall/);
    expect(s).toMatch(/recovery target/);
    expect(s).toMatch(/lose all/);
  });

  it("es: the same five facts are present", () => {
    const s = getInvestI18n("es").statement.join(" ").toLowerCase();
    expect(s).toMatch(/tesorería/);
    expect(s).toMatch(/no (se )?(podés|puedes|podrás|podras|permite)[^.]*retir|sin retiro|no hay retiro/);
    expect(s).toMatch(/ventas futuras/);
    expect(s).toMatch(/cascada/);
    expect(s).toMatch(/objetivo de recuperación/);
    expect(s).toMatch(/perder (todo|la totalidad)/);
  });
});
