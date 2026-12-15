import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ readAccessResults: vi.fn(), evaluateAccessInspection: vi.fn() }));
vi.mock("../../../lib/community-overview/access-reads", () => ({ readAccessResults: h.readAccessResults }));
vi.mock("../../../lib/community-overview/access-inspection", () => ({ evaluateAccessInspection: h.evaluateAccessInspection }));

import { readSelectorBindingCheck } from "../../../lib/governance-handoff/bindings";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const row = (o: Record<string, unknown>) => ({ targetKey: "treasuryAdapter", target: A(9), signature: "setTokenAllowed(address,bool)", expectedRole: "0", actualRole: "0", status: "pass", ...o });
const run = (rows: unknown[], opts = { timelockMustHoldAdmin: false }, reads: unknown = {}) => {
  h.readAccessResults.mockResolvedValue(reads);
  h.evaluateAccessInspection.mockReturnValue({ rows });
  return readSelectorBindingCheck({} as never, { accessManager: A(1), timelock: A(3) } as never, opts);
};

describe("readSelectorBindingCheck", () => {
  beforeEach(() => {
    h.readAccessResults.mockReset();
    h.evaluateAccessInspection.mockReset();
  });

  it("passes when every applicable selector is bound to its expected role", async () => {
    expect((await run([row({})])).passed).toBe(true);
  });
  it("fails on a mismatched binding (ADMIN selector bound to PUBLIC_ROLE) and names it", async () => {
    const check = await run([row({ status: "fail", actualRole: "18446744073709551615" })]);
    expect(check.passed).toBe(false);
    expect(check.failureReason).toContain("setTokenAllowed(address,bool)");
  });
  it("fails closed on an unreadable binding for a deployed module", async () => {
    const check = await run([row({ status: "unavailable", actualRole: null })]);
    expect(check.passed).toBe(false);
  });
  it("ignores modules the community does not have", async () => {
    expect((await run([row({ target: null, status: "unavailable", actualRole: null })])).passed).toBe(true);
  });
  it("ignores the timelock-ADMIN requirement before the handoff, enforces it in the final proof", async () => {
    const adminNotHeld = row({ status: "fail" }); // roles equal, timelock lacks ADMIN
    expect((await run([adminNotHeld], { timelockMustHoldAdmin: false })).passed).toBe(true);
    expect((await run([adminNotHeld], { timelockMustHoldAdmin: true })).passed).toBe(false);
  });
  it("fails closed when the reads cannot be made at all", async () => {
    h.readAccessResults.mockResolvedValue(null);
    h.evaluateAccessInspection.mockReturnValue({ rows: [] });
    const check = await readSelectorBindingCheck({} as never, { accessManager: A(1), timelock: A(3) } as never, { timelockMustHoldAdmin: false });
    expect(check.passed).toBe(false);
  });
});
