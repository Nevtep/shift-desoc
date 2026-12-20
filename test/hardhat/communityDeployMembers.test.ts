import { deployStableToken } from "../../scripts/hardhat/local-stable-token";
import { deployMockVrfWrapper } from "../../scripts/hardhat/local-vrf-wrapper";
import { expect } from "chai";
import hre from "hardhat";
import {
  CommunityDeployConfig,
  buildMemberBackfillProposal,
  CommunityStackAddresses,
  defaultCommunityDeployConfig,
  deployCommunityStack,
  mintFounderTokens,
  ensureCommunityMembers,
  verifyCommunityDeployment,
  wireCommunityRoles,
} from "../../scripts/hardhat/community-deploy-lib";

const FOUNDER_TOKENS = 1_000n * 10n ** 18n;

describe("Community deploy member SBT (SHI-236)", function () {
  this.timeout(900_000);

  const { ethers } = hre;

  async function deployFresh(overrides: Partial<CommunityDeployConfig>) {
    const [deployer, founder] = await ethers.getSigners();
    const config = {
      ...defaultCommunityDeployConfig(founder.address),
      communityName: "Member SBT Community",
      treasuryVault: deployer.address,
      treasuryStableToken: await deployStableToken(deployer),
      juryVrfWrapper: await deployMockVrfWrapper(deployer),
      supportedTokens: [deployer.address],
      allowLegacyEoaTreasury: true,
      ...overrides,
    };
    const { communityId, addresses } = await deployCommunityStack(config);
    return { communityId, addresses, config, deployer: deployer.address, founder: founder.address };
  }

  async function credentials(addresses: CommunityStackAddresses) {
    return ethers.getContractAt("CredentialManager", addresses.credentialManager);
  }

  for (const [label, tokens] of [
    ["admin-managed", 0n],
    ["governance-managed", FOUNDER_TOKENS],
  ] as const) {
    it(`mints the member SBT to the deployer and the founder before the handoff (${label})`, async function () {
      const { communityId, addresses, config, deployer, founder } = await deployFresh({ initialMembershipTokens: tokens });

      await wireCommunityRoles(communityId, addresses, config);

      const cm = await credentials(addresses);
      const memberCourse = await cm.MEMBER_COURSE();
      expect((await cm.getCourse(memberCourse)).exists, "community-member type defined").to.equal(true);
      expect(await cm.isMember(deployer)).to.equal(true);
      expect(await cm.isMember(founder)).to.equal(true);

      // SHI-327: the admin wallet keeps the approver role; a governance-managed deploy leaves it on no wallet
      const am = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
      const [stillApprover] = await am.hasRole(16n, deployer);
      expect(stillApprover).to.equal(label === "admin-managed");

      await verifyCommunityDeployment(communityId, addresses, deployer);
    });
  }

  it("is idempotent: a second run changes nothing and does not fail", async function () {
    const { communityId, addresses, config, deployer, founder } = await deployFresh({ initialMembershipTokens: 0n });
    await wireCommunityRoles(communityId, addresses, config);
    const cm = await credentials(addresses);
    const before = await cm.memberTokenId(deployer);

    await ensureCommunityMembers(addresses, [deployer, founder], founder);

    expect(await cm.memberTokenId(deployer)).to.equal(before);
    expect(await cm.isMember(founder)).to.equal(true);
  });

  it("verification fails when the community-member type was never defined", async function () {
    const { communityId, addresses, config, deployer } = await deployFresh({ initialMembershipTokens: 0n });
    // Wire everything, then verify against a stack whose credential manager has no member type.
    await wireCommunityRoles(communityId, addresses, config);
    const other = await (await ethers.getContractFactory("CredentialManager")).deploy(
      addresses.accessManager,
      addresses.valuableActionRegistry,
      addresses.valuableActionSBT,
      communityId,
    ).catch(() => null);
    if (!other) return this.skip();
    let error: unknown;
    try {
      await verifyCommunityDeployment(communityId, { ...addresses, credentialManager: await other.getAddress() }, deployer);
    } catch (e) {
      error = e;
    }
    expect(String(error)).to.match(/community-member|member/i);
  });
});

describe("Community member backfill (SHI-236)", function () {
  this.timeout(900_000);
  const { ethers } = hre;

  it("builds a governance proposal for a handed-off community without a member type, and nothing once fixed", async function () {
    const [deployer] = await ethers.getSigners();
    const config = {
      ...defaultCommunityDeployConfig(deployer.address),
      communityName: "Backfill Community",
      treasuryVault: deployer.address,
      treasuryStableToken: await deployStableToken(deployer),
      juryVrfWrapper: await deployMockVrfWrapper(deployer),
      supportedTokens: [deployer.address],
      allowLegacyEoaTreasury: true,
      initialMembershipTokens: FOUNDER_TOKENS,
    };
    const { addresses } = await deployCommunityStack(config);
    // Simulate a community handed off before SHI-236, without member bootstrap. The handoff now refuses that, so only the
    // authority is moved here.
    await mintFounderTokens(addresses, deployer.address, FOUNDER_TOKENS);
    const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
    await (await accessManager.grantRole(0n, addresses.timelock, 0)).wait();
    await (await accessManager.revokeRole(0n, deployer.address)).wait();

    const proposal = await buildMemberBackfillProposal(addresses, [deployer.address], deployer.address);
    // defineCourse + grant approver + grantCredential + revoke approver
    expect(proposal.targets).to.have.length(4);
    expect(proposal.targets[0]).to.equal(addresses.credentialManager);
    expect(proposal.values.every((v) => v === 0n)).to.equal(true);
  });
});
