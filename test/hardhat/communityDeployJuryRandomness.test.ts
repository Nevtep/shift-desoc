import { expect } from "chai";
import hre from "hardhat";
import {
  CommunityDeployConfig,
  defaultCommunityDeployConfig,
  deployCommunityStack,
  handoffCommunityToGovernance,
  verifyCommunityDeployment,
  wireCommunityRoles,
} from "../../scripts/hardhat/community-deploy-lib";
import { communityConfigFromEnv } from "../../scripts/hardhat/env-config";
import { configuredJuryVrf, resolveJuryVrf } from "../../scripts/hardhat/jury-vrf";
import { deployStableToken } from "../../scripts/hardhat/local-stable-token";
import { assertNotMockVrfWrapper, deployMockVrfWrapper } from "../../scripts/hardhat/local-vrf-wrapper";
import { Roles } from "../../scripts/roles";

const { ethers } = hre;
const FOUNDER_TOKENS = 1_000n * 10n ** 18n;
const A = "0x1111111111111111111111111111111111111111";
const CALLER = Roles.JURY_RANDOMNESS_CALLER_ROLE;
const ASSIGNER = Roles.ENGAGEMENTS_JURY_ASSIGNER_ROLE;

const failure = async (run: () => unknown) => {
  try {
    await run();
    return "";
  } catch (error) {
    return String(error);
  }
};
const chain = (chainId: number, code = "0x60") => ({
  getNetwork: async () => ({ chainId: BigInt(chainId) }),
  getCode: async () => code,
});

