import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { ACCESS_MATRIX, accessMatrixRows, accessRoleId } from "../../../../lib/deploy/access-matrix";
import { listCrucialFlowsCatalog, listGuidedTemplates } from "../../../../lib/actions/guided-templates";
import { Roles } from "../../../../../../scripts/roles";

const ROOT = path.resolve(__dirname, "../../../../../../");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
const snapshot = JSON.parse(read("apps/web/tests/unit/fixtures/access-matrix-before.json")) as Record<string, string[]>;
// Freeze gate (2026-12-14): the exact, reviewed delta between the SHI-233 snapshot and the matrix after the A1/A2/A3 and
// Safe contracts merged (new restricted selectors, pause/unpause per module, changed signatures). Equality stays exact.
const freezeDelta = JSON.parse(read("apps/web/tests/unit/fixtures/access-matrix-freeze-delta.json")) as { added: string[]; removed: string[] };
const FREEZE_REMOVED = new Set(freezeDelta.removed);

type AbiItem = { type: string; name?: string; inputs?: AbiParam[] };
type AbiParam = { type: string; components?: AbiParam[] };
const typeOf = (p: AbiParam): string => (p.type.startsWith("tuple") ? `(${(p.components ?? []).map(typeOf).join(",")})${p.type.slice(5)}` : p.type);
const signaturesOf = (contract: string) =>
  new Map(
    (JSON.parse(read(`apps/web/lib/deploy/bundled-contracts/${contract}.json`)).abi as AbiItem[])
      .filter((i) => i.type === "function")
      .map((i) => [`${i.name}(${(i.inputs ?? []).map(typeOf).join(",")})`, i.name as string])
  );

// SHI-238: members call proposeValuableAction directly (no longer restricted); the authority path and the
// governance reject are the new restricted functions. The "before" snapshots predate this change.
const VA_PARAMS = "(uint32,uint32,uint32,uint8,bytes32,uint32,uint8,bytes32,uint32,uint32,uint32,uint32,uint32,uint32,uint32,uint32,uint256,address,string,string,bytes32[],uint64,uint64)";
const SHI_238_REMOVED = `valuableActionRegistry|proposeValuableAction(${VA_PARAMS},bytes32)|ADMIN`;
// The struct lost its unused timing fields and the community-token reward since the snapshot was taken.
const VA_PARAMS_NOW = "(uint32,uint8,bytes32,uint32,uint8,bytes32,uint32,uint32,uint32,uint32,uint32,uint32,uint32,uint32,uint256,address,string,string,bytes32[])";
const SHI_238_ADDED = [
  `valuableActionRegistry|proposeValuableActionByAuthority(${VA_PARAMS_NOW},bytes32)|ADMIN`,
  "valuableActionRegistry|rejectPendingValuableAction(uint256)|ADMIN"
];
const withShi238 = (rows: string[]) =>
  new Set([...rows.filter((r) => r !== SHI_238_REMOVED && !FREEZE_REMOVED.has(r)), ...SHI_238_ADDED, ...freezeDelta.added]);

const rowKey = (r: { targetKey: string; signature: string; role: string }) => `${r.targetKey}|${r.signature}|${r.role}`;
const matrixSet = () => new Set(accessMatrixRows().map(rowKey));

// SHI-233 drift fixes: selectors that only the Hardhat script wired (the wizard executor lacked them).
const HARDHAT_ONLY_ADDED = [
  "housingManager|setParamController(address)|ADMIN",
  "verifierManager|selectJurorsExcluding(uint256,uint256,uint256,bool,address[])|VERIFIER_MANAGER_CALLER_ROLE"
];

