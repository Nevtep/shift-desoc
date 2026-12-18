import { deployStableToken } from "../../scripts/hardhat/local-stable-token";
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

  async function expectVerifyError(communityId: number, addresses: any, deployer: string, match: RegExp, arbitrator?: string) {
    let error: unknown;
    try {
      await verifyCommunityDeployment(communityId, addresses, deployer, undefined, arbitrator);
    } catch (e) {
      error = e;
    }
    expect(String(error)).to.match(match);
  }

  it("re-runs role wiring after a partial run without minting the founder twice", async function () {
    const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: FOUNDER_TOKENS });
    await wireCommunityRoles(communityId, addresses, { ...config, handoffToGovernance: false });

    expect(await wireCommunityRoles(communityId, addresses, config)).to.equal("governance-managed");

    const token = await ethers.getContractAt("MembershipTokenERC20Votes", addresses.membershipToken);
    expect(await token.balanceOf(config.founderAddress)).to.equal(FOUNDER_TOKENS);
    expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal("governance-managed");
  });

  it("leaves the deployer without minting power when an earlier run died holding it", async function () {
    const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: FOUNDER_TOKENS });
    const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
    await (await accessManager.grantRole(Roles.MEMBERSHIP_TOKEN_MINTER_ROLE, deployer, 0)).wait();

    await wireCommunityRoles(communityId, addresses, config);

    const [held] = await accessManager.hasRole(Roles.MEMBERSHIP_TOKEN_MINTER_ROLE, deployer);
    expect(held).to.equal(false);
  });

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

  it("wires commerce (SHI-290/SHI-295): routable USDC, housing connected to the store, Marketplace as dispute receiver, no jury, no arbitrator by default", async function () {
    const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: 0n });
    await wireCommunityRoles(communityId, addresses, config);
    const router = await ethers.getContractAt("RevenueRouter", addresses.revenueRouter);
    expect(await router.supportedTokens(config.treasuryStableToken)).to.equal(true);
    const catalog = await ethers.getContractAt("StoreCatalog", addresses.storeCatalog);
    expect(await catalog.communityActive()).to.equal(true);
    expect(await catalog.stockProviders(addresses.housingManager)).to.equal(true);
    const disputes = await ethers.getContractAt("CommerceDisputes", addresses.commerceDisputes);
    expect(await disputes.disputeReceiver()).to.equal(addresses.marketplace);
    expect(await disputes.arbitrator()).to.equal(ethers.ZeroAddress);
    const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
    const [juryRole] = await accessManager.hasRole(Roles.VERIFIER_MANAGER_CALLER_ROLE, addresses.commerceDisputes);
    expect(juryRole).to.equal(false);
    expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal("admin-managed");

    // VERIFY catches each gap
    await (await router.setSupportedToken(config.treasuryStableToken, false)).wait();
    await expectVerifyError(communityId, addresses, deployer, /RevenueRouter does not support the store payment token/);
    await (await router.setSupportedToken(config.treasuryStableToken, true)).wait();
    await (await disputes.setDisputeReceiver(ethers.ZeroAddress)).wait();
    await expectVerifyError(communityId, addresses, deployer, /dispute receiver is not the Marketplace/);
  });

  it("sets the optional arbitrator only when one is configured", async function () {
    const arbitrator = await deployStableToken((await ethers.getSigners())[0]); // any contract: the address is only stored
    const { communityId, addresses, config, deployer } = await deploy({
      initialMembershipTokens: 0n,
      commerceArbitrator: arbitrator,
    });
    await wireCommunityRoles(communityId, addresses, config);
    const disputes = await ethers.getContractAt("CommerceDisputes", addresses.commerceDisputes);
    expect(await disputes.arbitrator()).to.equal(arbitrator);
    await verifyCommunityDeployment(communityId, addresses, deployer, undefined, arbitrator);
    await expectVerifyError(communityId, addresses, deployer, /arbitrator differs/, deployer);
  });


  // SHI-327 R-07: the admin wallet keeps CREDENTIAL_MANAGER_APPROVER_ROLE while the community is Admin-managed.
  const APPROVER_ROLE = 16n;

  it("admin-managed keeps role 16 on the admin wallet with no delay; VERIFY names the grant when it is missing", async function () {
    const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: 0n });
    await wireCommunityRoles(communityId, addresses, config);
    const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
    const [held, delay] = await accessManager.hasRole(APPROVER_ROLE, deployer);
    expect([held, delay]).to.deep.equal([true, 0n]);

    await (await accessManager.revokeRole(APPROVER_ROLE, deployer)).wait();
    await expectVerifyError(
      communityId,
      addresses,
      deployer,
      new RegExp(`cast send ${addresses.accessManager} "grantRole\\(uint64,address,uint32\\)" 16 ${deployer} 0`),
    );
  });

  it("the governance handoff takes role 16 away from the deployer", async function () {
    const { communityId, addresses, config, deployer } = await deploy({
      initialMembershipTokens: FOUNDER_TOKENS,
      handoffToGovernance: false,
    });
    expect(await wireCommunityRoles(communityId, addresses, config)).to.equal("admin-managed");
    await handoffCommunityToGovernance(addresses, communityId);
    const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
    const [held] = await accessManager.hasRole(APPROVER_ROLE, deployer);
    expect(held).to.equal(false);
    expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal("governance-managed");
  });

});
