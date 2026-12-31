import { describe, expect, it } from "vitest";
import { keccak256, stringToHex } from "viem";

import { PARAM_GROUPS, buildSetterArgs, mapGroupResult } from "../../../lib/params/groups";
import { getAllowlistedSignatureSet } from "../../../lib/actions/allowlist";
import paramController from "../../../abis/ParamController.json";

describe("param groups", () => {
  it("every group setter and getter exists in the ParamController ABI", () => {
    const names = new Set((paramController.abi as Array<{ name?: string }>).map((i) => i.name));
    for (const group of PARAM_GROUPS) {
      expect(names.has(group.getter)).toBe(true);
      expect(names.has(group.setter)).toBe(true);
    }
  });

  it("every group setter is allowlisted for governance proposals (SHI-102)", () => {
    const allowed = getAllowlistedSignatureSet("paramController");
    for (const group of PARAM_GROUPS) {
      expect([...allowed].some((sig) => sig.startsWith(`${group.setter}(`))).toBe(true);
    }
  });

  it("SHI-333: shows the revenue policy as percentages and sends basis points", () => {
    const rev = PARAM_GROUPS.find((g) => g.id === "revenue")!;
    expect(rev.fields.map((f) => f.name)).toEqual(["investorShareCapBps", "workShareBps"]);
    const values = mapGroupResult(rev, [5000, 1250]);
    expect(values).toEqual({ investorShareCapBps: "50", workShareBps: "12.5" });
    expect(buildSetterArgs(rev, 7, { investorShareCapBps: "50", workShareBps: "12.5" })).toEqual([7n, 5000, 1250]);
  });

  it("SHI-333: refuses a percentage above 100 or with more than two decimals", () => {
    const rev = PARAM_GROUPS.find((g) => g.id === "revenue")!;
    expect(() => buildSetterArgs(rev, 7, { investorShareCapBps: "101", workShareBps: "50" })).toThrow("investorShareCapBps");
    expect(() => buildSetterArgs(rev, 7, { investorShareCapBps: "50", workShareBps: "1.234" })).toThrow("workShareBps");
  });

  it("SHI-333: the cohort group has one value, the active cohort limit", () => {
    const cohort = PARAM_GROUPS.find((g) => g.id === "cohort")!;
    expect(cohort.fields.map((f) => f.name)).toEqual(["maxActiveCohorts"]);
    expect(mapGroupResult(cohort, 4n)).toEqual({ maxActiveCohorts: "4" });
    expect(buildSetterArgs(cohort, 7, { maxActiveCohorts: 4n })).toEqual([7n, 4n]);
  });

  it("SHI-331: the currency objection window reads the key and is edited in days (1-30)", () => {
    const currency = PARAM_GROUPS.find((g) => g.id === "currency")!;
    expect(currency.getter).toBe("getUint256");
    expect(currency.setter).toBe("setCurrencyObjectionWindow");
    expect(currency.getterArgs).toEqual([keccak256(stringToHex("CURRENCY_OBJECTION_WINDOW"))]);
    expect(mapGroupResult(currency, 604800n)).toEqual({ currencyObjectionWindow: "7" });
    expect(buildSetterArgs(currency, 7, { currencyObjectionWindow: 3 })).toEqual([7n, 259200n]);
    expect(() => buildSetterArgs(currency, 7, { currencyObjectionWindow: 0 })).toThrow("currencyObjectionWindow");
    expect(() => buildSetterArgs(currency, 7, { currencyObjectionWindow: 31 })).toThrow("currencyObjectionWindow");
  });

  it("SHI-337: the review period of work offers is read and written by its key, in days; 0 leaves the contract's default", () => {
    const offers = PARAM_GROUPS.find((g) => g.id === "workOffers")!;
    const key = keccak256(stringToHex("WORK_OFFER_REVIEW_PERIOD"));
    expect(offers.getter).toBe("getUint256");
    expect(offers.getterArgs).toEqual([key]);
    expect(offers.setter).toBe("setUint256");
    expect(mapGroupResult(offers, 432000n)).toEqual({ workOfferReviewPeriod: "5" });
    expect(mapGroupResult(offers, 0n)).toEqual({ workOfferReviewPeriod: "0" });
    expect(buildSetterArgs(offers, 7, { workOfferReviewPeriod: 5 })).toEqual([7n, key, 432000n]);
    expect(buildSetterArgs(offers, 7, { workOfferReviewPeriod: 0 })).toEqual([7n, key, 0n]);
    expect(() => buildSetterArgs(offers, 7, { workOfferReviewPeriod: 31 })).toThrow("workOfferReviewPeriod");
    expect(() => buildSetterArgs(offers, 7, { workOfferReviewPeriod: undefined })).toThrow("workOfferReviewPeriod");
  });

  it("does not offer the unconsumed verifier panel params but passes their current values through (SHI-300)", () => {
    const ver = PARAM_GROUPS.find((g) => g.id === "verifier")!;
    expect(ver.fields.map((f) => f.name)).toEqual(["maxPanelsPerEpoch", "useVPTWeighting", "maxWeightPerVerifier", "cooldownAfterFraud"]);
    const values = mapGroupResult(ver, [3n, 2n, 5n, true, 100n, 600n]);
    expect(values).toMatchObject({ verifierPanelSize: "3", verifierMin: "2", maxPanelsPerEpoch: "5", cooldownAfterFraud: "600" });
    const args = buildSetterArgs(ver, 7, { maxPanelsPerEpoch: 6n, useVPTWeighting: false, maxWeightPerVerifier: 100n, cooldownAfterFraud: 600n }, values);
    expect(args).toEqual([7n, 3n, 2n, 6n, false, 100n, 600n]);
  });

  it("refuses to build setter args when a preserved value is unknown", () => {
    const ver = PARAM_GROUPS.find((g) => g.id === "verifier")!;
    expect(() => buildSetterArgs(ver, 7, {}, {})).toThrow("verifierPanelSize");
  });

  it("maps object-style results and booleans", () => {
    const ver = PARAM_GROUPS.find((g) => g.id === "verifier")!;
    const values = mapGroupResult(ver, [3n, 2n, 5n, true, 100n, 600n]);
    expect(values.useVPTWeighting).toBe("true");
  });
});
