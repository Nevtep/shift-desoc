import { describe, expect, it } from "vitest";

import { explainAddonError, getAddonsI18n } from "../../../lib/i18n-addons";
import { refusal } from "../../support/sbt-refusal";

describe("explainAddonError (SHI-329)", () => {
  const cases = [
    ["Already added", "duplicate"],
    ["Too many add-ons", "tooMany"],
    ["Not an add-on", "notAddon"],
    ["Unknown add-on", "unknown"],
  ] as const;
  for (const locale of ["en", "es"] as const) {
    it.each(cases)(`explains "%s" (${locale})`, (reason, key) => {
      const error = refusal(reason);
      expect(error.message).not.toContain(reason); // viem leaves the reason out of the message
      expect(explainAddonError(error, locale)).toBe(getAddonsI18n(locale).errors[key]);
    });
  }

  it("keeps any other message", () => {
    expect(explainAddonError(new Error("The signature was rejected."), "en")).toBe("The signature was rejected.");
  });
});
