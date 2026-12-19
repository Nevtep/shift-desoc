import { describe, expect, it } from "vitest";

import { describeAddOnError, getSbtAddOnsI18n } from "../../../lib/i18n-sbt-add-ons";

describe("describeAddOnError", () => {
  const cases: Array<[string, keyof ReturnType<typeof getSbtAddOnsI18n>["errors"]]> = [
    ['The contract function "addAddOn" reverted with the following reason: Add-on already registered', "duplicate"],
    ["execution reverted: Too many add-ons", "tooMany"],
    ["reverted with the following reason: Not an add-on", "notAddOn"],
    ["reverted with the following reason: Unknown add-on", "unknown"],
    ["reverted with the following signature: 0xd92e233d (ZeroAddress)", "zeroAddress"],
    ["AccessManagedUnauthorized(0x1234)", "unauthorized"],
  ];

  for (const locale of ["en", "es"] as const) {
    it.each(cases)(`maps %s (${locale})`, (raw, key) => {
      expect(describeAddOnError(raw, locale)).toBe(getSbtAddOnsI18n(locale).errors[key]);
    });
  }

  it("keeps the original message when the revert is not one of the known ones", () => {
    expect(describeAddOnError("User rejected the request", "en")).toBe("User rejected the request");
  });

  it("has Spanish text that differs from the English one for every message", () => {
    const en = getSbtAddOnsI18n("en").errors;
    const es = getSbtAddOnsI18n("es").errors;
    for (const key of Object.keys(en) as Array<keyof typeof en>) expect(es[key]).not.toBe(en[key]);
  });

  it("never names a particular product in its copy", () => {
    const all = JSON.stringify([getSbtAddOnsI18n("en"), getSbtAddOnsI18n("es")]).toLowerCase();
    for (const word of ["ration", "ración", "housing", "vivienda", "store", "tienda"]) expect(all).not.toContain(word);
  });
});