// SHI-348: without a wired JuryRandomness every submission reverts.
describe("Community deploy jury randomness (SHI-348)", function () {
  this.timeout(900_000);

  async function configFor(overrides: Partial<CommunityDeployConfig> = {}): Promise<CommunityDeployConfig> {
    const [deployer] = await ethers.getSigners();
    return {
      ...defaultCommunityDeployConfig(deployer.address),
      communityName: "Jury Randomness",
      allowLegacyEoaTreasury: true,
      treasuryVault: deployer.address,
      treasuryStableToken: await deployStableToken(deployer),
      supportedTokens: [deployer.address],
      juryVrfWrapper: await deployMockVrfWrapper(deployer),
      juryVrfConfirmations: 30,
      initialMembershipTokens: 0n,
      ...overrides,
    };
  }

  async function deploy(overrides: Partial<CommunityDeployConfig> = {}) {
    const config = await configFor(overrides);
    const { communityId, addresses } = await deployCommunityStack(config);
    const deployer = (await ethers.getSigners())[0].address;
    const verify = (changes: object = {}) =>
      verifyCommunityDeployment(communityId, { ...addresses, ...changes }, deployer, undefined, undefined, undefined, undefined, undefined, config);
    return { communityId, addresses, config, deployer, verify };
  }

  async function asAccount(address: string) {
    await hre.network.provider.send("hardhat_setBalance", [address, "0xde0b6b3a7640000"]);
    await hre.network.provider.send("hardhat_impersonateAccount", [address]);
    return ethers.getSigner(address);
  }

  describe("network settings", function () {
    it("has Chainlink's wrapper of the four networks and reads the overrides from the environment", async function () {
      const wrappers: Record<number, string> = {
        8453: "0xb0407dbe851f8318bd31404A49e658143C982F23",
        84532: "0x7a1BaC17Ccc5b313516C5E16fb24f7659aA5ebed",
        42161: "0x14632CD5c12eC5875D41350B55e825c54406BaaB",
        421614: "0x29576aB8152A09b9DC634804e4aDE73dA1f3a3CC",
      };
      for (const [chainId, wrapper] of Object.entries(wrappers)) {
        const vrf = configuredJuryVrf(Number(chainId))!;
        expect(vrf.wrapper).to.equal(wrapper);
        // Above zero, and the answer still has blocks left in which the EVM itself gives the hash of the request block
        expect(vrf.confirmations).to.be.within(1, 200);
      }
      const base = defaultCommunityDeployConfig(A);
      const config = communityConfigFromEnv(base, { JURY_VRF_WRAPPER: A, JURY_VRF_CONFIRMATIONS: "7" });
      expect(await resolveJuryVrf(chain(84532), config)).to.deep.equal({ wrapper: A, confirmations: 7 });
      expect(await failure(() => resolveJuryVrf(chain(84532), communityConfigFromEnv(base, { JURY_VRF_CONFIRMATIONS: "201" })))).to.match(
        /JURY_VRF_CONFIRMATIONS must be a whole number between 0 and 200/,
      );
    });

    it("stops before the first transaction on a chain without a wrapper, or with one that has no code", async function () {
      const config = await configFor();
      const block = await ethers.provider.getBlockNumber();
      expect(await failure(() => deployCommunityStack({ ...config, juryVrfWrapper: undefined }))).to.match(
        /Chain 31337 has no Chainlink VRF wrapper/,
      );
      expect(await failure(() => deployCommunityStack({ ...config, juryVrfWrapper: A }))).to.match(/has no contract code/);
      expect(await ethers.provider.getBlockNumber()).to.equal(block);
    });

    it("refuses the mock wrapper on any public chain", async function () {
      const [deployer] = await ethers.getSigners();
      const mock = await deployMockVrfWrapper(deployer);
      const code = await ethers.provider.getCode(mock);
      expect(() => assertNotMockVrfWrapper(31337, code)).not.to.throw();
      for (const chainId of [8453, 84532, 42161, 421614, 1]) {
        expect(await failure(() => resolveJuryVrf(chain(chainId, code), { juryVrfWrapper: mock }))).to.match(/test mock/);
        expect(await failure(() => deployMockVrfWrapper({ provider: chain(chainId) }))).to.match(/only be deployed on chain 31337/);
      }
    });
  });

  it("deploys one provider for the community and wires only its two roles", async function () {
    const { communityId, addresses, config, verify } = await deploy();
    const randomness = await ethers.getContractAt("JuryRandomness", addresses.juryRandomness);
    expect(await randomness.authority()).to.equal(addresses.accessManager);
    expect(await randomness.wrapper()).to.equal(config.juryVrfWrapper);
    expect(await randomness.confirmations()).to.equal(30n);

    await wireCommunityRoles(communityId, addresses, config);
    const manager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
    const engagements = await ethers.getContractAt("Engagements", addresses.engagements);
    const roleOf = (target: string, signature: string) => manager.getTargetFunctionRole(target, ethers.id(signature).slice(0, 10));
    expect(await engagements.juryRandomness()).to.equal(addresses.juryRandomness);
    expect(await roleOf(addresses.juryRandomness, "request(uint256,uint256)")).to.equal(23n);
    expect(await roleOf(addresses.engagements, "assignJury(uint256,uint256)")).to.equal(24n);
    expect(await roleOf(addresses.engagements, "setJuryRandomness(address)")).to.equal(0n);
    for (const signature of ["freezeJury(uint256,uint256,address[])", "drawJury(uint256,uint256)", "reportFraud(uint256,address[],string)"]) {
      expect(await roleOf(addresses.verifierManager, signature), signature).to.equal(15n);
    }
    expect((await manager.hasRole(CALLER, addresses.engagements))[0]).to.equal(true);
    expect((await manager.hasRole(ASSIGNER, addresses.juryRandomness))[0]).to.equal(true);
    expect(await verify()).to.equal("admin-managed");
  });

  it("VERIFY catches each gap and any other holder, and the handoff refuses to start", async function () {
    const { communityId, addresses, config, deployer, verify } = await deploy({ initialMembershipTokens: FOUNDER_TOKENS });
    await wireCommunityRoles(communityId, addresses, { ...config, handoffToGovernance: false });
    const manager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
    const engagements = await ethers.getContractAt("Engagements", addresses.engagements);
    const factory = await ethers.getContractFactory("JuryRandomness");
    const otherProvider = async (authority: string, wrapper: string, confirmations: number) =>
      (await factory.deploy(authority, wrapper, confirmations)).getAddress();

    expect(await failure(() => verify({ juryRandomness: undefined }))).to.match(/JuryRandomness is not deployed/);
    const foreign = await otherProvider(deployer, config.juryVrfWrapper!, 30);
    expect(await failure(() => verify({ juryRandomness: foreign }))).to.match(/JuryRandomness belongs to another community/);
    const otherWrapper = await deployMockVrfWrapper((await ethers.getSigners())[0]);
    const wrong = await otherProvider(addresses.accessManager, otherWrapper, 30);
    expect(await failure(() => verify({ juryRandomness: wrong }))).to.match(/uses the VRF wrapper/);
    const hasty = await otherProvider(addresses.accessManager, config.juryVrfWrapper!, 0);
    expect(await failure(() => verify({ juryRandomness: hasty }))).to.match(/waits 0 confirmations, expected 30/);

    const twin = await otherProvider(addresses.accessManager, config.juryVrfWrapper!, 30);
    await (await engagements.setJuryRandomness(twin)).wait();
    expect(await failure(() => verify())).to.match(/Engagements does not use JuryRandomness/);
    await (await engagements.setJuryRandomness(addresses.juryRandomness)).wait();

    const code = await ethers.provider.getCode(config.juryVrfWrapper!);
    await hre.network.provider.send("hardhat_setCode", [config.juryVrfWrapper!, "0x"]);
    expect(await failure(() => verify())).to.match(/VRF wrapper .* has no contract code/);
    await hre.network.provider.send("hardhat_setCode", [config.juryVrfWrapper!, code]);

    for (const [role, holder, message] of [
      [CALLER, addresses.engagements, /Engagements missing JURY_RANDOMNESS_CALLER_ROLE/],
      [ASSIGNER, addresses.juryRandomness, /JuryRandomness missing ENGAGEMENTS_JURY_ASSIGNER_ROLE/],
    ] as const) {
      await (await manager.revokeRole(role, holder)).wait();
      expect(await failure(() => verify())).to.match(message);
      await (await manager.grantRole(role, holder, 0)).wait();
      // An account nobody expects: only the history of the role knows it
      const stranger = ethers.Wallet.createRandom().address;
      for (const extra of [deployer, stranger]) {
        await (await manager.grantRole(role, extra, 0)).wait();
        expect(await failure(() => verify())).to.contain(`${extra} holds`);
        if (extra === stranger) expect(await failure(() => handoffCommunityToGovernance(addresses, communityId))).to.contain(`${extra} holds`);
        await (await manager.revokeRole(role, extra)).wait();
      }
    }
    expect((await manager.hasRole(0n, deployer))[0], "the deployer can still fix it").to.equal(true);
    expect(await verify()).to.equal("admin-managed");
  });

  it("finishes a deploy that stopped before, between or after the jury steps, in both modes", async function () {
    for (const [mode, initialMembershipTokens, granted] of [
      ["admin-managed", 0n, []],
      ["admin-managed", 0n, [CALLER, ASSIGNER]],
      ["governance-managed", FOUNDER_TOKENS, [CALLER]],
    ] as const) {
      const { communityId, addresses, config, verify } = await deploy({ initialMembershipTokens });
      const manager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
      for (const role of granted) {
        await (await manager.grantRole(role, role === CALLER ? addresses.engagements : addresses.juryRandomness, 0)).wait();
      }
      expect(await wireCommunityRoles(communityId, addresses, { ...config, handoffToGovernance: false })).to.equal("admin-managed");

      // a second run finds it done
      const engagements = await ethers.getContractAt("Engagements", addresses.engagements);
      const from = (await ethers.provider.getBlockNumber()) + 1;
      expect(await wireCommunityRoles(communityId, addresses, config)).to.equal(mode);
      expect(await manager.queryFilter(manager.filters.RoleGranted([CALLER, ASSIGNER] as any), from)).to.have.length(0);
      expect(await engagements.queryFilter(engagements.filters.JuryRandomnessSet(), from)).to.have.length(0);
      expect(await verify()).to.equal(mode);
    }
  });

  it("a community deployed by the scripts takes work, the oracle answers and the jury approves it", async function () {
    const { communityId, addresses, config, deployer, verify } = await deploy({ initialMembershipTokens: FOUNDER_TOKENS });
    expect(await wireCommunityRoles(communityId, addresses, config)).to.equal("governance-managed");
    const [deployerSigner, , , worker, ...rest] = await ethers.getSigners();
    const jurors = rest.slice(0, 5);

    // From here on only the Timelock changes the provider or grants its roles
    const timelock = await asAccount(addresses.timelock);
    const engagements = await ethers.getContractAt("Engagements", addresses.engagements, timelock);
    const manager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager, timelock);
    expect(await failure(() => (engagements.connect(deployerSigner) as any).setJuryRandomness(addresses.juryRandomness))).to.match(/Unauthorized/);
    for (const role of [CALLER, ASSIGNER]) {
      expect(await failure(() => (manager.connect(deployerSigner) as any).grantRole(role, deployer, 0))).to.match(/Unauthorized/);
    }
    await (await engagements.setJuryRandomness(addresses.juryRandomness)).wait();

    const election = await ethers.getContractAt("VerifierElection", addresses.verifierElection, timelock);
    await (await election.setVerifierSet(jurors.map((j) => j.address), jurors.map(() => 100n), "first verifiers")).wait();
    const actions = await ethers.getContractAt("ValuableActionRegistry", addresses.valuableActionRegistry, timelock);
    const ref = ethers.id("SHI-348");
    await (
      await actions.proposeValuableActionByAuthority(
        {
          membershipTokenReward: 1, category: 0, roleTypeId: ethers.ZeroHash, positionPoints: 0, verifierPolicy: 0,
          metadataSchemaId: ethers.ZeroHash, jurorsMin: 2, panelSize: 3, verifyWindow: 86_400, cooldownPeriod: 1,
          maxConcurrent: 1, proposer: addresses.timelock, evidenceSpecCID: "ipfs://spec", titleTemplate: "Task",
        },
        ref,
      )
    ).wait();
    const typeId = await actions.lastId();
    await (await actions.activateFromGovernance(typeId, ref)).wait();

    const gasPrice = 2n * 10n ** 9n;
    const price = await engagements.juryPrice(typeId, gasPrice);
    expect(price > 0n).to.equal(true);
    await (await (engagements.connect(worker) as any).submit(typeId, "ipfs://work", { value: price * 2n, gasPrice })).wait();
    const id = await engagements.lastEngagementId();
    expect(await engagements.getEngagementJurors(id)).to.have.length(0);
    expect(await ethers.provider.getBalance(addresses.engagements), "the change went back").to.equal(0n);

    const oracle = await ethers.getContractAt("MockVRFWrapper", config.juryVrfWrapper!);
    expect(await oracle.lastConfirmations()).to.equal(30n);
    await (await oracle.fulfill(await oracle.lastRequestId(), ethers.toBigInt(ethers.id("number")), { gasLimit: 5_000_000 })).wait();
    const panel: string[] = [...(await engagements.getEngagementJurors(id))];
    expect(panel).to.have.length(3);

    for (const juror of panel.slice(0, 2)) {
      const signer = jurors.find((j) => j.address === juror)!;
      await (await (engagements.connect(signer) as any).verify(id, true)).wait();
    }
    expect((await engagements.getEngagement(id)).status).to.equal(1n);
    expect(await verify()).to.equal("governance-managed");
  });
});
