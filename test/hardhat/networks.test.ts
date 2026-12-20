import { expect } from "chai";
import { execFile } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { ethers } from "ethers";
import hre from "hardhat";
import list from "../../config/networks.json";
import { assertStrictStagingMode } from "../../scripts/hardhat/community-deploy-lib";
import { accountsEverGranted } from "../../scripts/hardhat/access-verification";
import { assertBaseFeeUnderCap, feeCaps, highestTxOverrides, networkByChainId, networkByKey, rpcDelayMs, txOverridesFromEnv } from "../../scripts/hardhat/network-settings";
import { loadSafeConstants } from "../../scripts/hardhat/safe-provisioning";

const ROOT = path.resolve(__dirname, "../..");
const gwei = (value: string) => ethers.parseUnits(value, "gwei");

/** A node of another chain that answers reads and counts what is sent to it. */
async function fakeNode(chainId: number, code: (address: string) => string) {
  const sent: string[] = [];
  const answers: Record<string, (params: any[]) => unknown> = {
    eth_chainId: () => ethers.toQuantity(chainId),
    net_version: () => String(chainId),
    eth_blockNumber: () => "0x10",
    eth_getCode: ([address]) => code(address),
    eth_getBalance: () => "0x0",
    eth_getTransactionCount: () => "0x0",
  };
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const { id, method, params } = JSON.parse(body);
      if (/^eth_send/.test(method)) sent.push(method);
      const answer = answers[method];
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(answer ? { jsonrpc: "2.0", id, result: answer(params) } : { jsonrpc: "2.0", id, error: { code: -32601, message: method } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as any).port}`, sent, close: () => server.close() };
}

function runScript(network: string, script: string, env: Record<string, string>): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [require.resolve("hardhat/internal/cli/bootstrap"), "run", "--no-compile", script, "--network", network],
      { cwd: ROOT, env: { ...process.env, HARDHAT_NETWORK: "", PRIVATE_KEY: ethers.Wallet.createRandom().privateKey, ...env } },
      (error, stdout, stderr) => resolve({ code: error ? Number(error.code) : 0, output: stdout + stderr }),
    );
  });
}

describe("networks (SHI-349)", function () {
  this.timeout(180_000);

  describe("the list", function () {
    it("gives Hardhat every network the scripts could use, and the two of Arbitrum", function () {
      const networks = hre.config.networks as Record<string, any>;
      for (const [key, network] of Object.entries(list.networks)) {
        // Ethereum was never a network of the scripts
        if (key === "ethereum") expect(networks[key]).to.equal(undefined);
        else expect(networks[key].chainId).to.equal(network.id);
      }
      expect(list.default).to.equal("base_sepolia");
    });

    it("refuses an unknown network by name and by id", function () {
      expect(networkByKey("arbitrum_sepolia").id).to.equal(421614);
      expect(networkByChainId(42161).key).to.equal("arbitrum_one");
      expect(() => networkByKey("polygon")).to.throw(/Unknown network "polygon".*base_sepolia.*arbitrum_one/);
      expect(() => networkByChainId(137)).to.throw(/Unknown network id 137/);
    });

    it("has the Safe contracts of every network with a wrapper, as Safe publishes them", function () {
      for (const network of Object.values(list.networks)) {
        if (!network.juryVrf) continue;
        const safe = loadSafeConstants(network.id);
        for (const [file, address, hash] of [
          ["safe_l2", safe.safeL2, safe.codeHashes.safeL2],
          ["safe_proxy_factory", safe.safeProxyFactory, safe.codeHashes.safeProxyFactory],
          ["token_callback_handler", safe.fallbackHandler, safe.codeHashes.fallbackHandler],
        ]) {
          const published = require(`@safe-global/safe-deployments/dist/assets/v1.5.0/${file}.json`);
          expect(published.deployments.canonical).to.deep.include({ address, codeHash: hash });
          // Safe does not list Arbitrum Sepolia: the deploy reads the code there before it starts
          if (network.id !== 421614) expect(published.networkAddresses[String(network.id)]).to.equal("canonical");
        }
      }
    });
  });

  describe("fees", function () {
    const env = (maxFee?: string, priority?: string) => ({ MAX_FEE_PER_GAS_GWEI: maxFee, MAX_PRIORITY_FEE_PER_GAS_GWEI: priority });

    it("keeps Base Sepolia as it was", function () {
      expect(txOverridesFromEnv("base_sepolia", env())).to.deep.equal({});
      expect(txOverridesFromEnv("base_sepolia", env("0.1", "0.02"))).to.deep.equal({
        maxFeePerGas: gwei("0.1"),
        maxPriorityFeePerGas: gwei("0.02"),
      });
      const refusal = "Refusing high gas config on base_sepolia. maxFeePerGas<=0.1 gwei and maxPriorityFeePerGas<=0.02 gwei required.";
      expect(() => txOverridesFromEnv("base_sepolia", env("0.11"))).to.throw(refusal);
      expect(() => txOverridesFromEnv("base_sepolia", env(undefined, "0.03"))).to.throw(refusal);
      expect(rpcDelayMs("base_sepolia", {})).to.equal(1000);
      expect(rpcDelayMs("hardhat", {})).to.equal(0);
      expect(rpcDelayMs("base_sepolia", { RPC_OPERATION_DELAY_MS: "5" })).to.equal(5);
      expect(txOverridesFromEnv("hardhat", env("50"))).to.deep.equal({ maxFeePerGas: gwei("50") });
    });

    it("limits Arbitrum, which ignores the tip", function () {
      for (const network of ["arbitrum_sepolia", "arbitrum_one"]) {
        expect(txOverridesFromEnv(network, env())).to.deep.equal({ maxFeePerGas: gwei("0.1"), maxPriorityFeePerGas: 0n });
        expect(txOverridesFromEnv(network, env("0.05"))).to.deep.equal({ maxFeePerGas: gwei("0.05"), maxPriorityFeePerGas: 0n });
        expect(() => txOverridesFromEnv(network, env("0.2"))).to.throw(/Refusing high gas config on arbitrum/);
        expect(() => txOverridesFromEnv(network, env("0.05", "0.01"))).to.throw(/maxPriorityFeePerGas<=0 gwei/);
      }
    });

    it("refuses to send where the list has no limit, or the network costs more than the limit", function () {
      expect(() => txOverridesFromEnv("sepolia", env())).to.throw(/no fee limits for sepolia/);
      expect(() => assertBaseFeeUnderCap("arbitrum_sepolia", gwei("0.11"))).to.throw(/base fee of arbitrum_sepolia/);
      expect(() => assertBaseFeeUnderCap("arbitrum_sepolia", gwei("0.02"))).not.to.throw();
      expect(() => assertBaseFeeUnderCap("hardhat", gwei("5"))).not.to.throw();
    });
  });

  it("deploys only on test networks with fee limits", function () {
    for (const network of ["hardhat", "base_sepolia", "arbitrum_sepolia"]) expect(() => assertStrictStagingMode(network)).not.to.throw();
    for (const network of ["base", "arbitrum_one", "ethereum", "sepolia", "polygon"]) {
      expect(() => assertStrictStagingMode(network)).to.throw(
        new RegExp(`only supports hardhat, base_sepolia, arbitrum_sepolia\\. Received network=${network}`),
      );
    }
  });

  describe("the deploy command on another network", function () {
    const SCRIPT = "scripts/hardhat/deploy-shared-infra.ts";

    it("starts on Arbitrum Sepolia with variables only, and names the Safe contract it misses before sending", async function () {
      const safe = loadSafeConstants(421614);
      const art = (file: string) => require(`@safe-global/safe-smart-account/build/artifacts/contracts/${file}.json`).deployedBytecode;
      const node = await fakeNode(421614, (address) => {
        if (address.toLowerCase() === safe.fallbackHandler.toLowerCase()) return "0x";
        if (address.toLowerCase() === safe.safeL2.toLowerCase()) return art("SafeL2.sol/SafeL2");
        if (address.toLowerCase() === safe.safeProxyFactory.toLowerCase()) return art("proxies/SafeProxyFactory.sol/SafeProxyFactory");
        return "0x60";
      });
      try {
        const { code, output } = await runScript("arbitrum_sepolia", SCRIPT, { RPC_ARBITRUM_SEPOLIA: node.url });
        expect(output).to.match(/TokenCallbackHandler.*0x54e86d004d71a8D2112ec75FaCE57D730b0433F3.*no code/);
        expect(code).to.equal(1);
        expect(node.sent).to.deep.equal([]);
      } finally {
        node.close();
      }
    });

    it("refuses a production network and an unknown one", async function () {
      const node = await fakeNode(42161, () => "0x60");
      try {
        const production = await runScript("arbitrum_one", SCRIPT, { RPC_ARBITRUM_ONE: node.url });
        expect(production.output).to.match(/Strict staging mode only supports .* Received network=arbitrum_one/);
        expect(production.code).to.equal(1);
        expect(node.sent).to.deep.equal([]);
      } finally {
        node.close();
      }
      const unknown = await runScript("polygon", SCRIPT, {});
      expect(unknown.output).to.match(/Network polygon doesn't exist/);
      expect(unknown.code).to.equal(1);
    });
  });

  describe("every script that can send", function () {
    /** It reads the nonce of the signer and sends nothing. */
    const READ_ONLY = ["scripts/hardhat/debug-nonce.ts"];
    const scripts = ["scripts", "scripts/hardhat"]
      .flatMap((folder) => readdirSync(path.join(ROOT, folder)).map((file) => `${folder}/${file}`))
      .filter((file) => {
        if (!file.endsWith(".ts") || READ_ONLY.includes(file)) return false;
        const source = readFileSync(path.join(ROOT, file), "utf8");
        return source.includes("getSigners(") && /^\s*main\(\)/m.test(source);
      });

    it("refuses a production network before anything else", async function () {
      expect(scripts).to.include.members(["scripts/hardhat/bump-nonce.ts", "scripts/hardhat/benchmark-community-gas.ts", "scripts/manage-communities.ts"]);
      const node = await fakeNode(42161, () => "0x60");
      try {
        const accepted: string[] = [];
        for (const script of scripts) {
          const { code, output } = await runScript("arbitrum_one", script, { RPC_ARBITRUM_ONE: node.url });
          // The rehearsal and the staged deploy run on the local network only
          if (code !== 1 || !/only supports hardhat, base_sepolia|only runs? on|--network hardhat/i.test(output)) accepted.push(`${script}: ${output.slice(0, 300)}`);
        }
        expect(accepted).to.deep.equal([]);
        expect(node.sent).to.deep.equal([]);
      } finally {
        node.close();
      }
    });

    it("keeps the benchmark within the fees of the list", function () {
      const source = readFileSync(path.join(ROOT, "scripts/hardhat/benchmark-community-gas.ts"), "utf8");
      expect(source).not.to.match(/gwei\(|parseUnits\(/);
      for (const network of ["base_sepolia", "arbitrum_sepolia"]) {
        const { maxFee, maxPriorityFee } = feeCaps(network)!;
        expect(highestTxOverrides(network, {})).to.deep.equal({ maxFeePerGas: maxFee, maxPriorityFeePerGas: maxPriorityFee });
      }
      expect(highestTxOverrides("base_sepolia", { MAX_FEE_PER_GAS_GWEI: "0.05" }).maxFeePerGas).to.equal(gwei("0.05"));
      expect(() => highestTxOverrides("base_sepolia", { MAX_FEE_PER_GAS_GWEI: "5" })).to.throw(/Refusing high gas config/);
      expect(highestTxOverrides("hardhat", {})).to.deep.equal({});
    });
  });

  describe("role history", function () {
    const CHUNK = 9_000;
    const contractWith = (grants: Record<number, string>, limit: number) => {
      const ranges: Array<[number, number | string]> = [];
      let running = 0;
      const stats = { most: 0, ranges };
      return {
        stats,
        filters: { RoleGranted: () => "filter" },
        queryFilter: async (_: unknown, from: number, to: number | string) => {
          ranges.push([from, to]);
          stats.most = Math.max(stats.most, ++running);
          await new Promise((resolve) => setTimeout(resolve, 1));
          running -= 1;
          if (to === "latest" ? limit < Infinity : Number(to) - from >= limit) throw new Error("range too wide");
          const last = to === "latest" ? Infinity : Number(to);
          return Object.entries(grants).filter(([block]) => Number(block) >= from && Number(block) <= last).map(([, account]) => ({ args: { account } }));
        },
      };
    };

    it("asks once when the node allows it, else in parallel pieces", async function () {
      const open = contractWith({ 5: "early", 20_000: "a" }, Infinity);
      expect(await accountsEverGranted(open, [1n], 15_000)).to.deep.equal(["a"]);
      expect(open.stats.ranges).to.deep.equal([[15_000 - CHUNK, "latest"]]);

      const latest = await hre.ethers.provider.getBlockNumber();
      await hre.network.provider.send("hardhat_mine", [ethers.toQuantity(300_000)]);
      const limited = contractWith({ [latest + 10]: "a", [latest + 299_990]: "b" }, CHUNK);
      expect(await accountsEverGranted(limited, [1n], latest)).to.have.members(["a", "b"]);
      expect(limited.stats.most).to.be.within(2, 10);

      let failures = 2;
      const shaky = contractWith({ [latest + 10]: "a" }, CHUNK);
      const query = shaky.queryFilter;
      shaky.queryFilter = async (...args) => {
        if (args[2] !== "latest" && failures-- > 0) throw new Error("429");
        return query(...args);
      };
      expect(await accountsEverGranted(shaky, [1n], latest)).to.deep.equal(["a"]);
      expect(await accountsEverGranted(contractWith({}, 0), [1n], latest)).to.equal(undefined);
    });
  });
});
