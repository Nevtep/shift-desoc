import matrixJson from "./access-matrix.json";

/**
 * Typed view over access-matrix.json, the single source of truth for the
 * "restricted function -> AccessManager role" matrix (SHI-233). Every consumer
 * (deploy wizard, access inspection, verification scripts, Hardhat deploy,
 * draft-composer allowlist) reads it from here or from the JSON directly.
 */
export type AccessRoleName = keyof typeof matrixJson.roles;

export type AccessMatrixEntry = {
  /** CommunityModules-style key of the deployed module (e.g. "valuableActionRegistry"). */
  target: string;
  /** Solidity contract name; selects the ABI the signatures are validated against. */
  contract: string;
  /** "ADMIN" (AccessManager ADMIN_ROLE, held by the timelock after handoff) or a name from `roles`. */
  role: "ADMIN" | AccessRoleName;
  signatures: string[];
};

export type AccessUnwiredEntry = { target: string; contract: string; signature: string; reason: string };

export const ACCESS_MATRIX = matrixJson as unknown as {
  roles: Record<AccessRoleName, number>;
  entries: AccessMatrixEntry[];
  moduleRoleHolders: Array<{ role: AccessRoleName; holder: string; who: string }>;
  unwired: AccessUnwiredEntry[];
};

/** The module that must hold each role, with no delay; the deploy scripts check the same list. */
export const MODULE_ROLE_HOLDERS = ACCESS_MATRIX.moduleRoleHolders;

export type AccessMatrixRow = { targetKey: string; contract: string; signature: string; role: "ADMIN" | AccessRoleName };

/** Numeric id of a non-ADMIN role; ADMIN is resolved on chain (AccessManager.ADMIN_ROLE). */
export function accessRoleId(role: string): bigint {
  const id = (ACCESS_MATRIX.roles as Record<string, number>)[role];
  if (id === undefined) throw new Error(`Unknown access role ${role}`);
  return BigInt(id);
}

/** One row per (target, signature), in registry order. */
export function accessMatrixRows(): AccessMatrixRow[] {
  return ACCESS_MATRIX.entries.flatMap((entry) =>
    entry.signatures.map((signature) => ({ targetKey: entry.target, contract: entry.contract, signature, role: entry.role }))
  );
}
