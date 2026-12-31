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
    expect(indexerNetwork({})).toEqual({ key: "base_sepolia", chainId: 84532, rpcVariable: "RPC_BASE_SEPOLIA", rpcUrl: "https://sepolia.base.org" });
    expect(indexerNetwork({ PONDER_NETWORK: "base_sepolia", RPC_BASE_SEPOLIA: "https://private.invalid" }).rpcUrl).toBe("https://private.invalid");
    expect(indexerNetwork({ PONDER_NETWORK: "base", RPC_BASE_SEPOLIA: "https://other.invalid" })).toEqual({
      key: "base",
      chainId: 8453,
      rpcVariable: "RPC_BASE", rpcUrl: "https://mainnet.base.org",
    });
    expect(indexerNetwork({ PONDER_NETWORK: "arbitrum_sepolia", RPC_ARBITRUM_SEPOLIA: "https://arb.invalid" })).toEqual({
      key: "arbitrum_sepolia",
      chainId: 421614,
      rpcVariable: "RPC_ARBITRUM_SEPOLIA", rpcUrl: "https://arb.invalid",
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
    /** Makes the pauses of the script a hundred times shorter. */
    const SHORT_PAUSES = `--import=data:text/javascript,${encodeURIComponent("const wait = setTimeout; globalThis.setTimeout = (run, ms, ...args) => wait(run, ms >= 1000 && ms <= 8000 ? ms / 100 : ms, ...args);")}`;
    const start = (env: Record<string, string>) =>
      new Promise<{ code: number; output: string }>((resolve) => {
        const script = path.join(__dirname, "../../scripts/prepare-start.js");
        execFile(process.execPath, [script], { env: { ...process.env, COMMUNITY_REGISTRY_ADDRESS: REGISTRY, COMMUNITY_REGISTRY_START_BLOCK: "1", NODE_OPTIONS: SHORT_PAUSES, ...env } }, (error, out, err) =>
          resolve({ code: error ? Number(error.code) : 0, output: out + err })
        );
      });

    /** The start script against a local node with these answers. */
    const startWith = async (answer: (method: string) => { status?: number; body: unknown } | undefined, env: Record<string, string> = {}) => {
      const asked: string[] = [];
      const server = createServer((request, response) => {
        let body = "";
        request.on("data", (chunk) => (body += chunk));
        request.on("end", () => {
          const { id, method } = JSON.parse(body);
          asked.push(method);
          const given = answer(method);
          if (!given) return void request.socket.destroy();
          response.statusCode = given.status ?? 200;
          response.end(typeof given.body === "string" ? given.body : JSON.stringify({ jsonrpc: "2.0", id, ...(given.body as object) }));
        });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const rpc = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      try {
        return { ...(await start({ PONDER_NETWORK: "arbitrum_sepolia", RPC_ARBITRUM_SEPOLIA: rpc, ...env })), asked };
      } finally {
        server.close();
      }
    };
    const onChain = (chainId: string) => (method: string) => ({ body: { result: method === "eth_chainId" ? chainId : "0x60" } });

    it("checks the registry on the chosen network", async () => {
      expect(await startWith(onChain("0x66eee"))).toEqual({ code: 0, output: "", asked: ["eth_chainId", "eth_getCode"] });
    });

    it("stops when the RPC belongs to another network", async () => {
      const { code, output, asked } = await startWith(onChain("0x14a34"));
      expect(code).toBe(1);
      expect(asked).toEqual(["eth_chainId"]); // at once
      expect(output).toMatch(/PONDER_NETWORK is "arbitrum_sepolia" \(chain 421614\), but RPC_ARBITRUM_SEPOLIA answers for chain 84532/);
    });

    it.each([
      ["refuses", () => ({ status: 429, body: "slow down" })],
      ["closes the connection", () => undefined],
      ["answers an error", () => ({ body: { error: { code: -32000, message: "no backend" } } })],
      ["answers something else", () => ({ body: "<html>" })],
    ])("does not take a node that %s for a wrong network", async (_name, answer) => {
      const { code, output, asked } = await startWith(answer);
      expect(code).toBe(1);
      expect(asked).toEqual(Array(5).fill("eth_chainId"));
      expect(output).toMatch(/RPC_ARBITRUM_SEPOLIA did not answer eth_chainId, so the network could not be checked/);
      expect(output).not.toMatch(/answers for chain/);
      expect(output).not.toContain("127.0.0.1:"); // the address can hold a key
    });

    it.each(["eth_chainId", "eth_getCode"])("goes on when the node answers %s after some failures", async (failing) => {
      let failures = 0;
      const { code, output, asked } = await startWith((method) =>
        method === failing && ++failures < 5 ? { status: 503, body: "no backend" } : onChain("0x66eee")(method)
      );
      expect({ code, output }).toEqual({ code: 0, output: "" });
      expect(asked.filter((method) => method === failing)).toHaveLength(5);
    });

    it("stops at once when the registry has no code", async () => {
      const { code, output, asked } = await startWith((method) => ({ body: { result: method === "eth_chainId" ? "0x66eee" : "0x" } }));
      expect(code).toBe(1);
      expect(output).toMatch(/COMMUNITY_REGISTRY_ADDRESS has no deployed bytecode on selected network/);
      expect(asked).toEqual(["eth_chainId", "eth_getCode"]);
    });

    it("stops with an unknown network", async () => {
      const { code, output } = await start({ PONDER_NETWORK: "polygon" });
      expect(output).toMatch(/Unknown PONDER_NETWORK "polygon"/);
      expect(code).toBe(1);
    });
  });
});
