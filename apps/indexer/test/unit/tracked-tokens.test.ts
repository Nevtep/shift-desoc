import { describe, expect, test } from "vitest";

import { TRACKED_TOKENS_PLACEHOLDER, parseTrackedTokens } from "../../src/economy/tracked-tokens";

const A = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const B = "0x0000000000000000000000000000000000000abc";

describe("parseTrackedTokens", () => {
  test("empty or unset gives the inert placeholder so the contract stays registered", () => {
    expect(parseTrackedTokens(undefined)).toEqual([TRACKED_TOKENS_PLACEHOLDER]);
    expect(parseTrackedTokens("  ")).toEqual([TRACKED_TOKENS_PLACEHOLDER]);
  });

  test("lowercases, trims and dedupes a comma separated list", () => {
    expect(parseTrackedTokens(` ${A}, ${B} ,${A.toLowerCase()}`)).toEqual([A.toLowerCase(), B]);
  });

  test("a malformed address fails startup loudly", () => {
    expect(() => parseTrackedTokens(`${A},0x123`)).toThrow(/TREASURY_TRACKED_TOKENS/);
  });
});
