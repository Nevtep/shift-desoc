import { describe, expect, test } from "vitest";

import { abiOfContract } from "../../src/discovery/abis";
import { contractModuleKeyAllowlists } from "../../src/discovery/module-key-allowlists";
import { moduleKeys } from "../../src/discovery/module-keys";

describe("the ABIs of the catch-up (SHI-359)", () => {
  test("every contract with a role that the catch-up reads has its ABI", () => {
    const read = Object.entries(contractModuleKeyAllowlists).filter(([, keys]) => !keys.every((key) => key === moduleKeys.TREASURY_VAULT));
    for (const [name] of read) expect(abiOfContract(name)?.length, name).toBeGreaterThan(0);
  });

  test("a contract without its ABI is an error, not a contract without events", () => {
    expect(() => abiOfContract("NoSuchContract")).toThrow(/NoSuchContract/);
  });
});
