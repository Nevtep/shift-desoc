import { deployStableToken } from "../../scripts/hardhat/local-stable-token";
import { expect } from "chai";
import hre from "hardhat";
import {
  CommunityDeployConfig,
  defaultCommunityDeployConfig,
  deployCommunityStack,
  verifyCommunityDeployment,
  wireCommunityRoles,
} from "../../scripts/hardhat/community-deploy-lib";
import { Roles } from "../../scripts/roles";

const { ethers } = hre;
const FOUNDER_TOKENS = 1_000n * 10n ** 18n;

// Freeze gate: wiring the merged A1/A2/A3 contracts requires explicit deploy-time calls and handoff steps.
describe("Community deploy freeze wiring", function () {
  this.timeout(900_000);

  async function deploy(overrides: Partial<CommunityDeployConfig> = {}) {
    const [deployer] = await ethers.getSigners();
    const config: CommunityDeployConfig = {
      ...defaultCommunityDeployConfig(deployer.address),
      communityName: "Freeze Wiring",
      allowLegacyEoaTreasury: true,
      treasuryVault: deployer.address,
      treasuryStableToken: await deployStableToken(deployer),
      supportedTokens: [deployer.address],
      ...overrides,
    };
    const { communityId, addresses } = await deployCommunityStack(config);
    return { communityId, addresses, config, deployer: deployer.address };
  }

  it("grants Engagements the registry issuer role (SHI-284: verified engagements mint through the registry)", async function () {
    const { communityId, addresses, config } = await deploy({ initialMembershipTokens: 0n });
    await wireCommunityRoles(communityId, addresses, config);
    const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
    const [granted] = await accessManager.hasRole(Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE, addresses.engagements);
    expect(granted).to.equal(true);
  });

  it("points CohortRegistry and HousingManager at the ParamController and the housing treasury at the vault", async function () {
    const { communityId, addresses, config } = await deploy({ initialMembershipTokens: 0n });
    await wireCommunityRoles(communityId, addresses, config);
    const cohortRegistry = await ethers.getContractAt("CohortRegistry", addresses.cohortRegistry);
    expect(await cohortRegistry.paramController()).to.equal(addresses.paramController);
    const housing = await ethers.getContractAt("HousingManager", addresses.housingManager);
    expect(await housing.paramController()).to.equal(addresses.paramController);
    expect(await housing.communityTreasury()).to.equal(config.treasuryVault);
  });

  it("governance handoff moves the community-registry admin and the member-course verifier to the timelock", async function () {
    const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: FOUNDER_TOKENS });
    expect(await wireCommunityRoles(communityId, addresses, config)).to.equal("governance-managed");

    const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);
    expect(await registry.communityAdmins(communityId, addresses.timelock)).to.equal(true);
    expect(await registry.communityAdmins(communityId, deployer)).to.equal(false);
    expect(await registry.communityAdminCount(communityId)).to.equal(1n);

    const credentials = await ethers.getContractAt("CredentialManager", addresses.credentialManager);
    const course = await credentials.getCourse(await credentials.MEMBER_COURSE());
    expect(course.verifier).to.equal(addresses.timelock);

    expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal("governance-managed");
  });

  it("VERIFY fails when the creator is still a registry admin next to the timelock", async function () {
    const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: FOUNDER_TOKENS });
    await wireCommunityRoles(communityId, addresses, config);
    await hre.network.provider.send("hardhat_setBalance", [addresses.timelock, "0xde0b6b3a7640000"]);
    await hre.network.provider.send("hardhat_impersonateAccount", [addresses.timelock]);
    const asTimelock = await ethers.getSigner(addresses.timelock);
    const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry, asTimelock);
    await (await registry.grantCommunityAdmin(communityId, deployer)).wait();
    await hre.network.provider.send("hardhat_stopImpersonatingAccount", [addresses.timelock]);

    let error: unknown;
    try {
      await verifyCommunityDeployment(communityId, addresses, deployer);
    } catch (e) {
      error = e;
    }
    expect(String(error)).to.match(/still a CommunityRegistry admin/);
  });
});
