// Loads the canonical access matrix (apps/web/lib/deploy/access-matrix.json, SHI-233) as a flat check list.
// Shared by verify-access-wiring.mjs and its unit test; never duplicate the matrix here.
import matrix from "../lib/deploy/access-matrix.json" with { type: "json" };

export function loadAccessMatrix() {
  return matrix;
}

/** @returns {{ targetKey: string, signature: string, role: "ADMIN" | bigint }[]} */
export function loadAccessChecks() {
  const matrix = loadAccessMatrix();
  return matrix.entries.flatMap((entry) =>
    entry.signatures.map((signature) => {
      if (entry.role === matrix.adminRole) return { targetKey: entry.target, signature, role: "ADMIN" };
      const id = matrix.roles[entry.role];
      if (id === undefined) throw new Error(`Unknown access role ${entry.role}`);
      return { targetKey: entry.target, signature, role: BigInt(id) };
    })
  );
}
