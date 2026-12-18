import { describe, expect, it } from "vitest";
import { createPublicClient, custom, encodeErrorResult, encodeFunctionData, stringToHex } from "viem";

import { APPLY_CONFIGS, buildApplyCall, buildApproveCredentialCall, explainApplyRevert, myApplications } from "./applications";
import { courseIdFromLabel } from "../credentials/credentials";

const COURSE = courseIdFromLabel("solidity-101");

describe("buildApplyCall", () => {
  it("builds applyForCredential(courseId, evidence bytes) that encodes against the ABI", () => {
    const call = buildApplyCall("credential", { optionId: COURSE, evidence: " ipfs://bafyEvidence " });
    expect(call).toEqual({ functionName: "applyForCredential", args: [COURSE, stringToHex("ipfs://bafyEvidence")] });
    expect(() => encodeFunctionData({ abi: APPLY_CONFIGS.credential.abi, functionName: call.functionName, args: call.args } as never)).not.toThrow();
  });

  it("builds applyForPosition and allows empty evidence as empty bytes", () => {
    const call = buildApplyCall("position", { optionId: COURSE, evidence: "" });
    expect(call).toEqual({ functionName: "applyForPosition", args: [COURSE, "0x"] });
    expect(() => encodeFunctionData({ abi: APPLY_CONFIGS.position.abi, functionName: call.functionName, args: call.args } as never)).not.toThrow();
  });

  it("requires a selected option", () => {
    expect(() => buildApplyCall("credential", { optionId: "", evidence: "x" })).toThrow(/choose/i);
  });
});

describe("buildApproveCredentialCall", () => {
  it("builds approveApplication(appId)", () => {
    expect(buildApproveCredentialCall("7")).toEqual({ functionName: "approveApplication", args: [7n] });
  });
  it("rejects a non-numeric app id", () => {
    expect(() => buildApproveCredentialCall("x")).toThrow(/application/i);
  });
});

describe("myApplications", () => {
  const rows = [
    { appId: "1", applicant: "0xAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaa", optionId: COURSE, status: "pending" as const },
    { appId: "2", applicant: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", optionId: COURSE, status: "pending" as const },
    { appId: "3", applicant: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", optionId: COURSE, status: "approved" as const },
  ];
  it("keeps only the wallet's rows, newest first, case-insensitively", () => {
    expect(myApplications(rows, "0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa").map((r) => r.appId)).toEqual(["3", "1"]);
  });
  it("is empty without a wallet", () => {
    expect(myApplications(rows, undefined)).toEqual([]);
  });
});

describe("explainApplyRevert", () => {
  it("maps contract reverts to readable messages", () => {
    expect(explainApplyRevert({ shortMessage: "execution reverted: Application already pending" })).toMatch(/already pending/i);
    expect(explainApplyRevert({ shortMessage: "execution reverted: Credential already issued" })).toMatch(/already hold/i);
    expect(explainApplyRevert({ shortMessage: "execution reverted: Course inactive" })).toMatch(/not open/i);
    expect(explainApplyRevert({ shortMessage: "execution reverted: Position type inactive" })).toMatch(/not open/i);
    expect(explainApplyRevert({ shortMessage: "execution reverted: Unknown roleTypeId" })).toMatch(/does not exist/i);
    expect(explainApplyRevert({ shortMessage: "User rejected the request" })).toMatch(/cancelled/i);
  });
});

describe("explainApplyRevert on the Manager's real simulation error", () => {
  // What `simulateContract` throws for `revert Errors.InvalidInput(reason)`: the reason is only in the decoded args.
  const simulate = async (reason: string): Promise<unknown> => {
    const data = encodeErrorResult({ abi: APPLY_CONFIGS.position.abi, errorName: "InvalidInput", args: [reason] });
    const client = createPublicClient({
      transport: custom({ request: async () => { throw { code: 3, message: "execution reverted", data }; } }, { retryCount: 0 })
    });
    return client
      .simulateContract({
        address: "0x0000000000000000000000000000000000000001",
        abi: APPLY_CONFIGS.position.abi,
        functionName: "applyForPosition",
        args: [COURSE, "0x"]
      })
      .then(() => null, (err: unknown) => err);
  };

  it("says a full position takes no applications", async () => {
    expect(explainApplyRevert(await simulate("Position type full"))).toBe("This position is full and is not taking applications.");
  });
});
