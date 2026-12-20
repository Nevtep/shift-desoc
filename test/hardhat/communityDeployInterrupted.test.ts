import { expect } from "chai";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import hre from "hardhat";
import {
  CommunityDeployConfig,
  defaultCommunityDeployConfig,
  deployCommunityStack,
  handoffCommunityToGovernance,
  loadDeploymentFile,
  verifyCommunityDeployment,
  wireCommunityRoles,
} from "../../scripts/hardhat/community-deploy-lib";
import { deployStableToken } from "../../scripts/hardhat/local-stable-token";
import { deployMockVrfWrapper } from "../../scripts/hardhat/local-vrf-wrapper";

const { ethers } = hre;
const rpc = hre.network.provider;
const RECORD = "deployments/base_sepolia.json";

/** SHI-349: the same command run again, with the records of the run that stopped, as on a public network. */
describe("a community deploy that stopped at any transaction", function () {
  this.timeout(1_800_000);
  const realSend = rpc.send;
  const initial = { cwd: process.cwd(), network: hre.network.name, delay: process.env.RPC_OPERATION_DELAY_MS };
  const folder = mkdtempSync(path.join(os.tmpdir(), "shift-stop-"));
  before(() => {
    process.chdir(folder);
    // The local network never reuses the shared contracts of a record
    (hre.network as any).name = "base_sepolia";
    process.env.RPC_OPERATION_DELAY_MS = "0";
  });
  after(() => {
    rpc.send = realSend;
    process.chdir(initial.cwd);
    (hre.network as any).name = initial.network;
    if (initial.delay === undefined) delete process.env.RPC_OPERATION_DELAY_MS;
    else process.env.RPC_OPERATION_DELAY_MS = initial.delay;
    rmSync(folder, { recursive: true, force: true });
  });

  it("finishes with a plain rerun, and VERIFY passes in both modes", async function () {
    const [deployer] = await ethers.getSigners();
    const artifact = async (file: string) => {
      const { abi, bytecode } = require(`@safe-global/safe-smart-account/build/artifacts/contracts/${file}.json`);
      const contract = await new ethers.ContractFactory(abi, bytecode, deployer).deploy();
      await contract.waitForDeployment();
      return contract.getAddress();
    };
    const safe = {
      safeL2: await artifact("SafeL2.sol/SafeL2"),
      safeProxyFactory: await artifact("proxies/SafeProxyFactory.sol/SafeProxyFactory"),
      fallbackHandler: await artifact("handler/TokenCallbackHandler.sol/TokenCallbackHandler"),
    };
    const hash = async (address: string) => ethers.keccak256(await ethers.provider.getCode(address));
    const config: CommunityDeployConfig = {
      ...defaultCommunityDeployConfig(deployer.address),
      communityName: "Stopped",
      treasuryStableToken: await deployStableToken(deployer),
      juryVrfWrapper: await deployMockVrfWrapper(deployer),
      juryVrfConfirmations: 30,
      supportedTokens: [deployer.address],
      initialMembershipTokens: 1_000n * 10n ** 18n,
      handoffToGovernance: false,
      safeInfra: { ...safe, codeHashes: { safeL2: await hash(safe.safeL2), safeProxyFactory: await hash(safe.safeProxyFactory), fallbackHandler: await hash(safe.fallbackHandler) } },
    };

    // The chain and the record after each transaction. It is also what a stop before the next one leaves.
    const stops: Array<{ snapshot: string; record?: string }> = [];
    const keep = async () => void stops.push({ snapshot: await realSend.call(rpc, "evm_snapshot", []), record: existsSync(RECORD) ? readFileSync(RECORD, "utf8") : undefined });
    await keep();
    rpc.send = async function (method: string, params?: any[]) {
      const result = await realSend.call(rpc, method, params);
      if (method === "eth_sendTransaction") await keep();
      return result;
    };
    await deployCommunityStack(config);
    rpc.send = realSend;
    expect(stops.length).to.be.greaterThan(70);

    const treasuries = new Set<string>();
    for (let sent = stops.length - 1; sent >= 0; sent--) {
      const at = `after ${sent} transactions`;
      await rpc.send("evm_revert", [stops[sent].snapshot]);
      rmSync("deployments", { recursive: true, force: true });
      if (stops[sent].record) {
        mkdirSync("deployments");
        writeFileSync(RECORD, stops[sent].record!);
      }
      const { communityId, addresses } = await deployCommunityStack(config).catch((error) => {
        throw new Error(`${at}: ${error.message}`);
      });
      treasuries.add(addresses.treasurySafe!);
      expect(loadDeploymentFile("base_sepolia")!.addresses.treasurySafe, at).to.equal(addresses.treasurySafe);
      await wireCommunityRoles(communityId, addresses, config);
      const verify = () => verifyCommunityDeployment(communityId, addresses, deployer.address, undefined, undefined, undefined, undefined, false, config);
      expect(await verify(), at).to.equal("admin-managed");
      await handoffCommunityToGovernance(addresses, communityId, { juryVrf: config });
      expect(await verify(), at).to.equal("governance-managed");
    }
    // Of community 1, the same one after its guard was installed, and of community 2
    expect(treasuries.size).to.equal(3);
  });
});
