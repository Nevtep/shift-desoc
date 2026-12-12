// Hardhat view of the canonical access matrix registry (apps/web/lib/deploy/access-matrix.json, SHI-233).
// Same data the deploy wizard, the Manager access inspection and verify-access-wiring.mjs read.
import matrix from "../../apps/web/lib/deploy/access-matrix.json";

export type RoleWiringStep = {
  targetKey: string;
  /** Deployed address of the module. */
  target: string;
  /** Solidity contract name, used to resolve and validate every signature against the compiled ABI. */
  contract: string;
  roleName: string;
  role: bigint;
  signatures: string[];
};

export function accessRoleId(name: string): bigint {
  const id = (matrix.roles as Record<string, number>)[name];
  if (id === undefined) throw new Error(`Unknown access role ${name}`);
  return BigInt(id);
}

/** Ordered setTargetFunctionRole steps for a community stack; ADMIN entries resolve to the on-chain ADMIN_ROLE. */
export function roleWiringPlan(addresses: Record<string, string | undefined>, adminRole: bigint): RoleWiringStep[] {
  return matrix.entries.map((entry) => {
    const target = addresses[entry.target];
    if (!target) throw new Error(`Access matrix target ${entry.target} has no deployed address.`);
    return {
      targetKey: entry.target,
      target,
      contract: entry.contract,
      roleName: entry.role,
      role: entry.role === matrix.adminRole ? adminRole : accessRoleId(entry.role),
      signatures: entry.signatures
    };
  });
}
