import { describe, expect, it } from "vitest";
import { createShiftConfig } from "@shift/shared";

const env = { RPC_BASE_SEPOLIA: "https://example.invalid" } as never;

describe("createShiftConfig chain selection", () => {
  it("defaults to Base Sepolia only", () => {
    const config = createShiftConfig({ env });
    expect(config.chains.map((c) => c.id)).toEqual([84532]);
  });

  it("configures the network of the Manager and no other", () => {
    const config = createShiftConfig({ env, chainId: 8453 });
    expect(config.chains.map((c) => c.id)).toEqual([8453]);
  });

  it("rejects chain ids the wallet layer cannot configure", () => {
    expect(() => createShiftConfig({ env, chainId: 999999 })).toThrow(/999999/);
  });
});
