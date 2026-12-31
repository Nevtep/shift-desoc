import { describe, expect, test } from "vitest";

import { parsePage } from "../../src/economy/api-utils";

describe("parsePage", () => {
  test("uses defaults when nothing is given", () => {
    expect(parsePage(undefined, undefined)).toEqual({ limit: 50, offset: 0 });
  });

  test("accepts valid integers and clamps the limit to 1..200 and the offset to >= 0", () => {
    expect(parsePage("10", "20")).toEqual({ limit: 10, offset: 20 });
    expect(parsePage("1000", "0")).toEqual({ limit: 200, offset: 0 });
    expect(parsePage("0", "-5")).toEqual({ limit: 1, offset: 0 });
    expect(parsePage("-3", "-1")).toEqual({ limit: 1, offset: 0 });
  });

  test.each([["NaN"], ["abc"], [""], ["1.5"], ["0.2"], ["Infinity"], ["-Infinity"], ["1e30"], ["9007199254740993"]])(
    "falls back to the defaults for the invalid value %j",
    (raw) => {
      expect(parsePage(raw, raw)).toEqual({ limit: 50, offset: 0 });
    }
  );
});
