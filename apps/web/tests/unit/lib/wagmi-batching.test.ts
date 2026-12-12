import { describe, expect, it } from "vitest";
import { createShiftConfig } from "@shift/shared";

describe("createShiftConfig (SHI-208)", () => {
  it("batches contract reads into multicall so list rows do not each cost an RPC call", () => {
    const config = createShiftConfig({ env: { RPC_BASE_SEPOLIA: "https://example.invalid" } as never });
    const client = config.getClient() as { batch?: { multicall?: unknown } };
    expect(client.batch?.multicall).toEqual({ wait: 16 });
  });
});
