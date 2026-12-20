import { expect } from "chai";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { ethers } from "ethers";
import hre from "hardhat";
import list from "../../config/networks.json";
import { createProvider } from "hardhat/internal/core/providers/construction";
import { deployStableToken } from "../../scripts/hardhat/local-stable-token";
import { deployMockVrfWrapper } from "../../scripts/hardhat/local-vrf-wrapper";
import { limitFees } from "../../scripts/hardhat/fee-limits";
import { feeCaps, networkByKey } from "../../scripts/hardhat/network-settings";
import { loadSafeConstants } from "../../scripts/hardhat/safe-provisioning";

const ROOT = hre.config.paths.root;
const KEY = ethers.Wallet.createRandom().privateKey;
const DEPLOYER = ethers.computeAddress(KEY);
const gwei = (value: string) => ethers.parseUnits(value, "gwei");
const hex = (value: string) => ethers.toQuantity(gwei(value));

/** A real chain with the id of Base Sepolia, behind a node that suggests a tip of 1 gwei, as anvil does. */
async function greedyNode({ baseFee = "0.005", feeHistory = true } = {}) {
  const hardhat: any = (hre.config.networks as any).hardhat;
  const config: any = { ...hre.config, networks: { hardhat: { ...hardhat, chainId: 84532, initialBaseFeePerGas: Number(gwei(baseFee)) } } };
  const chain = await createProvider(config, "hardhat", hre.artifacts as any);
  const ask = (method: string, ...params: unknown[]): Promise<any> => chain.request({ method, params });
  const suggestions: Record<string, () => unknown> = {
    eth_maxPriorityFeePerGas: () => hex("1"),
    eth_gasPrice: () => hex("1.005"),
    eth_feeHistory: () => {
      if (!feeHistory) throw new Error("the fork block has no fee history");
      return { oldestBlock: "0x0", baseFeePerGas: [hex(baseFee), hex(baseFee)], gasUsedRatio: [0.5], reward: [[hex("1")]] };
    },
  };
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", async () => {
      const answer = async ({ id, method, params }: any) => {
        try {
          return { jsonrpc: "2.0", id, result: suggestions[method] ? suggestions[method]() : await ask(method, ...(params ?? [])) };
        } catch (error: any) {
          return { jsonrpc: "2.0", id, error: { code: error.code ?? -32000, message: error.message, data: error.data } };
        }
      };
      const asked = JSON.parse(body);
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(Array.isArray(asked) ? await Promise.all(asked.map(answer)) : await answer(asked)));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  await ask("hardhat_setBalance", DEPLOYER, ethers.toQuantity(ethers.parseEther("10")));
  const folder = mkdtempSync(path.join(os.tmpdir(), "shift-fees-"));
  /** Runs in an empty folder, so the deployment records of the repository are not touched. */
  const run = (script: string, env: Record<string, string> = {}) =>
    new Promise<{ code: number; output: string }>((resolve) => {
      execFile(
        process.execPath,
        [require.resolve("hardhat/internal/cli/bootstrap"), "--config", path.join(ROOT, "hardhat.config.ts"), "--tsconfig", path.join(ROOT, "tsconfig.json"), "run", "--no-compile", path.join(ROOT, script), "--network", "base_sepolia"],
        {
          cwd: folder,
          maxBuffer: 1 << 26,
          env: {
            ...process.env, HARDHAT_NETWORK: "", MAX_FEE_PER_GAS_GWEI: "", MAX_PRIORITY_FEE_PER_GAS_GWEI: "", RPC_OPERATION_DELAY_MS: "0",
            PRIVATE_KEY: KEY, RPC_BASE_SEPOLIA: `http://127.0.0.1:${(server.address() as any).port}`, ...env,
          },
        },
        (error, stdout, stderr) => resolve({ code: error ? Number(error.code) : 0, output: stdout + stderr }),
      );
    });
  const close = () => {
    server.close();
    rmSync(folder, { recursive: true, force: true });
  };
  /** Every transaction of the deployer, with what its receipt says it paid. */
  const paid = async () => {
    const found: Array<{ maxFee: bigint; maxTip: bigint; tip: bigint; price: bigint; type: string }> = [];
    for (let number = 1; number <= Number(await ask("eth_blockNumber")); number++) {
      const block = await ask("eth_getBlockByNumber", ethers.toQuantity(number), true);
      for (const tx of block.transactions) {
        if (tx.from.toLowerCase() !== DEPLOYER.toLowerCase()) continue;
        const price = BigInt((await ask("eth_getTransactionReceipt", tx.hash)).effectiveGasPrice);
        found.push({ type: tx.type, maxFee: BigInt(tx.maxFeePerGas ?? tx.gasPrice), maxTip: BigInt(tx.maxPriorityFeePerGas ?? tx.gasPrice), price, tip: price - BigInt(block.baseFeePerGas) });
      }
    }
    return found;
  };
  return { ask, run, paid, close };
}