/** Abstract contracts of `contracts/modules` that a contract inherits. */
const abstractBases = (src: string): string[] =>
  (/\bcontract\s+\w+\s+is\s+([^{]+)\{/.exec(src)?.[1] ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => /^\w+$/.test(name) && existsSync(path.join(ROOT, `contracts/modules/${name}.sol`)) && read(`contracts/modules/${name}.sol`).includes(`abstract contract ${name}`));

describe("access matrix registry", () => {
  it("keeps the wizard executor's effective matrix and only adds the Hardhat-only selectors", () => {
    const expected = withShi238([...snapshot.executor, ...HARDHAT_ONLY_ADDED]);
    expect(matrixSet()).toEqual(expected);
  });

  it("equals the Hardhat deploy script's effective matrix", () => {
    expect(matrixSet()).toEqual(withShi238(snapshot.hardhat));
  });

  it("is a superset of the verification script and access inspection sets, except their stale signatures", () => {
    const stale = (r: string) => /^valuableActionRegistry\|(proposeValuableAction|update)\(/.test(r) || FREEZE_REMOVED.has(r);
    for (const r of [...snapshot.verifyScript, ...snapshot.accessInspection].filter((x) => !stale(x))) {
      expect(matrixSet().has(r)).toBe(true);
    }
  });

  it("no longer restricts proposeValuableAction (members propose) and restricts the authority and reject paths", () => {
    const rows = matrixSet();
    expect([...rows].some((r) => r.startsWith("valuableActionRegistry|proposeValuableAction("))).toBe(false);
    for (const row of SHI_238_ADDED) expect(rows.has(row)).toBe(true);
  });

  it("has no duplicate (target, signature) and no ambiguous role", () => {
    const keys = accessMatrixRows().map((r) => `${r.targetKey}|${r.signature}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("only references defined roles and ids equal scripts/roles.ts", () => {
    for (const r of accessMatrixRows()) {
      if (r.role !== "ADMIN") expect(() => accessRoleId(r.role)).not.toThrow();
    }
    for (const [name, id] of Object.entries(Roles)) {
      if (name in ACCESS_MATRIX.roles) expect(BigInt(ACCESS_MATRIX.roles[name as keyof typeof ACCESS_MATRIX.roles])).toBe(id);
    }
    expect(accessRoleId("VPT_ELECTION_POWER_ROLE")).toBe(1001n);
  });

  it("every entry exists in the bundled compiled ABI of its contract", () => {
    for (const e of ACCESS_MATRIX.entries) {
      const abi = signaturesOf(e.contract);
      for (const sig of e.signatures) expect(abi.has(sig), `${e.contract}.${sig}`).toBe(true);
    }
  });

  it("every restricted external function of the wired contracts is in the matrix or explicitly unwired", () => {
    const contracts = new Map<string, string>();
    for (const e of ACCESS_MATRIX.entries) contracts.set(e.contract, e.target);
    for (const u of ACCESS_MATRIX.unwired) contracts.set(u.contract, u.target);
    const wired = new Set(accessMatrixRows().map((r) => `${r.targetKey}|${r.signature}`));
    const unwired = ACCESS_MATRIX.unwired;
    const missing: string[] = [];
    for (const [contract, target] of contracts) {
      const dir = ["MembershipTokenERC20Votes", "VerifierPowerToken1155"].includes(contract) ? "tokens" : "modules";
      const own = read(`contracts/${dir}/${contract}.sol`);
      const src = [own, ...abstractBases(own).map((base) => read(`contracts/modules/${base}.sol`))].join("\n");
      const restricted = new Set(
        [...src.matchAll(/function\s+(\w+)\s*\(([^)]*(?:\([^)]*\)[^)]*)*)\)([^{;]*)[{;]/g)]
          .filter((m) => /\brestricted\b/.test(m[3]))
          .map((m) => m[1])
      );
      for (const [sig, name] of signaturesOf(contract)) {
        if (!restricted.has(name)) continue;
        const isWired = wired.has(`${target}|${sig}`);
        const isUnwired = unwired.some((u) => u.target === target && (u.signature === "*" || u.signature === sig));
        if (!isWired && !isUnwired) missing.push(`${contract}.${sig}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("every explicit unwired signature still exists on its contract", () => {
    const stale = ACCESS_MATRIX.unwired
      .filter((u) => u.signature !== "*")
      .filter((u) => !signaturesOf(u.contract).has(u.signature))
      .map((u) => `${u.contract}.${u.signature}`);
    expect(stale).toEqual([]);
  });

  it("unwired entries never overlap the wired matrix", () => {
    const wired = new Set(accessMatrixRows().map((r) => `${r.targetKey}|${r.signature}`));
    for (const u of ACCESS_MATRIX.unwired) expect(wired.has(`${u.target}|${u.signature}`)).toBe(false);
  });

  it("the committed draft-composer allowlist carries every ADMIN-role signature of the matrix", () => {
    const profile = JSON.parse(read("apps/web/lib/actions/allowlists/base-sepolia-v1.json")) as {
      targets: { targetId: string; signatures: string[] }[];
    };
    const allowed = new Map(profile.targets.map((t) => [t.targetId, new Set(t.signatures)]));
    const admin = new Map<string, Set<string>>();
    for (const r of accessMatrixRows().filter((x) => x.role === "ADMIN")) {
      admin.set(r.targetKey, (admin.get(r.targetKey) ?? new Set()).add(r.signature));
    }
    for (const [target, sigs] of admin) expect(allowed.get(target), target).toEqual(sigs);
  });

  it("every guided template and crucial flow targets an ADMIN-role function of the matrix", () => {
    const admin = new Set(accessMatrixRows().filter((r) => r.role === "ADMIN").map((r) => `${r.targetKey}|${r.signature}`));
    for (const t of listGuidedTemplates()) expect(admin.has(`${t.targetId}|${t.signature}`), t.id).toBe(true);
    const matrixTargets = new Set(ACCESS_MATRIX.entries.map((e) => e.target));
    // paramController / communityRegistry flows are governed outside the AccessManager matrix.
    for (const f of listCrucialFlowsCatalog().filter((x) => matrixTargets.has(x.targetKey))) expect(admin.has(`${f.targetKey}|${f.signature}`), f.flowId).toBe(true);
  });

  it("no consumer keeps a hand-copied signature list", () => {
    const consumers = [
      "apps/web/lib/deploy/factory-step-executor.ts",
      "apps/web/lib/community-overview/access-inspection.ts",
      "apps/web/scripts/verify-access-wiring.mjs",
      "scripts/hardhat/community-deploy-lib.ts"
    ];
    for (const file of consumers) {
      // Direct ethers calls such as contract["fn(args)"](...) are method invocations, not matrix copies.
      const src = read(file).replace(/\["[^"]+"\]\(/g, "[]( ");
      for (const row of accessMatrixRows()) expect(src.includes(`"${row.signature}"`), `${file} copies ${row.signature}`).toBe(false);
    }
  });

  it("every contract using the restricted modifier is a registry module or unwired", () => {
    const known = new Set([...ACCESS_MATRIX.entries.map((e) => e.contract), ...ACCESS_MATRIX.unwired.map((u) => u.contract)]);
    // The restricted functions of an abstract base are checked through the module that inherits it
    for (const e of ACCESS_MATRIX.entries.filter((e) => existsSync(path.join(ROOT, `contracts/modules/${e.contract}.sol`)))) {
      for (const base of abstractBases(read(`contracts/modules/${e.contract}.sol`))) known.add(base);
    }
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const d of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${d.name}`;
        if (d.isDirectory()) walk(rel);
        else if (d.name.endsWith(".sol") && /\)[^{;]*\brestricted\b[^{;]*[{;]/.test(read(rel))) found.push(d.name.replace(".sol", ""));
      }
    };
    walk("contracts");
    expect(found.filter((c) => !known.has(c))).toEqual([]);
  });
});
