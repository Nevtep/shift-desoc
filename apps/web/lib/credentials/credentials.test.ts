import { describe, expect, it } from "vitest";
import { decodeFunctionData, encodeFunctionData } from "viem";

import { CREDENTIAL_MANAGER_ABI } from "../../hooks/useMembers";
import { buildCredentialCall, courseIdFromLabel, courseLabel, explainCredentialRevert, validateCourseLabel } from "./credentials";

const A = "0x" + "a".repeat(40);
const V = "0x" + "b".repeat(40);

describe("course ids", () => {
  it("round-trips a text label through bytes32", () => {
    const id = courseIdFromLabel("solidity-101");
    expect(id).toMatch(/^0x[0-9a-f]{64}$/);
    expect(courseLabel(id)).toBe("solidity-101");
  });

  it("shows a raw hex id when the course is not printable text", () => {
    const raw = "0x" + "ff".repeat(32);
    expect(courseLabel(raw)).toBe(raw);
  });

  it("rejects empty, long and non-ascii labels", () => {
    expect(validateCourseLabel("")).toBe("required");
    expect(validateCourseLabel("x".repeat(32))).toBe("too_long");
    expect(validateCourseLabel("curso ñ")).toBe("invalid");
    expect(validateCourseLabel("ok-course")).toBeNull();
  });
});

describe("buildCredentialCall", () => {
  const course = courseIdFromLabel("solidity-101");
  const roundTrip = (call: { functionName: string; args: readonly unknown[] }) =>
    decodeFunctionData({ abi: CREDENTIAL_MANAGER_ABI, data: encode(call) });
  const encode = (call: { functionName: string; args: readonly unknown[] }) =>
    encodeFunctionData({ abi: CREDENTIAL_MANAGER_ABI, functionName: call.functionName, args: call.args });

  it("grants a credential", () => {
    const call = buildCredentialCall({ kind: "grant", courseId: course, applicant: A });
    expect(call).toEqual({ functionName: "grantCredential", args: [course, A] });
    expect(roundTrip(call).functionName).toBe("grantCredential");
  });

  it("revokes with the reason as bytes and requires one", () => {
    const call = buildCredentialCall({ kind: "revoke", tokenId: 9n, courseId: course, reason: "left the guild" });
    expect(call.functionName).toBe("revokeCredential");
    expect(call.args[0]).toBe(9n);
    expect(String(call.args[2])).toMatch(/^0x[0-9a-f]+$/);
    expect(roundTrip(call).functionName).toBe("revokeCredential");
    expect(() => buildCredentialCall({ kind: "revoke", tokenId: 9n, courseId: course, reason: "  " })).toThrow(/reason/i);
  });

  it("defines a course and toggles activation", () => {
    expect(buildCredentialCall({ kind: "defineCourse", label: "solidity-101", verifier: V, active: true })).toEqual({
      functionName: "defineCourse",
      args: [course, V, true]
    });
    expect(buildCredentialCall({ kind: "setActive", courseId: course, active: false })).toEqual({
      functionName: "setCourseActive",
      args: [course, false]
    });
  });

  it("rejects invalid addresses", () => {
    expect(() => buildCredentialCall({ kind: "grant", courseId: course, applicant: "nope" })).toThrow(/address/i);
  });
});

describe("explainCredentialRevert", () => {
  it("maps known contract messages", () => {
    expect(explainCredentialRevert({ shortMessage: "execution reverted: Credential already issued" })).toMatch(/already holds/i);
    expect(explainCredentialRevert({ shortMessage: "execution reverted: Course inactive" })).toMatch(/inactive/i);
    expect(explainCredentialRevert({ shortMessage: "User rejected the request" })).toMatch(/cancelled/i);
    expect(explainCredentialRevert(new Error("AccessManagedUnauthorized"))).toMatch(/not authorized/i);
  });
});
