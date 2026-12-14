import { expect } from "chai";
import hre from "hardhat";
import {
  CommunityDeployConfig,
  defaultCommunityDeployConfig,
  deployCommunityStack,
  verifyCommunityDeployment,
  wireCommunityRoles,
} from "../../scripts/hardhat/community-deploy-lib";
import { SafeInfra, buildSetupData, predictSafeAddress, treasurySaltNonce } from "../../scripts/hardhat/safe-provisioning";

const { ethers } = hre;
const ART = "@safe-global/safe-smart-account/build/artifacts/contracts";
const FOUNDER_TOKENS = 1_000n * 10n ** 18n;
const GUARD_SLOT = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";

async function deployFromArtifact(rel: string, signer: any): Promise<string> {
  const art = require(`${ART}/${rel}`);
  const c = await new ethers.ContractFactory(art.abi, art.bytecode, signer).deploy();
  await c.waitForDeployment();
  return c.getAddress();
}

describe("Community deploy with the treasury Safe (SHI-245)", function () {
  this.timeout(900_000);

  async function deploy(overrides: Partial<CommunityDeployConfig>) {
    const [deployer] = await ethers.getSigners();
    const raw: SafeInfra = {
      safeL2: await deployFromArtifact("SafeL2.sol/SafeL2.json", deployer),
      safeProxyFactory: await deployFromArtifact("proxies/SafeProxyFactory.sol/SafeProxyFactory.json", deployer),
      fallbackHandler: await deployFromArtifact("handler/TokenCallbackHandler.sol/TokenCallbackHandler.json", deployer),
    };
    const hashOf = async (a: string) => ethers.keccak256(await ethers.provider.getCode(a));
    const safeInfra = {
      ...raw,
      codeHashes: { safeL2: await hashOf(raw.safeL2), safeProxyFactory: await hashOf(raw.safeProxyFactory), fallbackHandler: await hashOf(raw.fallbackHandler) },
    };
    const config: CommunityDeployConfig = {
      ...defaultCommunityDeployConfig(deployer.address),
      communityName: "Safe Community",
      treasuryStableToken: deployer.address,
      supportedTokens: [deployer.address],
      safeInfra,
      ...overrides,
    };
    if ((overrides as any).safeInfraTamper) config.safeInfra = { ...config.safeInfra!, codeHashes: { ...config.safeInfra!.codeHashes, safeProxyFactory: ethers.ZeroHash } };
    const { communityId, addresses } = await deployCommunityStack(config);
    return { communityId, addresses, config, deployer: deployer.address };
  }

  const safeOf = (a: string) => new ethers.Contract(a, ["function getOwners() view returns (address[])", "function getThreshold() view returns (uint256)", "function getStorageAt(uint256,uint256) view returns (bytes)"], ethers.provider);

  it("admin-managed: Safe owned by the deployer, guard installed, every consumer points at the Safe", async function () {
    const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: 0n });
    expect(addresses.treasurySafe).to.be.a("string");
    await wireCommunityRoles(communityId, addresses, config);

    const safe = safeOf(addresses.treasurySafe!);
    expect(await safe.getOwners()).to.deep.equal([deployer]);
    expect(Number(await safe.getThreshold())).to.equal(1);
    expect(ethers.getAddress("0x" + (await safe.getStorageAt(GUARD_SLOT, 1)).slice(-40))).to.equal(addresses.treasuryGuard);

    const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);
    expect((await registry.getCommunityModules(communityId)).treasuryVault).to.equal(addresses.treasurySafe);
    const token = await ethers.getContractAt("CommunityToken", addresses.communityToken);
    expect(await token.treasury()).to.equal(addresses.treasurySafe);

    const adapter = await ethers.getContractAt("TreasuryAdapter", addresses.treasuryAdapter);
    expect(await adapter.guard()).to.equal(addresses.treasuryGuard);
    expect(await adapter.tokenAllowed(addresses.communityToken)).to.equal(true);
    const redeem = new ethers.Interface(["function redeem(uint256)"]).getFunction("redeem")!.selector;
    expect(await adapter.callAllowed(addresses.communityToken, redeem)).to.equal(true);
    expect(await adapter.capBps(deployer), "limits are off by default (D4)").to.equal(0n);

    const guard = await ethers.getContractAt("TreasuryPolicyGuard", addresses.treasuryGuard!);
    expect(await guard.timelock()).to.equal(addresses.timelock);
    expect(await guard.isGovernanceState()).to.equal(false);

    expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal("admin-managed");
  });

  it("governance-managed: handoff leaves owners [timelock], threshold 1, and verifies", async function () {
    const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: FOUNDER_TOKENS });
    expect(await wireCommunityRoles(communityId, addresses, config)).to.equal("governance-managed");

    const safe = safeOf(addresses.treasurySafe!);
    expect(await safe.getOwners()).to.deep.equal([addresses.timelock]);
    expect(Number(await safe.getThreshold())).to.equal(1);
    const guard = await ethers.getContractAt("TreasuryPolicyGuard", addresses.treasuryGuard!);
    expect(await guard.isGovernanceState()).to.equal(true);

    expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal("governance-managed");
  });

  it("VERIFY fails when the recorded guard is not the installed one", async function () {
    const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: 0n });
    await wireCommunityRoles(communityId, addresses, config);
    let error: unknown;
    try {
      await verifyCommunityDeployment(communityId, { ...addresses, treasuryGuard: deployer }, deployer);
    } catch (e) {
      error = e;
    }
    expect(String(error)).to.match(/TreasuryAdapter guard is not set|guard mismatch/);
  });

  it("derives the Safe from the community id (deterministic address)", async function () {
    const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: 0n });
    const setup = buildSetupData([deployer], 1, config.safeInfra!.fallbackHandler);
    const predicted = await predictSafeAddress(ethers.provider, config.safeInfra!, setup, treasurySaltNonce(communityId));
    expect(addresses.treasurySafe).to.equal(predicted);
  });

  it("refuses a deploy whose Safe contracts have unexpected code, before creating the Safe", async function () {
    let error: unknown;
    try {
      await deploy({ initialMembershipTokens: 0n, safeInfraTamper: true } as any);
    } catch (e) {
      error = e;
    }
    expect(String(error)).to.match(/Code hash mismatch/);
  });

  it("refuses mainnet and unknown chains without constants for the Safe flow", async function () {
    const [deployer] = await ethers.getSigners();
    const config: CommunityDeployConfig = { ...defaultCommunityDeployConfig(deployer.address), treasuryStableToken: deployer.address, supportedTokens: [deployer.address] };
    let error: unknown;
    try {
      await deployCommunityStack(config); // hardhat chain 31337: no canonical constants and no override
    } catch (e) {
      error = e;
    }
    expect(String(error)).to.match(/No canonical Safe/);
  });
});
