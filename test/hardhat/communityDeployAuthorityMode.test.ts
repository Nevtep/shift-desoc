import { deployStableToken } from "../../scripts/hardhat/local-stable-token";
import { deployMockVrfWrapper } from "../../scripts/hardhat/local-vrf-wrapper";
import { expect } from "chai";
import hre from "hardhat";
import { Roles } from "../../scripts/roles";
import {
  CommunityDeployConfig,
  CommunityStackAddresses,
  defaultCommunityDeployConfig,
  deployCommunityStack,
  handoffCommunityToGovernance,
  mintFounderTokens,
  mintFounderTokensOnce,
  parseHandoffFlag,
  parseInitialMembershipTokens,
  resolveAuthorityMode,
  resolveTreasuryGuardians,
  verifyCommunityDeployment,
  wireCommunityRoles,
} from "../../scripts/hardhat/community-deploy-lib";

const FOUNDER_TOKENS = 1_000n * 10n ** 18n;

describe("Community deploy authority mode (SHI-232)", function () {
  this.timeout(900_000);

  const { ethers } = hre;

  async function deployFresh(
    overrides: Partial<CommunityDeployConfig>,
  ): Promise<{ communityId: number; addresses: CommunityStackAddresses; config: CommunityDeployConfig; deployer: string }> {
    const [deployer] = await ethers.getSigners();
    const config = {
      ...defaultCommunityDeployConfig(deployer.address),
      communityName: "Authority Mode Community",
      treasuryVault: deployer.address,
      treasuryStableToken: await deployStableToken(deployer),
      juryVrfWrapper: await deployMockVrfWrapper(deployer),
      supportedTokens: [deployer.address],
      allowLegacyEoaTreasury: true, // the local Hardhat network has no canonical Safe (see communityDeploySafe.test.ts)
      ...overrides,
    };
    const { communityId, addresses } = await deployCommunityStack(config);
    return { communityId, addresses, config, deployer: deployer.address };
  }

  async function authority(addresses: CommunityStackAddresses, deployer: string) {
    const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
    const adminRole = await accessManager.ADMIN_ROLE();
    const timelock = await ethers.getContractAt("ShiftTimelockController", addresses.timelock);
    const token = await ethers.getContractAt("MembershipTokenERC20Votes", addresses.membershipToken);
    const [deployerAdmin] = await accessManager.hasRole(adminRole, deployer);
    const [timelockAdmin] = await accessManager.hasRole(adminRole, addresses.timelock);
    return {
      deployerAdmin,
      timelockAdmin,
      deployerTimelockAdmin: await timelock.hasRole(await timelock.DEFAULT_ADMIN_ROLE(), deployer),
      totalSupply: await token.totalSupply(),
      accessManager,
      adminRole,
      token,
    };
  }

  describe("env parsing and mode resolution", function () {
    it("treats unset or empty INITIAL_MEMBERSHIP_TOKENS as 0", function () {
      expect(parseInitialMembershipTokens(undefined)).to.equal(0n);
      expect(parseInitialMembershipTokens("")).to.equal(0n);
      expect(parseInitialMembershipTokens("42")).to.equal(42n);
    });

    it("parses HANDOFF_TO_GOVERNANCE as an optional boolean", function () {
      expect(parseHandoffFlag(undefined)).to.equal(undefined);
      expect(parseHandoffFlag("")).to.equal(undefined);
      expect(parseHandoffFlag("true")).to.equal(true);
      expect(parseHandoffFlag("false")).to.equal(false);
      expect(() => parseHandoffFlag("maybe")).to.throw(/HANDOFF_TO_GOVERNANCE/);
    });

    it("defaults to admin-managed with no founder power and governance-managed with it", function () {
      const base = defaultCommunityDeployConfig("0x0000000000000000000000000000000000000001");
      expect(resolveAuthorityMode({ ...base, initialMembershipTokens: 0n })).to.equal("admin-managed");
      expect(resolveAuthorityMode({ ...base, initialMembershipTokens: 1n })).to.equal("governance-managed");
      expect(resolveAuthorityMode({ ...base, initialMembershipTokens: 1n, handoffToGovernance: false })).to.equal(
        "admin-managed",
      );
    });

    it("fails early when a handoff is explicitly requested without founder power", function () {
      const base = defaultCommunityDeployConfig("0x0000000000000000000000000000000000000001");
      expect(() => resolveAuthorityMode({ ...base, initialMembershipTokens: 0n, handoffToGovernance: true })).to.throw(
        /INITIAL_MEMBERSHIP_TOKENS/,
      );
    });
  });

  describe("treasury guardians (SHI-246)", function () {
    const GUARDIAN_ROLE = 18n;

    it("defaults to the founder, accepts an empty list and deduplicates", function () {
      const a = "0x0000000000000000000000000000000000000001";
      const b = "0x0000000000000000000000000000000000000002";
      const base = defaultCommunityDeployConfig(a);
      expect(resolveTreasuryGuardians(base)).to.deep.equal([a]);
      expect(resolveTreasuryGuardians({ ...base, treasuryGuardians: [] })).to.deep.equal([]);
      expect(resolveTreasuryGuardians({ ...base, treasuryGuardians: [b, b.toUpperCase().replace("0X", "0x")] })).to.deep.equal([b]);
    });

    it("grants the guardian role to the configured accounts and VERIFY fails when a grant is missing", async function () {
      const [, extra] = await ethers.getSigners();
      const { communityId, addresses, config, deployer } = await deployFresh({
        initialMembershipTokens: 0n,
        treasuryGuardians: [],
      });
      await wireCommunityRoles(communityId, addresses, { ...config, treasuryGuardians: [extra.address] });
      const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
      expect((await accessManager.hasRole(GUARDIAN_ROLE, extra.address))[0]).to.equal(true);
      expect((await accessManager.hasRole(GUARDIAN_ROLE, deployer))[0], "no implicit guardian beyond config").to.equal(false);

      expect(await verifyCommunityDeployment(communityId, addresses, deployer, [extra.address])).to.equal("admin-managed");
      let error: unknown;
      try {
        await verifyCommunityDeployment(communityId, addresses, deployer, [deployer]);
      } catch (e) {
        error = e;
      }
      expect(String(error)).to.match(/missing TREASURY_GUARDIAN_ROLE/);
    });
  });

  describe("amount 0 (admin-managed)", function () {
    it("leaves the deployer as AccessManager admin, does not hand off, and verifies", async function () {
      const { communityId, addresses, config, deployer } = await deployFresh({ initialMembershipTokens: 0n });

      const mode = await wireCommunityRoles(communityId, addresses, config);
      expect(mode).to.equal("admin-managed");

      const state = await authority(addresses, deployer);
      expect(state.deployerAdmin, "deployer keeps ADMIN_ROLE").to.equal(true);
      expect(state.timelockAdmin, "timelock has not received ADMIN_ROLE yet").to.equal(false);
      expect(state.deployerTimelockAdmin, "deployer keeps timelock DEFAULT_ADMIN_ROLE").to.equal(true);
      expect(state.totalSupply).to.equal(0n);

      expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal("admin-managed");
    });

    it("rejects an explicit handoff without founder power before changing anything", async function () {
      const { communityId, addresses, config, deployer } = await deployFresh({ initialMembershipTokens: 0n });

      let error: unknown;
      try {
        await wireCommunityRoles(communityId, addresses, { ...config, handoffToGovernance: true });
      } catch (e) {
        error = e;
      }
      expect(String(error)).to.match(/INITIAL_MEMBERSHIP_TOKENS/);

      const state = await authority(addresses, deployer);
      expect(state.deployerAdmin).to.equal(true);
      expect(state.timelockAdmin).to.equal(false);
    });

    it("can be handed off later: refuses with zero supply, succeeds after founder mint", async function () {
      const { communityId, addresses, config, deployer } = await deployFresh({ initialMembershipTokens: 0n });
      await wireCommunityRoles(communityId, addresses, config);
      const { accessManager } = await authority(addresses, deployer);
      await (await accessManager.grantRole(Roles.MEMBERSHIP_TOKEN_MINTER_ROLE, deployer, 0)).wait();
      const sent = await ethers.provider.getTransactionCount(deployer);

      let error: unknown;
      try {
        await handoffCommunityToGovernance(addresses, communityId);
      } catch (e) {
        error = e;
      }
      expect(String(error)).to.match(/founder|totalSupply|voting power/i);
      expect((await authority(addresses, deployer)).deployerAdmin).to.equal(true);
      expect(await ethers.provider.getTransactionCount(deployer), "refused before any transaction (SHI-337)").to.equal(sent);
      expect((await accessManager.hasRole(Roles.MEMBERSHIP_TOKEN_MINTER_ROLE, deployer))[0], "the deployer can still mint").to.equal(true);

      await mintFounderTokens(addresses, config.founderAddress, FOUNDER_TOKENS);
      await handoffCommunityToGovernance(addresses, communityId);

      const state = await authority(addresses, deployer);
      expect(state.deployerAdmin).to.equal(false);
      expect(state.timelockAdmin).to.equal(true);
      expect(state.deployerTimelockAdmin).to.equal(false);
      expect(state.totalSupply).to.equal(FOUNDER_TOKENS);
      expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal("governance-managed");
    });

    it("does not mint the founder tokens again after the founder transferred some away", async function () {
      const { communityId, addresses, config, deployer } = await deployFresh({ initialMembershipTokens: 0n });
      await wireCommunityRoles(communityId, addresses, config);
      const [founder, other] = await ethers.getSigners();
      expect(config.founderAddress).to.equal(founder.address);
      const token = await ethers.getContractAt("MembershipTokenERC20Votes", addresses.membershipToken, founder);

      expect(await mintFounderTokensOnce(addresses, config.founderAddress, FOUNDER_TOKENS)).to.equal(true);
      await (await token.transfer(other.address, 1n)).wait();

      expect(await mintFounderTokensOnce(addresses, config.founderAddress, FOUNDER_TOKENS)).to.equal(false);
      expect(await token.totalSupply()).to.equal(FOUNDER_TOKENS);
    });

    it("verification rejects an ambiguous state (deployer and timelock both admin)", async function () {
      const { communityId, addresses, config, deployer } = await deployFresh({ initialMembershipTokens: 0n });
      await wireCommunityRoles(communityId, addresses, config);

      const state = await authority(addresses, deployer);
      await (await state.accessManager.grantRole(state.adminRole, addresses.timelock, 0)).wait();

      let error: unknown;
      try {
        await verifyCommunityDeployment(communityId, addresses, deployer);
      } catch (e) {
        error = e;
      }
      expect(String(error)).to.match(/ambiguous|both/i);
    });
  });

  describe("amount greater than 0 (governance-managed)", function () {
    it("mints the founder before the handoff, then hands off and verifies", async function () {
      const { communityId, addresses, config, deployer } = await deployFresh({
        initialMembershipTokens: FOUNDER_TOKENS,
      });

      const mode = await wireCommunityRoles(communityId, addresses, config);
      expect(mode).to.equal("governance-managed");

      const state = await authority(addresses, deployer);
      expect(state.totalSupply).to.equal(FOUNDER_TOKENS);
      expect(await state.token.balanceOf(config.founderAddress)).to.equal(FOUNDER_TOKENS);
      expect(await state.token.getVotes(config.founderAddress), "founder can vote immediately").to.equal(FOUNDER_TOKENS);
      expect(state.deployerAdmin).to.equal(false);
      expect(state.timelockAdmin).to.equal(true);
      expect(state.deployerTimelockAdmin).to.equal(false);

      expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal("governance-managed");
    });
  });
});
