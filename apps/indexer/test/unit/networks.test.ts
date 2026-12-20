import { execFile } from "node:child_process";
import { createServer } from "node:http";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import networks from "../../../../config/networks.json";
import { indexerNetwork } from "../../src/discovery/indexer-network.js";
import { validateStartupEnv } from "../../src/discovery/startup-env";

const REGISTRY = "0x1111111111111111111111111111111111111111";
const ENV = ["PONDER_NETWORK", "RPC_BASE", "RPC_BASE_SEPOLIA", "RPC_ARBITRUM_SEPOLIA", "COMMUNITY_REGISTRY_ADDRESS", "COMMUNITY_REGISTRY_START_BLOCK", "COMMUNITY_REGISTRY_CHAIN_ID", "DATABASE_URL"];

const startup = (network: string, chainId?: string) =>
  validateStartupEnv({ network, communityRegistryAddressRaw: REGISTRY, communityRegistryStartBlockRaw: "1", communityRegistryChainIdRaw: chainId });

describe("the network of the indexer (SHI-349)", () => {
  // Set to an empty value, so the .env of the machine cannot fill them in
  beforeEach(() => ENV.forEach((name) => vi.stubEnv(name, "")));
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("is Base Sepolia unless another one of the list is chosen", () => {
    expect(indexerNetwork({})).toEqual({ key: "base_sepolia", chainId: 84532, rpcUrl: "https://sepolia.base.org" });
    expect(indexerNetwork({ PONDER_NETWORK: "base_sepolia", RPC_BASE_SEPOLIA: "https://private.invalid" }).rpcUrl).toBe("https://private.invalid");
    expect(indexerNetwork({ PONDER_NETWORK: "base", RPC_BASE_SEPOLIA: "https://other.invalid" })).toEqual({
      key: "base",
      chainId: 8453,
      rpcUrl: "https://mainnet.base.org",
    });
    expect(indexerNetwork({ PONDER_NETWORK: "arbitrum_sepolia", RPC_ARBITRUM_SEPOLIA: "https://arb.invalid" })).toEqual({
      key: "arbitrum_sepolia",
      chainId: 421614,
      rpcUrl: "https://arb.invalid",
    });
  });

  it("refuses an unknown network and never falls back to Base", () => {
    expect(() => indexerNetwork({ PONDER_NETWORK: "polygon" })).toThrow(/Unknown PONDER_NETWORK "polygon".*base_sepolia.*arbitrum_one/);
    expect(() => indexerNetwork({ PONDER_NETWORK: "toString" })).toThrow(/Unknown PONDER_NETWORK/);
  });

  it("refuses a registry of another network, with the same message as before", () => {
    for (const [key, network] of Object.entries(networks.networks)) {
      expect(startup(key, String(network.id)).startBlock).toBe(1);
      expect(startup(key).startBlock).toBe(1);
      expect(() => startup(key, "5")).toThrow(`Invalid COMMUNITY_REGISTRY_CHAIN_ID for ${key} network`);
    }
  });

  it("loads the Ponder config with Arbitrum Sepolia and only variables changed", async () => {
    vi.stubEnv("PONDER_NETWORK", "arbitrum_sepolia");
    vi.stubEnv("COMMUNITY_REGISTRY_ADDRESS", REGISTRY);
    vi.stubEnv("COMMUNITY_REGISTRY_START_BLOCK", "1");
    vi.stubEnv("COMMUNITY_REGISTRY_CHAIN_ID", "421614");
    const { default: config } = await import("../../ponder.config.js");
    expect(Object.entries(config.networks).map(([key, network]: any) => [key, network.chainId])).toEqual([["arbitrum_sepolia", 421614]]);
    expect(new Set(Object.values(config.contracts).map((contract: any) => contract.network))).toEqual(new Set(["arbitrum_sepolia"]));
  });

  it("does not load the Ponder config with an unknown network", async () => {
    vi.stubEnv("PONDER_NETWORK", "polygon");
    vi.stubEnv("COMMUNITY_REGISTRY_ADDRESS", REGISTRY);
    vi.stubEnv("COMMUNITY_REGISTRY_START_BLOCK", "1");
    await expect(import("../../ponder.config.js")).rejects.toThrow(/Unknown PONDER_NETWORK "polygon"/);
  });

  describe("the start script", () => {
    const start = (env: Record<string, string>) =>
      new Promise<{ code: number; output: string }>((resolve) => {
        const script = path.join(__dirname, "../../scripts/prepare-start.js");
        execFile(process.execPath, [script], { env: { ...process.env, COMMUNITY_REGISTRY_ADDRESS: REGISTRY, COMMUNITY_REGISTRY_START_BLOCK: "1", ...env } }, (error, out, err) =>
          resolve({ code: error ? Number(error.code) : 0, output: out + err })
        );
      });

    it("checks the registry on the chosen network", async () => {
      const server = createServer((request, response) => {
        let body = "";
        request.on("data", (chunk) => (body += chunk));
        request.on("end", () => {
          response.end(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(body).id, result: "0x60" }));
        });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const env = { PONDER_NETWORK: "arbitrum_sepolia", RPC_ARBITRUM_SEPOLIA: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
      try {
        expect(await start(env)).toEqual({ code: 0, output: "" });
      } finally {
        server.close();
      }
    });

    it("stops with an unknown network", async () => {
      const { code, output } = await start({ PONDER_NETWORK: "polygon" });
      expect(output).toMatch(/Unknown PONDER_NETWORK "polygon"/);
      expect(code).toBe(1);
    });
  });
});
