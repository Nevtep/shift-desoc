import { describe, expect, it } from "vitest";
import { encodeFunctionData, toHex } from "viem";

import { buildPositionCall, describePositionCall, explainPositionRevert, roleTypeIdFromLabel, validatePoints } from "./positions";
import { POSITION_MANAGER_ABI } from "../../hooks/usePositions";

const ROLE = roleTypeIdFromLabel("moderator");

describe("buildPositionCall", () => {
  const enc = (call: { functionName: string; args: readonly unknown[] }) =>
    encodeFunctionData({ abi: POSITION_MANAGER_ABI, functionName: call.functionName, args: call.args } as never);

  it("defines a position type", () => {
    const call = buildPositionCall({ kind: "define", label: "moderator", points: 25, active: true, grant: "" });
    expect(call).toEqual({ functionName: "definePositionType", args: [ROLE, 25, true, 0n] });
    expect(() => enc(call)).not.toThrow();
  });

  it("re-defines to toggle activation keeping the points", () => {
    expect(buildPositionCall({ kind: "define", label: "moderator", points: 25, active: false, grant: "2" }).args).toEqual([ROLE, 25, false, 2_000_000_000_000_000_000n]);
  });

  it("sends the membership grant in wei with the definition and rejects a bad amount", () => {
    const define = (grant: string) => buildPositionCall({ kind: "define", label: "moderator", points: 25, active: true, grant });
    expect(define("1.5").args).toEqual([ROLE, 25, true, 1_500_000_000_000_000_000n]);
    expect(define("").args).toEqual([ROLE, 25, true, 0n]);
    expect(() => define("-1")).toThrow(/non-negative/);
    expect(() => enc(define("1.5"))).not.toThrow();
  });

  it("approves an application with optional metadata bytes", () => {
    const call = buildPositionCall({ kind: "approve", appId: 4n, metadata: "welcome" });
    expect(call).toEqual({ functionName: "approveApplication", args: [4n, toHex("welcome")] });
    expect(buildPositionCall({ kind: "approve", appId: 4n, metadata: " " }).args).toEqual([4n, "0x"]);
    expect(() => enc(call)).not.toThrow();
  });

  it("closes with the CloseOutcome enum value and evidence bytes", () => {
    const call = buildPositionCall({ kind: "close", positionTokenId: 9n, outcome: "SUCCESS", evidence: "done" });
    expect(call).toEqual({ functionName: "closePosition", args: [9n, 0, toHex("done")] });
    expect(buildPositionCall({ kind: "close", positionTokenId: 9n, outcome: "NEGATIVE", evidence: "" }).args).toEqual([9n, 2, "0x"]);
    expect(() => enc(call)).not.toThrow();
  });

  it("rejects zero or oversized points and bad labels", () => {
    expect(validatePoints("0")).toBe("invalid");
    expect(validatePoints("4294967296")).toBe("invalid");
    expect(validatePoints("12")).toBeNull();
    expect(() => buildPositionCall({ kind: "define", label: "", points: 5, active: true, grant: "" })).toThrow();
    expect(() => buildPositionCall({ kind: "define", label: "ok", points: 0, active: true, grant: "" })).toThrow(/points/i);
  });
});

describe("describe and explain", () => {
  it("summarises each call", () => {
    expect(describePositionCall(buildPositionCall({ kind: "define", label: "moderator", points: 25, active: true, grant: "" }))).toContain("moderator");
    expect(describePositionCall(buildPositionCall({ kind: "approve", appId: 4n, metadata: "" }))).toContain("application #4");
    expect(describePositionCall(buildPositionCall({ kind: "close", positionTokenId: 9n, outcome: "SUCCESS", evidence: "" }))).toContain("SUCCESS");
  });

  it("maps contract errors", () => {
    expect(explainPositionRevert({ shortMessage: "execution reverted: Position already closed" })).toMatch(/already closed/i);
    expect(explainPositionRevert({ shortMessage: "execution reverted: RevenueRouter not set" })).toMatch(/revenue router/i);
    expect(explainPositionRevert({ shortMessage: "execution reverted: Application not pending" })).toMatch(/not pending/i);
    expect(explainPositionRevert({ shortMessage: "User rejected the request" })).toMatch(/cancelled/i);
  });
});
