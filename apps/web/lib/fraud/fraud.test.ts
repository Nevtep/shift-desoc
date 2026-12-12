import { describe, expect, it } from "vitest";
import { encodeFunctionData } from "viem";

import { buildFraudCall, describeFraudCall, explainFraudRevert } from "./fraud";
import { FRAUD_ADMIN_CONFIG } from "../../hooks/useJury";

const A = "0x" + "a".repeat(40);
const B = "0x" + "b".repeat(40);

describe("buildFraudCall", () => {
  it("builds reportFraud(engagementId, offenders, evidenceCID) that encodes against the ABI", () => {
    const call = buildFraudCall({ engagementId: 7n, offenders: [A, B], evidenceCid: " bafyEvidence " });
    expect(call).toEqual({ functionName: "reportFraud", args: [7n, [A, B], "bafyEvidence"] });
    expect(() => encodeFunctionData({ abi: FRAUD_ADMIN_CONFIG.abi, functionName: call.functionName, args: call.args } as never)).not.toThrow();
  });

  it("requires at least one offender and an evidence CID, and valid addresses", () => {
    expect(() => buildFraudCall({ engagementId: 7n, offenders: [], evidenceCid: "c" })).toThrow(/offender/i);
    expect(() => buildFraudCall({ engagementId: 7n, offenders: [A], evidenceCid: " " })).toThrow(/evidence/i);
    expect(() => buildFraudCall({ engagementId: 7n, offenders: ["nope"], evidenceCid: "c" })).toThrow(/address/i);
  });

  it("deduplicates repeated offenders", () => {
    expect(buildFraudCall({ engagementId: 7n, offenders: [A, A.toUpperCase().replace("0X", "0x")], evidenceCid: "c" }).args[1]).toEqual([A]);
  });
});

describe("describe and explain", () => {
  it("summarises the report", () => {
    expect(describeFraudCall(buildFraudCall({ engagementId: 7n, offenders: [A, B], evidenceCid: "c" }))).toContain("engagement #7");
  });

  it("maps contract reverts", () => {
    expect(explainFraudRevert({ shortMessage: "execution reverted: No jury selection for engagement" })).toMatch(/no juror panel/i);
    expect(explainFraudRevert({ shortMessage: "execution reverted: Offender was not selected as juror" })).toMatch(/not on the juror panel/i);
    expect(explainFraudRevert({ shortMessage: "User rejected the request" })).toMatch(/cancelled/i);
  });

  it("targets VerifierManager", () => {
    expect(FRAUD_ADMIN_CONFIG.functions).toEqual(["reportFraud"]);
  });
});
