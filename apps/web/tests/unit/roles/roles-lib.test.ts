import { keccak256, stringToBytes } from "viem";
import { describe, expect, it } from "vitest";

import {
  ACCESS_ROLE_IDS,
  COMMUNITY_ROLE_HASHES,
  accessRoleLabelKey,
  assessRoleChange,
} from "../../../lib/roles/roles";

const A = "0x00000000000000000000000000000000000000a1";
const B = "0x00000000000000000000000000000000000000b2";

describe("role catalog", () => {
  it("matches the on-chain community role hashes", () => {
    expect(COMMUNITY_ROLE_HASHES.moderator).toBe(keccak256(stringToBytes("MODERATOR_ROLE")));
    expect(COMMUNITY_ROLE_HASHES.curator).toBe(keccak256(stringToBytes("CURATOR_ROLE")));
  });

  it("knows AccessManager role ids 0..17 and nothing else", () => {
    expect(ACCESS_ROLE_IDS).toContain(0);
    expect(ACCESS_ROLE_IDS).toContain(16);
    expect(accessRoleLabelKey(16)).toBe("credentialManagerApprover");
    expect(accessRoleLabelKey(99)).toBeNull();
  });
});

describe("assessRoleChange (fails closed)", () => {
  const ctx = { adminHolders: [A, B], protectedAccounts: [A] };

  it("rejects unknown access role ids and bad addresses", () => {
    expect(assessRoleChange({ source: "access", action: "grant", roleKey: "99", account: B }, ctx)).toMatchObject({ ok: false, reason: "unknownRole" });
    expect(assessRoleChange({ source: "access", action: "grant", roleKey: "3", account: "nope" }, ctx)).toMatchObject({ ok: false, reason: "invalidAccount" });
    expect(assessRoleChange({ source: "community", action: "grant", roleKey: "0x1234", account: B }, ctx)).toMatchObject({ ok: false, reason: "unknownRole" });
  });

  it("never allows granting the public role or revoking the last ADMIN", () => {
    expect(assessRoleChange({ source: "access", action: "grant", roleKey: "18446744073709551615", account: B }, ctx)).toMatchObject({ ok: false, reason: "unknownRole" });
    expect(assessRoleChange({ source: "access", action: "revoke", roleKey: "0", account: A }, { adminHolders: [A], protectedAccounts: [A] })).toMatchObject({ ok: false, reason: "lastAdmin" });
  });

  it("requires confirmation to remove ADMIN from a protected account", () => {
    expect(assessRoleChange({ source: "access", action: "revoke", roleKey: "0", account: A }, ctx)).toMatchObject({ ok: true, needsConfirmation: true });
    expect(assessRoleChange({ source: "access", action: "revoke", roleKey: "0", account: B }, ctx)).toMatchObject({ ok: true, needsConfirmation: false });
  });

  it("accepts a normal grant", () => {
    expect(assessRoleChange({ source: "access", action: "grant", roleKey: "16", account: B }, ctx)).toMatchObject({ ok: true, needsConfirmation: false });
    expect(assessRoleChange({ source: "community", action: "grant", roleKey: COMMUNITY_ROLE_HASHES.moderator, account: B }, ctx)).toMatchObject({ ok: true });
  });
});
