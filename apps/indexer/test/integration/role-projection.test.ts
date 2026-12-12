import { describe, expect, it } from "vitest";

import { buildRoleId, reduceRole } from "../../src/roles/roles";

const alice = "0x00000000000000000000000000000000000000A1";
const base = { blockNumber: 5n, txHash: "0x1" };

describe("role projection", () => {
  it("scopes ids by community, source, role and lowercase account", () => {
    expect(buildRoleId(2, "access", "16", alice)).toBe(`2:access:16:${alice.toLowerCase()}`);
  });

  it("grant then revoke toggles activity and keeps the grant delay", () => {
    const granted = reduceRole(null, { kind: "granted", communityId: 2, source: "access", roleKey: "16", account: alice, delay: 60, ...base });
    expect(granted).toMatchObject({ active: true, delay: 60, account: alice.toLowerCase() });
    const revoked = reduceRole(granted, { kind: "revoked", communityId: 2, source: "access", roleKey: "16", account: alice, ...base, blockNumber: 9n });
    expect(revoked.active).toBe(false);
    expect(revoked.updatedAtBlock).toBe(9n);
  });

  it("a revoke for a role never seen is recorded inactive", () => {
    const revoked = reduceRole(null, { kind: "revoked", communityId: 2, source: "community", roleKey: "0xabc", account: alice, ...base });
    expect(revoked.active).toBe(false);
  });
});
