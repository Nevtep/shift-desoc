import { describe, expect, it } from "vitest";
import { createShiftConfig } from "@shift/shared";

const env = { RPC_BASE_SEPOLIA: "https://example.invalid" } as never;

describe("createShiftConfig chain selection", () => {
  it("defaults to Base Sepolia only", () => {
    const config = createShiftConfig({ env });
    expect(config.chains.map((c) => c.id)).toEqual([84532]);
  });

  it("configures every chain id handed in from the chain registry", () => {
    const config = createShiftConfig({ env, chainIds: [84532, 8453] });
    expect(config.chains.map((c) => c.id)).toEqual([84532, 8453]);
  });

  it("rejects chain ids the wallet layer cannot configure", () => {
    expect(() => createShiftConfig({ env, chainIds: [999999] })).toThrow(/999999/);
  });
});
