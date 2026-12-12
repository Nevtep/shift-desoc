import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  ACCESS_WIRING_CHECKS,
  evaluateAccessInspection,
  moduleKeyForTarget,
  type AccessReadResults
} from "../../../lib/community-overview/access-inspection";
import { accessMatrixRows, accessRoleId } from "../../../lib/deploy/access-matrix";
import type { CommunityModules } from "../../../hooks/useCommunityModules";

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const ADMIN = 0n;

function fullModules(): CommunityModules {
  const keys = new Set(ACCESS_WIRING_CHECKS.map((c) => c.targetKey));
  const modules: Record<string, `0x${string}`> = { accessManager: addr(1), timelock: addr(2) };
  let i = 10;
  for (const key of keys) modules[moduleKeyForTarget(key)] = addr(i++);
  return modules as CommunityModules;
}

function healthyReads(modules: CommunityModules): AccessReadResults {
  const functionRoles: AccessReadResults["functionRoles"] = {};
  const timelockHasRole: AccessReadResults["timelockHasRole"] = {};
  ACCESS_WIRING_CHECKS.forEach((check, index) => {
    const expected = check.role === "ADMIN" ? ADMIN : BigInt(check.role);
    functionRoles[index] = expected;
    timelockHasRole[expected.toString()] = true;
  });
  void modules;
  return { adminRole: ADMIN, functionRoles, timelockHasRole };
}

describe("access inspection", () => {
  it("is derived from the canonical access matrix registry (SHI-233)", () => {
    expect(ACCESS_WIRING_CHECKS.map((c) => `${c.targetKey}|${c.signature}|${c.role === "ADMIN" ? "ADMIN" : c.role}`)).toEqual(
      accessMatrixRows().map((r) => `${r.targetKey}|${r.signature}|${r.role === "ADMIN" ? "ADMIN" : accessRoleId(r.role)}`)
    );
    expect(ACCESS_WIRING_CHECKS.length).toBeGreaterThan(50);
  });

  it("mirrors the verify-access-wiring.mjs check list", async () => {
    const { loadAccessChecks } = await import("../../../scripts/access-matrix-checks.mjs");
    const scriptChecks = loadAccessChecks().map((c: { targetKey: string; signature: string; role: "ADMIN" | bigint }) => `${c.targetKey}|${c.signature}|${c.role}`);
    expect(ACCESS_WIRING_CHECKS.map((c) => `${c.targetKey}|${c.signature}|${c.role}`)).toEqual(scriptChecks);
    expect(readFileSync(path.resolve(__dirname, "../../../scripts/verify-access-wiring.mjs"), "utf8")).not.toMatch(/targetKey: "/);
  });

  it("passes when every selector role matches and timelock holds the roles", () => {
    const modules = fullModules();
    const result = evaluateAccessInspection(modules, healthyReads(modules));
    expect(result.overall).toBe("pass");
    expect(result.timelockAdmin).toBe("pass");
    expect(result.rows.every((r) => r.status === "pass")).toBe(true);
  });

  it("fails when a selector is bound to the wrong role", () => {
    const modules = fullModules();
    const reads = healthyReads(modules);
    reads.functionRoles[0] = 999n;
    const result = evaluateAccessInspection(modules, reads);
    expect(result.rows[0].status).toBe("fail");
    expect(result.overall).toBe("fail");
  });

  it("fails an ADMIN-gated row when the timelock lacks the admin role", () => {
    const modules = fullModules();
    const reads = healthyReads(modules);
    reads.timelockHasRole[ADMIN.toString()] = false;
    const result = evaluateAccessInspection(modules, reads);
    expect(result.timelockAdmin).toBe("fail");
    expect(result.overall).toBe("fail");
  });

  it("resolves the engagements target to the engagementsManager module", () => {
    const modules = fullModules();
    const result = evaluateAccessInspection(modules, healthyReads(modules));
    const row = result.rows.find((r) => r.targetKey === "engagements");
    expect(row?.target).toBe(modules.engagementsManager);
    expect(row?.status).toBe("pass");
  });

  it("is unavailable (never pass) when a read failed", () => {
    const modules = fullModules();
    const reads = healthyReads(modules);
    reads.functionRoles[3] = null;
    const result = evaluateAccessInspection(modules, reads);
    expect(result.rows[3].status).toBe("unavailable");
    expect(result.overall).toBe("unavailable");
  });

  it("is unavailable when the target module address is missing", () => {
    const modules = fullModules();
    delete modules.marketplace;
    const result = evaluateAccessInspection(modules, healthyReads(modules));
    const row = result.rows.find((r) => r.targetKey === "marketplace");
    expect(row?.status).toBe("unavailable");
    expect(result.overall).toBe("unavailable");
  });

  it("treats a zero-address module as missing, never verified", () => {
    const modules = fullModules();
    modules.valuableActionRegistry = "0x0000000000000000000000000000000000000000";
    const result = evaluateAccessInspection(modules, healthyReads(modules));
    const row = result.rows.find((r) => r.targetKey === "valuableActionRegistry" && r.expectedRole === "0");
    expect(row?.target).toBeNull();
    expect(row?.status).toBe("unavailable");
    expect(result.overall).toBe("unavailable");
  });

  it("is unavailable without reads or access manager, and fail beats unavailable", () => {
    expect(evaluateAccessInspection(null, null).overall).toBe("unavailable");
    const modules = fullModules();
    const reads = healthyReads(modules);
    reads.functionRoles[0] = 999n;
    reads.functionRoles[1] = null;
    expect(evaluateAccessInspection(modules, reads).overall).toBe("fail");
  });

  describe("authority mode derivation", () => {
    it("reports governance_managed when the timelock holds ADMIN", () => {
      const modules = fullModules();
      expect(evaluateAccessInspection(modules, healthyReads(modules)).authorityMode).toBe("governance_managed");
    });

    it("reports admin_managed when the timelock lacks ADMIN", () => {
      const modules = fullModules();
      const reads = healthyReads(modules);
      reads.timelockHasRole = { "0": false };
      expect(evaluateAccessInspection(modules, reads).authorityMode).toBe("admin_managed");
    });

    it("reports unavailable (never a guess) when the timelock ADMIN read failed", () => {
      const modules = fullModules();
      const reads = healthyReads(modules);
      reads.timelockHasRole = { "0": null };
      expect(evaluateAccessInspection(modules, reads).authorityMode).toBe("unavailable");
      expect(evaluateAccessInspection(modules, null).authorityMode).toBe("unavailable");
    });

    it("reports unavailable when the timelock module is unset", () => {
      const modules = { ...fullModules(), timelock: "0x0000000000000000000000000000000000000000" as const };
      expect(evaluateAccessInspection(modules, healthyReads(modules)).authorityMode).toBe("unavailable");
    });
  });
});
