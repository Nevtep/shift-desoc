import { describe, expect, it } from "vitest";

import { verifierElectionSelector } from "../../../hooks/useVerifierAdmin";
import { buildVerifierCall } from "../../../lib/verifiers/admin";

describe("verifier admin wiring", () => {
  it("resolves a selector from the compiled VerifierElection ABI for every admin function", () => {
    for (const fn of ["setVerifierSet", "adjustVerifierPower", "banVerifiers", "unbanVerifier"] as const) {
      expect(verifierElectionSelector(fn)).toMatch(/^0x[0-9a-f]{8}$/);
    }
  });

  it("builds calls whose function names exist in the ABI", () => {
    const call = buildVerifierCall({ kind: "revoke", address: "0x" + "a".repeat(40), reason: "r" });
    expect(verifierElectionSelector(call.functionName)).not.toBeNull();
  });
});
