import { expect, test } from "vitest";

import { parsePersonFilters } from "../../src/engagements/person-filter";

const A = "0x00000000000000000000000000000000000000AA";

test("person filters are optional and additive", () => {
  expect(parsePersonFilters({})).toEqual({ ok: true, pendingReview: false });
});

test("addresses are validated and lowercased", () => {
  expect(parsePersonFilters({ participant: A })).toMatchObject({ ok: true, participant: A.toLowerCase() });
  expect(parsePersonFilters({ juror: "0x123" })).toEqual({ ok: false, error: "invalid juror address" });
  expect(parsePersonFilters({ participant: "nope" })).toEqual({ ok: false, error: "invalid participant address" });
});

test("pendingReview requires a juror and a boolean", () => {
  expect(parsePersonFilters({ pendingReview: "true" })).toEqual({ ok: false, error: "pendingReview requires juror" });
  expect(parsePersonFilters({ juror: A, pendingReview: "maybe" })).toEqual({ ok: false, error: "pendingReview must be true or false" });
  expect(parsePersonFilters({ juror: A, pendingReview: "true" })).toMatchObject({ ok: true, juror: A.toLowerCase(), pendingReview: true });
});

test("status is validated case-insensitively", () => {
  expect(parsePersonFilters({ status: "pending" })).toMatchObject({ ok: true, status: "PENDING" });
  expect(parsePersonFilters({ status: "weird" })).toEqual({ ok: false, error: "invalid status" });
});
