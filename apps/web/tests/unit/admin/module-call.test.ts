import { describe, expect, it } from "vitest";
import cohortArtifact from "../../../abis/CohortRegistry.json" assert { type: "json" };
import type { Abi } from "viem";

import {
  parseCallDraft,
  parseFieldValue,
  parseFormValues,
  persistModuleCallDraft,
  resolveFunctionSelector,
  serializeCallDraft,
} from "../../../lib/admin/module-call";

describe("module-call helpers", () => {
  it("round-trips bigint arguments through the draft storage format", () => {
    const raw = serializeCallDraft({ targetId: "cohortRegistry", functionName: "setRevenueRouter", args: [5n, true], summary: "x" });
    const parsed = parseCallDraft(raw);
    expect(parsed?.args).toEqual([5n, true]);
    expect(parsed?.functionName).toBe("setRevenueRouter");
  });

  it("rejects malformed drafts", () => {
    expect(parseCallDraft(null)).toBeNull();
    expect(parseCallDraft("not json")).toBeNull();
    expect(parseCallDraft(JSON.stringify({ targetId: "x" }))).toBeNull();
  });

  it("persists the draft and reports storage failure", () => {
    const store = new Map<string, string>();
    const ok = persistModuleCallDraft(
      3,
      { targetId: "cohortRegistry", functionName: "setRevenueRouter", args: [1n, false], summary: "s" },
      { setItem: (k, v) => void store.set(k, v) }
    );
    expect(ok).toBe(true);
    expect(parseCallDraft(store.get("module-call-draft:3") ?? null)?.args).toEqual([1n, false]);
    const failed = persistModuleCallDraft(
      3,
      { targetId: "cohortRegistry", functionName: "x", args: [], summary: "" },
      { setItem: () => { throw new Error("quota"); } }
    );
    expect(failed).toBe(false);
  });

  it("resolves the selector of an ABI function and null for unknown ones", () => {
    const abi = cohortArtifact.abi as Abi;
    expect(resolveFunctionSelector(abi, "setRevenueRouter")).toMatch(/^0x[0-9a-f]{8}$/);
    expect(resolveFunctionSelector(abi, "nope")).toBeNull();
  });

  it("parses typed fields and rejects invalid input", () => {
    expect(parseFieldValue({ name: "a", label: "A", kind: "uint" }, " 12 ")).toBe(12n);
    expect(parseFieldValue({ name: "a", label: "A", kind: "bool" }, "true")).toBe(true);
    expect(() => parseFieldValue({ name: "a", label: "A", kind: "address" }, "0x12")).toThrow(/address/);
    expect(() => parseFieldValue({ name: "a", label: "A", kind: "bytes32" }, "0x12")).toThrow(/32 bytes/);
    expect(() => parseFieldValue({ name: "a", label: "A", kind: "number" }, "-1")).toThrow(/integer/);
    expect(parseFormValues([{ name: "k", label: "K", kind: "number", defaultValue: "3" }], {})).toEqual({ k: 3 });
  });
});
