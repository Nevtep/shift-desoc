import { deployStableToken } from "../../scripts/hardhat/local-stable-token";
import { deployMockVrfWrapper } from "../../scripts/hardhat/local-vrf-wrapper";
import { expect } from "chai";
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
      juryVrfWrapper: await deployMockVrfWrapper(deployer),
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

  it("wires the investor contracts (SHI-333): registry router, cohort manager and approval, Marketplace approval, role 22, 50/50 policy", async function () {
    const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: 0n });
    expect(addresses.investorApproval).to.match(/^0x[0-9a-fA-F]{40}$/);
    await wireCommunityRoles(communityId, addresses, config);
    const registry = await ethers.getContractAt("CohortRegistry", addresses.cohortRegistry);
    expect(await registry.revenueRouter()).to.equal(addresses.revenueRouter);
    expect(await registry.cohortManager()).to.equal(addresses.investmentCohortManager);
    expect(await registry.investorApproval()).to.equal(addresses.investorApproval);
    const marketplace = await ethers.getContractAt("Marketplace", addresses.marketplace);
    expect(await marketplace.investorApproval()).to.equal(addresses.investorApproval);
    expect(await marketplace.revenueRouter()).to.equal(addresses.revenueRouter);
    const approval = await ethers.getContractAt("InvestorApproval", addresses.investorApproval);
    expect(await approval.cohortRegistry()).to.equal(addresses.cohortRegistry);
    const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
    const [objectionRole] = await accessManager.hasRole(Roles.INVESTOR_APPROVAL_OBJECTION_ROLE, addresses.marketplace);
    expect(objectionRole).to.equal(true);
    const selector = approval.interface.getFunction("openObjection")!.selector;
    expect(await accessManager.getTargetFunctionRole(addresses.investorApproval, selector)).to.equal(
      Roles.INVESTOR_APPROVAL_OBJECTION_ROLE,
    );
    const params = await ethers.getContractAt("ParamController", addresses.paramController);
    const [cap, work] = await params.getRevenuePolicy(communityId);
    expect([cap, work]).to.deep.equal([5000n, 5000n]);
    const manager = await ethers.getContractAt("InvestmentCohortManager", addresses.investmentCohortManager);
    expect(await manager.arbitrator()).to.equal(ethers.ZeroAddress);
    expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal("admin-managed");

    // Re-running the wiring sends no investor setter twice (setInvestorApproval reverts "Already set" if it did)
    expect(await wireCommunityRoles(communityId, addresses, config)).to.equal("admin-managed");

    // VERIFY catches a registry router that is not the community router
    await (await registry.setRevenueRouter(addresses.marketplace)).wait();
    await expectVerifyError(communityId, addresses, deployer, /CohortRegistry revenue router is not the community RevenueRouter/);
    await (await registry.setRevenueRouter(addresses.revenueRouter)).wait();
    await (await accessManager.revokeRole(Roles.INVESTOR_APPROVAL_OBJECTION_ROLE, addresses.marketplace)).wait();
    await expectVerifyError(communityId, addresses, deployer, /Marketplace missing INVESTOR_APPROVAL_OBJECTION_ROLE/);
  });

  it("writes the configured investor cap and work share at bootstrap", async function () {
    const { communityId, addresses } = await deploy({ initialMembershipTokens: 0n, investorShareCapBps: 3000, workShareBps: 7000 });
    const params = await ethers.getContractAt("ParamController", addresses.paramController);
    const [cap, work] = await params.getRevenuePolicy(communityId);
    expect([cap, work]).to.deep.equal([3000n, 7000n]);
  });

  it("sets the optional investment arbitrator only when one is configured", async function () {
    const arbitrator = await deployStableToken((await ethers.getSigners())[0]); // any contract: the address is only stored
    const { communityId, addresses, config, deployer } = await deploy({
      initialMembershipTokens: 0n,
      investmentArbitrator: arbitrator,
    });
    await wireCommunityRoles(communityId, addresses, config);
    const manager = await ethers.getContractAt("InvestmentCohortManager", addresses.investmentCohortManager);
    expect(await manager.arbitrator()).to.equal(arbitrator);
    await verifyCommunityDeployment(communityId, addresses, deployer, undefined, undefined, arbitrator);
    let error: unknown;
    try {
      await verifyCommunityDeployment(communityId, addresses, deployer, undefined, undefined, deployer);
    } catch (e) {
      error = e;
    }
    expect(String(error)).to.match(/InvestmentCohortManager arbitrator differs from INVESTMENT_ARBITRATOR/);
  });

  describe("membership invites (SHI-337)", function () {
    const KEY = ethers.id("membershipInvites");
    const APPROVER = Roles.CREDENTIAL_MANAGER_APPROVER_ROLE;

    it("deploys, registers and records the module, and a member can invite another wallet", async function () {
      const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: 0n });
      const invites = await ethers.getContractAt("MembershipInvites", addresses.membershipInvites);
      expect(await invites.credentials()).to.equal(addresses.credentialManager);
      expect(await invites.params()).to.equal(addresses.paramController);
      expect(Number(await invites.communityId())).to.equal(communityId);
      expect(loadDeploymentFile()?.addresses.membershipInvites).to.equal(addresses.membershipInvites);

      await wireCommunityRoles(communityId, addresses, config);
      const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);
      const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
      expect(await registry.extensionModules(communityId, KEY)).to.equal(addresses.membershipInvites);
      const [held, delay] = await accessManager.hasRole(APPROVER, addresses.membershipInvites);
      expect([held, Number(delay)]).to.deep.equal([true, 0]);
      expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal("admin-managed");

      const invitee = (await ethers.getSigners())[5];
      await (await invites.invite(invitee.address)).wait();
      await (await (invites.connect(invitee) as any).accept()).wait();
      const credentials = await ethers.getContractAt("CredentialManager", addresses.credentialManager);
      expect(await credentials.isMember(invitee.address)).to.equal(true);

      // a resumed wiring finds it done
      const from = (await ethers.provider.getBlockNumber()) + 1;
      await wireCommunityRoles(communityId, addresses, config);
      expect(await registry.queryFilter(registry.filters.ModuleAddressUpdated(), from)).to.have.length(0);
      expect(await accessManager.queryFilter(accessManager.filters.RoleGranted(APPROVER, addresses.membershipInvites), from)).to.have.length(0);
    });

    it("stops a record without the module; VERIFY catches each gap and the handoff refuses to start", async function () {
      const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: FOUNDER_TOKENS });
      const attempt = async (run: () => Promise<unknown>) => run().then(() => "", (error: unknown) => String(error));
      const without = { ...addresses, membershipInvites: undefined } as any;
      expect(await attempt(() => wireCommunityRoles(communityId, without, config))).to.match(/MembershipInvites is not deployed/);

      await wireCommunityRoles(communityId, addresses, { ...config, handoffToGovernance: false });
      const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);
      const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
      await expectVerifyError(communityId, without, deployer, /no MembershipInvites/);

      await (await registry.setExtensionModule(communityId, KEY, addresses.marketplace)).wait();
      await expectVerifyError(communityId, addresses, deployer, /MembershipInvites is not registered/);
      await (await registry.setExtensionModule(communityId, KEY, addresses.membershipInvites)).wait();

      const foreign = await (await ethers.getContractFactory("MembershipInvites")).deploy(addresses.credentialManager, addresses.paramController, communityId + 1);
      await (await registry.setExtensionModule(communityId, KEY, await foreign.getAddress())).wait();
      await expectVerifyError(communityId, { ...addresses, membershipInvites: await foreign.getAddress() }, deployer, /MembershipInvites belongs to another community/);
      await (await registry.setExtensionModule(communityId, KEY, addresses.membershipInvites)).wait();

      await (await accessManager.revokeRole(APPROVER, addresses.membershipInvites)).wait();
      await expectVerifyError(communityId, addresses, deployer, /MembershipInvites missing CREDENTIAL_MANAGER_APPROVER_ROLE/);
      expect(await attempt(() => handoffCommunityToGovernance(addresses, communityId))).to.match(/MembershipInvites missing/);
      expect((await accessManager.hasRole(0n, deployer))[0], "the deployer can still fix it").to.equal(true);
      expect((await accessManager.hasRole(0n, addresses.timelock))[0]).to.equal(false);
    });
  });

  describe("work offers (SHI-337)", function () {
    const KEY = ethers.id("workOffers");
    const publishSelector = async () => (await ethers.getContractFactory("WorkOffers")).interface.getFunction("publish")!.selector;

    it("registers the module and lets the treasury publish; without an arbitrator the deploy ends and says so", async function () {
      const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: 0n });
      const offers = await ethers.getContractAt("WorkOffers", addresses.workOffers);
      expect(Number(await offers.communityId())).to.equal(communityId);
      expect(await offers.communityRegistry()).to.equal(addresses.communityRegistry);
      expect(await offers.permissions()).to.equal(addresses.sbtPermissions);
      expect(await offers.authority()).to.equal(addresses.accessManager);

      const lines: string[] = [];
      const log = console.log;
      console.log = (...args: unknown[]) => void lines.push(args.join(" "));
      try {
        await wireCommunityRoles(communityId, addresses, config);
      } finally {
        console.log = log;
      }
      expect(lines.join("\n")).to.match(/No work offer can be published yet.*WORK_OFFERS_ARBITRATOR/);

      const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);
      expect(await registry.extensionModules(communityId, KEY)).to.equal(addresses.workOffers);
      const adapter = await ethers.getContractAt("TreasuryAdapter", addresses.treasuryAdapter);
      expect(await adapter.callAllowed(addresses.workOffers, await publishSelector())).to.equal(true);
      expect(await offers.arbitrator()).to.equal(ethers.ZeroAddress);
      expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal("admin-managed");

      // Only the authority sets the arbitrator and pauses
      const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
      for (const fn of ["setArbitrator", "pause", "unpause"]) {
        const selector = offers.interface.getFunction(fn as "pause")!.selector;
        expect(await accessManager.getTargetFunctionRole(addresses.workOffers, selector), fn).to.equal(0n);
      }
    });

    it("sends nothing that the chain already shows when the wiring runs again", async function () {
      const arbitrator = await deployStableToken((await ethers.getSigners())[0]);
      const { communityId, addresses, config } = await deploy({ initialMembershipTokens: 0n, workOffersArbitrator: arbitrator });
      await wireCommunityRoles(communityId, addresses, config);
      const from = (await ethers.provider.getBlockNumber()) + 1;
      await wireCommunityRoles(communityId, addresses, config);

      const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);
      const adapter = await ethers.getContractAt("TreasuryAdapter", addresses.treasuryAdapter);
      const offers = await ethers.getContractAt("WorkOffers", addresses.workOffers);
      expect(await registry.queryFilter(registry.filters.ModuleAddressUpdated(), from)).to.have.length(0);
      expect(await offers.queryFilter(offers.filters.ArbitratorUpdated(), from)).to.have.length(0);
      const policies = await adapter.queryFilter(adapter.filters.PolicyUpdated(), from);
      expect(policies.filter((event: any) => event.args.target === addresses.workOffers)).to.have.length(0);
    });

    it("sets the optional arbitrator, refuses a wallet, and VERIFY compares it with WORK_OFFERS_ARBITRATOR", async function () {
      const arbitrator = await deployStableToken((await ethers.getSigners())[0]); // any contract: the address is only stored
      const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: 0n });
      let refused: unknown;
      try {
        await wireCommunityRoles(communityId, addresses, { ...config, workOffersArbitrator: deployer });
      } catch (e) {
        refused = e;
      }
      expect(String(refused)).to.match(/Work offers arbitrator 0x[0-9a-fA-F]{40} has no contract code/);

      await wireCommunityRoles(communityId, addresses, { ...config, workOffersArbitrator: arbitrator });
      const offers = await ethers.getContractAt("WorkOffers", addresses.workOffers);
      expect(await offers.arbitrator()).to.equal(arbitrator);
      const verify = (expected: string) =>
        verifyCommunityDeployment(communityId, addresses, deployer, undefined, undefined, undefined, expected);
      await verify(arbitrator);
      let error: unknown;
      try {
        await verify(deployer);
      } catch (e) {
        error = e;
      }
      expect(String(error)).to.match(/WorkOffers arbitrator differs from WORK_OFFERS_ARBITRATOR/);
    });

    it("VERIFY catches each gap, and the handoff refuses to start while one is open", async function () {
      const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: FOUNDER_TOKENS });
      await wireCommunityRoles(communityId, addresses, { ...config, handoffToGovernance: false });
      const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);
      const adapter = await ethers.getContractAt("TreasuryAdapter", addresses.treasuryAdapter);

      await expectVerifyError(communityId, { ...addresses, workOffers: undefined }, deployer, /no WorkOffers/);
      await (await registry.setExtensionModule(communityId, KEY, addresses.marketplace)).wait();
      await expectVerifyError(communityId, addresses, deployer, /WorkOffers is not registered/);
      await (await registry.setExtensionModule(communityId, KEY, addresses.workOffers)).wait();

      await (await adapter.setCallAllowed(addresses.workOffers, await publishSelector(), false)).wait();
      await expectVerifyError(communityId, addresses, deployer, /treasury cannot publish work offers/);
      let error: unknown;
      try {
        await handoffCommunityToGovernance(addresses, communityId);
      } catch (e) {
        error = e;
      }
      expect(String(error)).to.match(/treasury cannot publish work offers/);
      const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
      expect((await accessManager.hasRole(0n, deployer))[0], "the deployer can still fix it").to.equal(true);
      expect((await accessManager.hasRole(0n, addresses.timelock))[0]).to.equal(false);
    });
  });

  describe("the treasury may collect its sales revenue (SHI-352)", function () {
    it("registers only that call, sends nothing on a second run, and VERIFY and the handoff refuse to go on without it", async function () {
      const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: FOUNDER_TOKENS });
      const adminManaged = { ...config, handoffToGovernance: false };
      await wireCommunityRoles(communityId, addresses, adminManaged);
      const adapter = await ethers.getContractAt("TreasuryAdapter", addresses.treasuryAdapter);
      const router = await ethers.getContractAt("RevenueRouter", addresses.revenueRouter);
      const withdraw = router.interface.getFunction("withdrawTreasury")!.selector;
      const policies = async (from: number) =>
        (await adapter.queryFilter(adapter.filters.PolicyUpdated(), from)).filter((event: any) => event.args.target === addresses.revenueRouter);
      expect(await adapter.callAllowed(addresses.revenueRouter, withdraw)).to.equal(true);
      expect(await adapter.destinationAllowed(addresses.revenueRouter), "tokens sent to the router are lost").to.equal(false);
      expect(await policies(0)).to.have.length(1);

      const from = (await ethers.provider.getBlockNumber()) + 1;
      await wireCommunityRoles(communityId, addresses, adminManaged);
      expect(await policies(from)).to.have.length(0);
      expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal("admin-managed");

      // Registered, but the guard refuses calls to an allowed token
      await (await adapter.setTokenAllowed(addresses.revenueRouter, true)).wait();
      await expectVerifyError(communityId, addresses, deployer, /treasury cannot collect its sales revenue: .* is an allowed token/);
      await (await adapter.setTokenAllowed(addresses.revenueRouter, false)).wait();
      await (await adapter.setTokenAllowed(addresses.workOffers, true)).wait();
      await expectVerifyError(communityId, addresses, deployer, /treasury cannot publish work offers: .* is an allowed token/);
      await (await adapter.setTokenAllowed(addresses.workOffers, false)).wait();
      expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal("admin-managed");

      await (await adapter.setCallAllowed(addresses.revenueRouter, withdraw, false)).wait();
      const missing = /treasury cannot collect its sales revenue: TreasuryAdapter does not allow RevenueRouter\.withdrawTreasury/;
      await expectVerifyError(communityId, addresses, deployer, missing);
      let error: unknown;
      try {
        await handoffCommunityToGovernance(addresses, communityId);
      } catch (e) {
        error = e;
      }
      expect(String(error)).to.match(missing);
      const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
      expect((await accessManager.hasRole(0n, deployer))[0], "the deployer can still fix it").to.equal(true);
      expect((await accessManager.hasRole(0n, addresses.timelock))[0]).to.equal(false);
    });
  });

  describe("everything VERIFY requires is checked before the handoff (SHI-337)", function () {
    async function wired() {
      const stack = await deploy({ initialMembershipTokens: FOUNDER_TOKENS });
      await wireCommunityRoles(stack.communityId, stack.addresses, { ...stack.config, handoffToGovernance: false });
      return stack;
    }
    const attempt = async (run: () => Promise<unknown>) => run().then(() => "", (error: unknown) => String(error));
    /** The registry cannot unset a module, so its storage is cleared to look like a community that never had it. */
    async function forgetExtension(registry: any, communityId: number, key: string) {
      const at = await registry.getAddress();
      const current = await registry.extensionModules(communityId, key);
      const hash = (types: string[], values: unknown[]) => ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(types, values));
      for (let slot = 0; slot < 60; slot++) {
        const position = hash(["bytes32", "bytes32"], [key, hash(["uint256", "uint256"], [communityId, slot])]);
        if (BigInt(await ethers.provider.getStorage(at, position)) === BigInt(current)) {
          await hre.network.provider.send("hardhat_setStorageAt", [at, position, ethers.ZeroHash]);
        }
      }
      expect(await registry.extensionModules(communityId, key)).to.equal(ethers.ZeroAddress);
    }
    /** The refusal sends no transaction at all. */
    async function expectRefused(run: () => Promise<unknown>, match: RegExp) {
      const block = await ethers.provider.getBlockNumber();
      expect(await attempt(run)).to.match(match);
      expect(await ethers.provider.getBlockNumber()).to.equal(block);
    }

    it("an old record needs the explicit opt-in; then the handoff finishes and VERIFY warns instead of failing", async function () {
      const { communityId, addresses, deployer } = await wired();
      const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);
      const old = { ...addresses, membershipInvites: undefined, workOffers: undefined } as any;
      const optIn = { allowMissingModules: true };

      // the registry still lists them: the record is incomplete, not old, so the opt-in does not apply
      await expectRefused(() => handoffCommunityToGovernance(old, communityId, optIn), /registry lists MembershipInvites/);
      for (const key of ["membershipInvites", "workOffers"]) await forgetExtension(registry, communityId, ethers.id(key));
      await expectRefused(() => handoffCommunityToGovernance(old, communityId), /no MembershipInvites.*ALLOW_MISSING_MODULES/s);
      await expectRefused(
        () => handoffCommunityToGovernance({ ...old, membershipInvites: addresses.membershipInvites }, communityId),
        /MembershipInvites is not registered/,
      );

      await handoffCommunityToGovernance(old, communityId, optIn);
      const warnings: string[] = [];
      const warn = console.warn;
      console.warn = (...args: unknown[]) => void warnings.push(args.join(" "));
      try {
        process.env.ALLOW_MISSING_MODULES = "true";
        expect(await verifyCommunityDeployment(communityId, old, deployer)).to.equal("governance-managed");
      } finally {
        delete process.env.ALLOW_MISSING_MODULES;
        console.warn = warn;
      }
      expect(warnings.join("\n")).to.match(/no MembershipInvites[\s\S]*no WorkOffers/);
      await expectVerifyError(communityId, old, deployer, /no MembershipInvites/);
    });

    it("a record without JuryRandomness is accepted only for an Engagements that predates it", async function () {
      const { communityId, addresses, deployer } = await wired();
      const old = { ...addresses, juryRandomness: "" };
      const optIn = { allowMissingModules: true };

      await expectRefused(() => handoffCommunityToGovernance(old, communityId), /JuryRandomness is not deployed/);
      await expectRefused(() => handoffCommunityToGovernance(old, communityId, optIn), /no JuryRandomness, but this Engagements/);

      const selector = ethers.id("setJuryRandomness(address)").slice(2, 10);
      const code = await ethers.provider.getCode(addresses.engagements);
      await hre.network.provider.send("hardhat_setCode", [addresses.engagements, code.split(selector).join("ffffffff")]);
      await handoffCommunityToGovernance(old, communityId, optIn);
      await expectVerifyError(communityId, old, deployer, /JuryRandomness is not deployed/);
    });

    it("refuses before any transaction when another VERIFY check would fail afterwards", async function () {
      const { communityId, addresses, deployer } = await wired();
      const handoff = () => handoffCommunityToGovernance(addresses, communityId);
      const catalog = await ethers.getContractAt("StoreCatalog", addresses.storeCatalog);
      await (await catalog.setCommunityActive(false)).wait();
      await expectRefused(handoff, /StoreCatalog not activated/);
      await (await catalog.setCommunityActive(true)).wait();

      // a second registry admin would survive the transfer to the timelock
      const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);
      const other = (await ethers.getSigners())[6].address;
      await (await registry.grantCommunityAdmin(communityId, other)).wait();
      await expectRefused(handoff, /registry admin/i);
      await (await registry.revokeCommunityAdmin(communityId, other)).wait();

      await handoff();
      expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal("governance-managed");
    });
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
