import { describe, expect, it } from "vitest";

import { CREDENTIAL_ADMIN_CONFIG } from "../../../hooks/useCredentials";
import { resolveFunctionSelector } from "../../../lib/admin/module-call";
import { getTargetDefinition } from "../../../lib/actions/registry";

describe("credential admin wiring", () => {
  it("every admin function has a selector in the compiled CredentialManager ABI", () => {
    for (const fn of CREDENTIAL_ADMIN_CONFIG.functions) {
      expect(resolveFunctionSelector(CREDENTIAL_ADMIN_CONFIG.abi, fn)).toMatch(/^0x[0-9a-f]{8}$/);
    }
  });

  it("the governance target is the CredentialManager registry entry", () => {
    expect(getTargetDefinition(CREDENTIAL_ADMIN_CONFIG.targetId).label).toBe("CredentialManager");
  });
});
