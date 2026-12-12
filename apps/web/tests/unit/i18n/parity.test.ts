import { describe, expect, it } from "vitest";

const modules = import.meta.glob("../../../lib/i18n-*.ts", { eager: true }) as Record<string, Record<string, unknown>>;

type Shape = Record<string, unknown>;

function paths(value: unknown, prefix = ""): string[] {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return Object.entries(value as Shape).flatMap(([k, v]) => paths(v, prefix ? `${prefix}.${k}` : k));
  }
  return [`${prefix}:${typeof value}`];
}

function emptyStrings(value: unknown, prefix = ""): string[] {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return Object.entries(value as Shape).flatMap(([k, v]) => emptyStrings(v, prefix ? `${prefix}.${k}` : k));
  }
  return typeof value === "string" && value.trim() === "" ? [prefix] : [];
}

const getters = Object.entries(modules).flatMap(([file, mod]) =>
  Object.entries(mod)
    .filter(([name, fn]) => /^get.*I18n$/.test(name) && typeof fn === "function")
    .map(([name, fn]) => ({ file: file.split("/").pop()!, name, fn: fn as (l: "es" | "en") => unknown }))
);

describe("i18n dictionaries: EN/ES parity", () => {
  it("discovers the dictionaries", () => {
    expect(getters.length).toBeGreaterThan(15);
  });
  for (const g of getters) {
    it(`${g.file} ${g.name}: same keys and value types in es and en`, () => {
      const es = new Set(paths(g.fn("es")));
      const en = new Set(paths(g.fn("en")));
      expect([...es].filter((p) => !en.has(p))).toEqual([]);
      expect([...en].filter((p) => !es.has(p))).toEqual([]);
    });
    it(`${g.file} ${g.name}: no empty strings`, () => {
      expect([...emptyStrings(g.fn("es")), ...emptyStrings(g.fn("en"))]).toEqual([]);
    });
  }
});

import { getI18n } from "../../../lib/i18n";

describe("main i18n dictionary: EN/ES parity", () => {
  it("has the same keys and value types in es and en", () => {
    const es = new Set(paths(getI18n("es")));
    const en = new Set(paths(getI18n("en")));
    expect([...es].filter((p) => !en.has(p))).toEqual([]);
    expect([...en].filter((p) => !es.has(p))).toEqual([]);
  });
  it("has no empty strings", () => {
    expect([...emptyStrings(getI18n("es")), ...emptyStrings(getI18n("en"))]).toEqual([]);
  });
});
