import { describe, expect, it } from "vitest";
import { createShiftConfig } from "@shift/shared";

describe("createShiftConfig (SHI-208)", () => {
  it("batches contract reads into multicall so list rows do not each cost an RPC call", () => {
    const config = createShiftConfig({ env: { RPC_BASE_SEPOLIA: "https://example.invalid" } as never });
    const client = config.getClient() as { batch?: { multicall?: unknown } };
    expect(client.batch?.multicall).toEqual({ wait: 16 });
  });
});

import { resolveBaseSepoliaRpcUrl } from "../../../../../packages/shared/src/wagmi";

describe("resolveBaseSepoliaRpcUrl (SHI-205)", () => {
  const env = { RPC_BASE_SEPOLIA: "https://private.invalid", NEXT_PUBLIC_RPC_BASE_SEPOLIA: "https://client.invalid" } as never;

  it("browser reads use the dedicated client variable", () => {
    expect(resolveBaseSepoliaRpcUrl({ env, isBrowser: true })).toBe("https://client.invalid");
  });

  it("server rendering prefers the private key and falls back to the client one", () => {
    expect(resolveBaseSepoliaRpcUrl({ env, isBrowser: false })).toBe("https://private.invalid");
    expect(resolveBaseSepoliaRpcUrl({ env: { NEXT_PUBLIC_RPC_BASE_SEPOLIA: "https://client.invalid" } as never, isBrowser: false })).toBe("https://client.invalid");
  });

  it("browser without the client variable keeps the previous behaviour, then the public endpoint", () => {
    expect(resolveBaseSepoliaRpcUrl({ env: { RPC_BASE_SEPOLIA: "https://private.invalid" } as never, isBrowser: true })).toBe("https://private.invalid");
    expect(resolveBaseSepoliaRpcUrl({ env: {} as never, isBrowser: true, fallback: "https://sepolia.base.org" })).toBe("https://sepolia.base.org");
  });
});
