import { getAddress } from "viem";
import { describe, expect, it } from "vitest";

import { readEmergencyAuthority } from "../../../hooks/useTreasuryEmergencyAuthority";

const AM = getAddress("0x00000000000000000000000000000000000000e0");
const GUARD = getAddress("0x00000000000000000000000000000000000000a3");
const GUARDIAN = getAddress("0x00000000000000000000000000000000000000b1");
const ADMIN = getAddress("0x00000000000000000000000000000000000000b2");

/** AccessManager where the wallet holds only the role ids in `roles`; canCall on the guard's pause() is NOT wired (as in access-matrix.json). */
function client(wallet: Address, roles: bigint[]) {
  const calls: string[] = [];
  return {
    calls,
    async readContract({ functionName, args }: { functionName: string; args?: readonly unknown[] }) {
      calls.push(functionName);
      if (functionName === "ADMIN_ROLE") return 0n;
      if (functionName === "hasRole") return [roles.includes(args?.[0] as bigint) && args?.[1] === wallet, 0];
      if (functionName === "canCall") return [false, 0];
      throw new Error(`unexpected ${functionName}`);
    },
  };
}
type Address = `0x${string}`;

describe("readEmergencyAuthority", () => {
  it("a TREASURY_GUARDIAN_ROLE (18) wallet can pause even though pause() has no AccessManager function role", async () => {
    const out = await readEmergencyAuthority(client(GUARDIAN, [18n]) as never, { accessManager: AM, guard: GUARD, wallet: GUARDIAN });
    expect(out).toEqual({ canPause: true, isAdmin: false });
  });
  it("an ADMIN wallet is admin and does not need the guardian role", async () => {
    const out = await readEmergencyAuthority(client(ADMIN, [0n]) as never, { accessManager: AM, guard: GUARD, wallet: ADMIN });
    expect(out.isAdmin).toBe(true);
  });
  it("a plain member cannot pause", async () => {
    const out = await readEmergencyAuthority(client(GUARDIAN, []) as never, { accessManager: AM, guard: GUARD, wallet: GUARDIAN });
    expect(out).toEqual({ canPause: false, isAdmin: false });
  });
});
