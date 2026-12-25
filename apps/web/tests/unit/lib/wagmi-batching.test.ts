import { describe, expect, it } from "vitest";
import { createShiftConfig, resolveRpcUrl } from "@shift/shared";

describe("createShiftConfig (SHI-208)", () => {
  it("batches contract reads into multicall so list rows do not each cost an RPC call", () => {
    const config = createShiftConfig({ env: { RPC_BASE_SEPOLIA: "https://example.invalid" } as never });
    const client = config.getClient() as { batch?: { multicall?: unknown } };
    expect(client.batch?.multicall).toEqual({ wait: 16 });
  });
});

describe("resolveRpcUrl (SHI-205)", () => {
  const chainId = 84532;
  const env = { RPC_BASE_SEPOLIA: "https://private.invalid", NEXT_PUBLIC_RPC_BASE_SEPOLIA: "https://client.invalid" };
  const client = { NEXT_PUBLIC_RPC_BASE_SEPOLIA: "https://client.invalid" };
  const server = { RPC_BASE_SEPOLIA: "https://private.invalid" };

  it("browser reads use the dedicated client variable", () => {
    expect(resolveRpcUrl({ chainId, env, isBrowser: true })).toBe("https://client.invalid");
  });

  it("server rendering prefers the private key and falls back to the client one", () => {
    expect(resolveRpcUrl({ chainId, env, isBrowser: false })).toBe("https://private.invalid");
    expect(resolveRpcUrl({ chainId, env: client, isBrowser: false })).toBe("https://client.invalid");
  });

  it("without the variable of its side uses the other one, then the public endpoint of the network", () => {
    expect(resolveRpcUrl({ chainId, env: server, isBrowser: true })).toBe("https://private.invalid");
    expect(resolveRpcUrl({ chainId, env: {}, isBrowser: true })).toBe("https://sepolia.base.org");
    // The variables of one network never serve another
    expect(resolveRpcUrl({ chainId: 421614, env, isBrowser: true })).toBe("https://sepolia-rollup.arbitrum.io/rpc");
  });
});