describe("fee limits of every transaction (SHI-349)", function () {
  this.timeout(600_000);
  const caps = feeCaps("base_sepolia")!;
  let node: Awaited<ReturnType<typeof greedyNode>>;
  afterEach(() => node.close());

  const overLimit = async () =>
    (await node.paid()).filter(({ maxFee, maxTip, tip, price }) => maxFee > caps.maxFee || maxTip > caps.maxPriorityFee || tip > caps.maxPriorityFee || price > caps.maxFee);

  for (const feeHistory of [true, false]) {
    it(`deploy, wiring and handoff pay within the limits ${feeHistory ? "when the node suggests a tip of 1 gwei" : "without a fee history"}`, async function () {
      node = await greedyNode({ feeHistory });
      const [local] = await hre.ethers.getSigners();
      const mock = await hre.ethers.provider.getCode(await deployMockVrfWrapper(local));
      // The scripts refuse the mock outside the local chain: here it plays Chainlink's wrapper, without its own function
      await node.ask("hardhat_setCode", networkByKey("base_sepolia").juryVrf!.wrapper, mock.replaceAll(ethers.id("deliver(address,uint256,uint256,uint256)").slice(2, 10), "00000001"));
      const safe = loadSafeConstants(84532);
      const art = (file: string) => require(`@safe-global/safe-smart-account/build/artifacts/contracts/${file}.json`).deployedBytecode;
      await node.ask("hardhat_setCode", safe.safeL2, art("SafeL2.sol/SafeL2"));
      await node.ask("hardhat_setCode", safe.safeProxyFactory, art("proxies/SafeProxyFactory.sol/SafeProxyFactory"));
      await node.ask("hardhat_setCode", safe.fallbackHandler, art("handler/TokenCallbackHandler.sol/TokenCallbackHandler"));
      const token = list.networks.base_sepolia.usdc;
      const env = {
        TREASURY_STABLE_TOKEN: token, SUPPORTED_TOKENS: token, COMMUNITY_NAME: "Fees", FOUNDER_ADDRESS: DEPLOYER,
        COMMERCE_ARBITRATOR: "", INVESTMENT_ARBITRATOR: "", WORK_OFFERS_ARBITRATOR: "", INITIAL_MEMBERSHIP_TOKENS: "0", HANDOFF_TO_GOVERNANCE: "",
      };
      await node.ask("hardhat_setCode", token, await hre.ethers.provider.getCode(await deployStableToken(local)));
      for (const script of ["deploy-shared-infra", "deploy-community-stack", "post-deploy-role-wiring"]) {
        const { code, output } = await node.run(`scripts/hardhat/${script}.ts`, env);
        expect(code, output.slice(-2000)).to.equal(0);
      }
      const handoff = await node.run("scripts/hardhat/handoff-community-governance.ts", { ...env, INITIAL_MEMBERSHIP_TOKENS: "1000" });
      expect(handoff.output).to.match(/Governance handoff complete/);
      // The other way to deploy, which sends its own transactions
      const factory = await node.run("scripts/hardhat/factory-deploy.ts", { ...env, TREASURY_VAULT: DEPLOYER });
      expect(factory.code, factory.output.slice(-2000)).to.equal(0);
      const sent = await node.paid();
      expect(sent.length).to.be.greaterThan(60);
      expect(await overLimit()).to.deep.equal([]);
      expect(sent.some(({ tip }) => tip > 0n)).to.equal(true);
    });
  }

  it("stops before sending when the base fee is above the limit, also the one of the variable", async function () {
    node = await greedyNode({ baseFee: "0.2" });
    const high = await node.run("scripts/hardhat/bump-nonce.ts");
    expect(high.code).to.equal(1);
    expect(high.output).to.match(/base fee of base_sepolia is [\d.]+ gwei, above the limit of 0\.1 gwei\. Nothing was sent/);
    expect(await node.paid()).to.deep.equal([]);
    node.close();

    node = await greedyNode({ baseFee: "0.05" });
    const own = await node.run("scripts/hardhat/bump-nonce.ts", { MAX_FEE_PER_GAS_GWEI: "0.03", MAX_PRIORITY_FEE_PER_GAS_GWEI: "0.01" });
    expect(own.output).to.match(/above the limit of 0\.03 gwei\. Nothing was sent/);
    expect(await node.paid()).to.deep.equal([]);
    const raised = await node.run("scripts/hardhat/bump-nonce.ts", { MAX_FEE_PER_GAS_GWEI: "0.1", MAX_PRIORITY_FEE_PER_GAS_GWEI: "0.015" });
    expect(raised.code, raised.output).to.equal(0);
    expect(await node.paid()).to.have.length(1);
    expect((await node.paid())[0]).to.include({ maxFee: gwei("0.1"), tip: gwei("0.015") });
  });

  it("refuses what a script chose above the limits, and any price without a separate tip", async function () {
    node = await greedyNode();
    const sent: string[] = [];
    const provider: any = {
      request: async ({ method, params }: any) => (method.startsWith("eth_send") ? (sent.push(method), "0x") : node.ask(method, ...(params ?? []))),
      send: async (method: string) => void sent.push(method),
    };
    limitFees("base_sepolia", provider);
    const tx = { from: DEPLOYER, to: DEPLOYER };
    for (const [fees, message] of [
      [{ maxFeePerGas: hex("2") }, /Refusing high gas config/],
      [{ maxPriorityFeePerGas: hex("0.03") }, /Refusing high gas config/],
      [{ gasPrice: hex("0.01") }, /A transaction with gasPrice/],
    ] as const) {
      for (const send of [() => provider.request({ method: "eth_sendTransaction", params: [{ ...tx, ...fees }] }), () => provider.send("eth_sendTransaction", [{ ...tx, ...fees }])]) {
        expect(await send().then(() => "", String)).to.match(message);
      }
    }
    expect(sent).to.deep.equal([]);
  });
});
