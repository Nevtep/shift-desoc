import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { ACCESS_MATRIX } from "../../../../lib/deploy/access-matrix";
import {
  buildPermissionMatrix,
  buildAbiFunctionLookup,
  canonicalizeSignature,
  accessMatrixAssignments,
  selectorFromSignature,
  validatePermissionMatrixEntries
} from "../../../../lib/actions/permission-matrix";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../../../../../../");

describe("permission-matrix", () => {
  it("canonicalizes signatures and selectors deterministically", () => {
    expect(canonicalizeSignature(" setCapBps( address , uint16 ) ")).toBe("setCapBps(address,uint16)");
    expect(selectorFromSignature("setCapBps(address,uint16)")).toBe("0xcb39331f");
  });

  it("derives the assignments from the canonical access matrix registry", () => {
    const assignments = accessMatrixAssignments(ACCESS_MATRIX.entries);
    expect(assignments.length).toBeGreaterThan(10);
    expect(assignments.some((entry) => entry.targetVariable === "treasuryAdapter")).toBe(true);
    expect(assignments.find((entry) => entry.targetVariable === "verifierPowerToken" && entry.roleExpression === "VPT_ELECTION_POWER_ROLE")).toBeDefined();
  });

  it("builds deterministic deduplicated matrix rows", () => {
    const assignments = [
    { targetVariable: "treasuryAdapter", roleExpression: "adminRole", signatures: ["setTokenAllowed(address,bool)", "setTokenAllowed(address,bool)"], sourceLine: 1 },
    { targetVariable: "treasuryAdapter", roleExpression: "adminRole", signatures: ["setCapBps(address,uint16)"], sourceLine: 2 }
];

    const matrix = buildPermissionMatrix(assignments, "apps/web/lib/deploy/access-matrix.json");
    expect(matrix.collisions).toEqual([]);
    expect(matrix.unknownTargets).toEqual([]);
    expect(matrix.entries.map((entry) => entry.signature)).toEqual([
      "setTokenAllowed(address,bool)",
      "setCapBps(address,uint16)"
    ]);
  });

  it("reports selector collisions when role/signature disagree for same target+selector", () => {
    const assignments = [
    { targetVariable: "treasuryAdapter", roleExpression: "adminRole", signatures: ["setTokenAllowed(address,bool)"], sourceLine: 1 },
    { targetVariable: "treasuryAdapter", roleExpression: "ROLES.TREASURY_ROLE", signatures: ["setTokenAllowed(address,bool)"], sourceLine: 2 }
];

    const matrix = buildPermissionMatrix(assignments, "apps/web/lib/deploy/access-matrix.json");
    expect(matrix.collisions.length).toBe(1);
    expect(matrix.collisions[0]?.reason).toBe("selector_mismatch");
  });

  it("fails closed when ABI artifact is missing", () => {
    const assignments = [
    { targetVariable: "draftsManager", roleExpression: "adminRole", signatures: ["setEscalationThreshold(uint256)"], sourceLine: 1 }
];

    const matrix = buildPermissionMatrix(assignments, "apps/web/lib/deploy/access-matrix.json");
    const failures = validatePermissionMatrixEntries(matrix.entries, () => null);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.reason).toBe("artifact_missing");
  });

  it("fails closed when signature is not found in ABI", async () => {
    const abiRaw = await readFile(path.join(ROOT, "apps/web/abis/TreasuryAdapter.json"), "utf8");
    const abiJson = JSON.parse(abiRaw) as unknown;
    const lookup = buildAbiFunctionLookup(abiJson);
    expect(lookup.signatures.has("setTokenAllowed(address,bool)")).toBe(true);

    const assignments = [
    { targetVariable: "treasuryAdapter", roleExpression: "adminRole", signatures: ["missingFunction(uint256)"], sourceLine: 1 }
];

    const matrix = buildPermissionMatrix(assignments, "apps/web/lib/deploy/access-matrix.json");
    const failures = validatePermissionMatrixEntries(matrix.entries, () => abiJson);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.reason).toBe("signature_not_found");
  });
});
