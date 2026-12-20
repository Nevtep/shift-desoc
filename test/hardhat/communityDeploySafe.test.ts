import { deployStableToken } from "../../scripts/hardhat/local-stable-token";
import { deployMockVrfWrapper } from "../../scripts/hardhat/local-vrf-wrapper";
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
import { createSafeWrapReader } from "../../apps/web/lib/treasury/chain-readers";
import { buildRouterWithdrawAction } from "../../apps/web/lib/treasury/spend-builder";
import { SafeInfra, buildSetupData, completeSafeHandoff, execAsOwner, installTreasuryGuard, predictSafeAddress, provisionTreasurySafe, treasurySaltNonce } from "../../scripts/hardhat/safe-provisioning";

const { ethers } = hre;
const ART = "@safe-global/safe-smart-account/build/artifacts/contracts";
const FOUNDER_TOKENS = 1_000n * 10n ** 18n;
const GUARD_SLOT = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";

const failure = (run: Promise<unknown>) => run.then(() => "", (error) => String(error));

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
      treasuryStableToken: await deployStableToken(deployer),
      juryVrfWrapper: await deployMockVrfWrapper(deployer),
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

    const adapter = await ethers.getContractAt("TreasuryAdapter", addresses.treasuryAdapter);
    expect(await adapter.guard()).to.equal(addresses.treasuryGuard);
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

  it("SHI-349: does not give the Safe away when another wallet got a power of the timelock after the first check", async function () {
    const { communityId, addresses, config } = await deploy({ initialMembershipTokens: FOUNDER_TOKENS, handoffToGovernance: false });
    await wireCommunityRoles(communityId, addresses, config);
    const [deployer] = await ethers.getSigners();
    const stranger = ethers.Wallet.createRandom().address;
    const manager: any = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
    await (await manager.grantRole(11n, deployer.address, 0)).wait(); // the first transaction of the handoff revokes it
    await hre.network.provider.send("hardhat_setBalance", [addresses.timelock, "0xde0b6b3a7640000"]);
    const timelock = await ethers.getImpersonatedSigner(addresses.timelock);
    const controller: any = await ethers.getContractAt("ShiftTimelockController", addresses.timelock, timelock);
    const proposer = await controller.PROPOSER_ROLE();

    const rpc = hre.network.provider;
    const realSend = rpc.send;
    let granted = false;
    rpc.send = async function (method: string, params?: any[]) {
      const result = await realSend.call(rpc, method, params);
      if (method === "eth_sendTransaction" && !granted) {
        granted = true;
        await controller.grantRole(proposer, stranger);
      }
      return result;
    };
    try {
      expect(await failure(handoffCommunityToGovernance(addresses, communityId))).to.match(new RegExp(`${stranger} holds PROPOSER_ROLE`));
    } finally {
      rpc.send = realSend;
    }
    expect(await safeOf(addresses.treasurySafe!).getOwners()).to.deep.equal([deployer.address]);
    await (await controller.revokeRole(proposer, stranger)).wait();
    await handoffCommunityToGovernance(addresses, communityId);
    expect(await verifyCommunityDeployment(communityId, addresses, deployer.address)).to.equal("governance-managed");
  });

  it("SHI-337: a handoff interrupted after the Safe moved, or after the timelock got ADMIN, still finishes", async function () {
    for (const adminGranted of [false, true]) {
      const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: FOUNDER_TOKENS, handoffToGovernance: false });
      await wireCommunityRoles(communityId, addresses, config);
      const [signer] = await ethers.getSigners();
      await completeSafeHandoff({
        signer,
        safe: addresses.treasurySafe!,
        helper: addresses.safeHandoffHelper!,
        timelock: addresses.timelock,
        txOverrides: {},
      });
      if (adminGranted) {
        const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
        await (await accessManager.grantRole(0n, addresses.timelock, 0)).wait();
      }
      await handoffCommunityToGovernance(addresses, communityId);
      expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal("governance-managed");
    }
  });

  describe("a record that does not name the treasury Safe (SHI-348)", function () {
    const ready = async (wire = true) => {
      const x = await deploy({ initialMembershipTokens: FOUNDER_TOKENS, handoffToGovernance: false });
      if (wire) await wireCommunityRoles(x.communityId, x.addresses, x.config);
      return x;
    };
    const broken = (addresses: any) => {
      const other = addresses.treasuryGuard;
      return [
        { ...addresses, treasurySafe: undefined },
        { ...addresses, treasurySafe: undefined, treasuryGuard: undefined },
        { ...addresses, treasuryGuard: undefined },
        { ...addresses, treasuryGuard: ethers.ZeroAddress },
        { ...addresses, treasurySafe: other },
      ];
    };

    it("stops the wiring, the handoff and VERIFY before any transaction, also with ALLOW_MISSING_MODULES", async function () {
      const { communityId, addresses, config, deployer } = await ready();
      const block = await ethers.provider.getBlockNumber();
      for (const record of broken(addresses)) {
        for (const allowMissingModules of [false, true]) {
          expect(await failure(handoffCommunityToGovernance(record, communityId, { allowMissingModules }))).to.match(/treasury.*(Safe|guard)/i);
          expect(
            await failure(verifyCommunityDeployment(communityId, record, deployer, undefined, undefined, undefined, undefined, allowMissingModules)),
          ).to.match(/treasury.*(Safe|guard)/i);
        }
        expect(await failure(wireCommunityRoles(communityId, record, { ...config, handoffToGovernance: true }))).to.match(/treasury.*(Safe|guard)/i);
      }
      expect(await ethers.provider.getBlockNumber()).to.equal(block);
    });

    it("the legacy flow, which has no Safe, asks for a wallet as TREASURY_VAULT", async function () {
      const treasuryVault = await (await ethers.deployContract("ParamController", [(await ethers.getSigners())[0].address])).getAddress();
      const { communityId, addresses, config } = await deploy({
        initialMembershipTokens: FOUNDER_TOKENS, allowLegacyEoaTreasury: true, safeInfra: undefined, treasuryVault,
      });
      const error = await failure(wireCommunityRoles(communityId, addresses, config));
      expect(error).to.match(new RegExp(`${treasuryVault}.*only accepts a wallet.*TREASURY_VAULT`));
      expect(error).not.to.contain("treasurySafe");
    });

    it("a wallet with delegated code (EIP-7702) is not a contract treasury", async function () {
      const { communityId, addresses, config, deployer } = await deploy({
        initialMembershipTokens: FOUNDER_TOKENS, allowLegacyEoaTreasury: true, safeInfra: undefined, treasuryVault: "0x00000000000000000000000000000000000E0A07",
      });
      await ethers.provider.send("hardhat_setCode", ["0x00000000000000000000000000000000000E0A07", `0xef0100${"11".repeat(20)}`]);
      expect(await wireCommunityRoles(communityId, addresses, config)).to.equal("governance-managed");
      expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal("governance-managed");
    });

    /** What the old handoff left: everything belongs to the timelock except the Safe. */
    const leaveSafeBehind = async (x: Awaited<ReturnType<typeof ready>>) => {
      const manager: any = await ethers.getContractAt("ShiftAccessManager", x.addresses.accessManager);
      const timelock: any = await ethers.getContractAt("ShiftTimelockController", x.addresses.timelock);
      const registry: any = await ethers.getContractAt("CommunityRegistry", x.addresses.communityRegistry);
      const credentials: any = await ethers.getContractAt("CredentialManager", x.addresses.credentialManager);
      await (await credentials.setCourseVerifier(await credentials.MEMBER_COURSE(), x.addresses.timelock)).wait();
      await (await registry.transferCommunityAdmin(x.communityId, x.addresses.timelock)).wait();
      await (await manager.grantRole(0n, x.addresses.timelock, 0)).wait();
      await (await manager.revokeRole(16n, x.deployer)).wait();
      await (await timelock.renounceRole(ethers.ZeroHash, x.deployer)).wait();
      await (await manager.revokeRole(0n, x.deployer)).wait();
    };

    it("the handoff or the wiring, run again with the correct record, gives the Safe to the timelock", async function () {
      for (const command of ["handoff", "wiring"]) {
        const x = await ready();
        await leaveSafeBehind(x);
        expect(await failure(verifyCommunityDeployment(x.communityId, x.addresses, x.deployer))).to.match(/deployer still owns the treasury Safe/);
        if (command === "handoff") await handoffCommunityToGovernance(x.addresses, x.communityId);
        else await wireCommunityRoles(x.communityId, x.addresses, { ...x.config, handoffToGovernance: true });
        expect(await safeOf(x.addresses.treasurySafe!).getOwners()).to.deep.equal([x.addresses.timelock]);
        expect(await verifyCommunityDeployment(x.communityId, x.addresses, x.deployer)).to.equal("governance-managed");
      }
    });

    it("names the proposal that is needed when only the timelock can finish the wiring", async function () {
      const x = await ready();
      await leaveSafeBehind(x);
      const guard: any = await ethers.getContractAt("TreasuryPolicyGuard", x.addresses.treasuryGuard!);
      const router: any = await ethers.getContractAt("RevenueRouter", x.addresses.revenueRouter);
      for (let slot = 0; slot < 4; slot++) {
        const value = await ethers.provider.getStorage(x.addresses.treasuryGuard!, slot);
        if (ethers.dataSlice(value, 12).toLowerCase() === x.addresses.timelock.toLowerCase()) {
          await ethers.provider.send("hardhat_setStorageAt", [x.addresses.treasuryGuard, ethers.toBeHex(slot), ethers.ZeroHash]);
        }
      }
      expect(await guard.timelock()).to.equal(ethers.ZeroAddress);
      const again = () => failure(handoffCommunityToGovernance(x.addresses, x.communityId));
      expect(await again()).to.match(new RegExp(`governance proposal.*${x.addresses.treasuryGuard}.*bindTimelock\\(${x.addresses.timelock}\\)`, "s"));

      const timelock = await ethers.getImpersonatedSigner(x.addresses.timelock);
      await ethers.provider.send("hardhat_setBalance", [x.addresses.timelock, "0xde0b6b3a7640000"]);
      await (await guard.connect(timelock).bindTimelock(x.addresses.timelock)).wait();
      await (await router.connect(timelock).setCommunityTreasury(x.deployer)).wait();
      expect(await again()).to.match(new RegExp(`governance proposal.*${x.addresses.revenueRouter}.*setCommunityTreasury\\(${x.addresses.treasurySafe}\\)`, "s"));
      await (await router.connect(timelock).setCommunityTreasury(x.addresses.treasurySafe)).wait();
      expect(await again()).to.equal("");
    });
  });

  describe("a treasury work offer right after the deploy (SHI-337)", function () {
    /** An active action type, defined by whoever holds the AccessManager ADMIN_ROLE. */
    async function activeAction(addresses: any, admin: any): Promise<bigint> {
      const actions = await ethers.getContractAt("ValuableActionRegistry", addresses.valuableActionRegistry, admin);
      const manager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager, admin);
      for (const fn of ["proposeValuableActionByAuthority", "activateFromGovernance"] as const) {
        const role = await manager.getTargetFunctionRole(addresses.valuableActionRegistry, actions.interface.getFunction(fn)!.selector);
        if (role !== 0n) await (await manager.grantRole(role, admin.address, 0)).wait();
      }
      const ref = ethers.id("SHI-337");
      const action = {
        membershipTokenReward: 1, category: 0, roleTypeId: ethers.ZeroHash, positionPoints: 0, verifierPolicy: 0,
        metadataSchemaId: ethers.ZeroHash, jurorsMin: 1, panelSize: 1, verifyWindow: 86_400, cooldownPeriod: 1,
        maxConcurrent: 1, proposer: admin.address, evidenceSpecCID: "ipfs://spec", titleTemplate: "Task",
      };
      await (await actions.proposeValuableActionByAuthority(action, ref)).wait();
      const id = await actions.lastId();
      await (await actions.activateFromGovernance(id, ref)).wait();
      return id;
    }

    /** Approve and publish, both sent by the Safe through its TreasuryPolicyGuard. */
    async function publishFromSafe(mode: string, initialMembershipTokens: bigint) {
      const [deployerSigner] = await ethers.getSigners();
      const currency = await deployStableToken(deployerSigner);
      const arbitrator = await deployStableToken(deployerSigner); // any contract: the address is only stored
      const { communityId, addresses, config, deployer } = await deploy({
        initialMembershipTokens,
        treasuryStableToken: currency,
        supportedTokens: [currency],
        workOffersArbitrator: arbitrator,
      });
      expect(await wireCommunityRoles(communityId, addresses, config)).to.equal(mode);

      const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);
      expect(await registry.extensionModules(communityId, ethers.id("workOffers"))).to.equal(addresses.workOffers);
      const offers = await ethers.getContractAt("WorkOffers", addresses.workOffers);
      expect(await offers.arbitrator()).to.equal(arbitrator);
      const adapter = await ethers.getContractAt("TreasuryAdapter", addresses.treasuryAdapter);
      expect(await adapter.callAllowed(addresses.workOffers, offers.interface.getFunction("publish")!.selector)).to.equal(true);
      expect(
        await verifyCommunityDeployment(communityId, addresses, deployer, undefined, undefined, undefined, arbitrator),
      ).to.equal(mode);

      let authority: any = deployerSigner;
      if (mode === "governance-managed") {
        await hre.network.provider.send("hardhat_setBalance", [addresses.timelock, "0xde0b6b3a7640000"]);
        await hre.network.provider.send("hardhat_impersonateAccount", [addresses.timelock]);
        authority = await ethers.getSigner(addresses.timelock);
      }
      const actionTypeId = await activeAction(addresses, authority);
      const amount = 250n;
      const erc20 = new ethers.Contract(
        currency,
        ["function transfer(address,uint256) returns (bool)", "function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"],
        deployerSigner,
      );
      const safe = addresses.treasurySafe!;
      await (await erc20.transfer(safe, amount)).wait();
      await execAsOwner({
        signer: authority,
        safe,
        to: currency,
        data: erc20.interface.encodeFunctionData("approve", [addresses.workOffers, amount]),
      });
      await execAsOwner({
        signer: authority,
        safe,
        to: addresses.workOffers,
        data: offers.interface.encodeFunctionData("publish", [actionTypeId, currency, amount, 7 * 86_400, ethers.ZeroAddress, "ipfs://task"]),
      });

      expect(await offers.lastOfferId()).to.equal(1n);
      const offer = await offers.getOffer(1);
      expect(offer.terms.funder).to.equal(safe);
      expect(offer.terms.fromTreasury).to.equal(true);
      expect(await erc20.balanceOf(addresses.workOffers)).to.equal(amount);
      expect(await erc20.balanceOf(safe)).to.equal(0n);
    }

    it("admin-managed: the Safe publishes and the money is in escrow", async function () {
      await publishFromSafe("admin-managed", 0n);
    });

    it("governance-managed: the Safe, now owned by the Timelock, publishes the same way", async function () {
      await publishFromSafe("governance-managed", FOUNDER_TOKENS);
    });
  });

  describe("the treasury collects its sales revenue right after the deploy (SHI-352)", function () {
    /** A sale through the store, then the withdrawal the Manager builds, sent by the Safe through its real guard. */
    async function sellAndCollect(mode: string, initialMembershipTokens: bigint) {
      const [deployerSigner, buyer] = await ethers.getSigners();
      const currency = await deployStableToken(deployerSigner);
      const { communityId, addresses, config, deployer } = await deploy({
        initialMembershipTokens,
        treasuryStableToken: currency,
        supportedTokens: [currency],
      });
      expect(await wireCommunityRoles(communityId, addresses, config)).to.equal(mode);
      expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal(mode);

      let authority: any = deployerSigner;
      if (mode === "governance-managed") {
        await hre.network.provider.send("hardhat_setBalance", [addresses.timelock, "0xde0b6b3a7640000"]);
        await hre.network.provider.send("hardhat_impersonateAccount", [addresses.timelock]);
        authority = await ethers.getSigner(addresses.timelock);
      }
      const price = 250n;
      const erc20 = new ethers.Contract(
        currency,
        ["function transfer(address,uint256) returns (bool)", "function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"],
        deployerSigner,
      );
      const catalog = await ethers.getContractAt("StoreCatalog", addresses.storeCatalog, authority);
      const store = await ethers.getContractAt("Marketplace", addresses.marketplace, buyer);
      const router = await ethers.getContractAt("RevenueRouter", addresses.revenueRouter);
      const service = {
        stockType: 0, provider: ethers.ZeroAddress, productId: 0, basePrice: price, stock: 1, projectId: 0,
        currency: ethers.ZeroAddress, deliveryRole: ethers.ZeroHash, metadataURI: "ipfs://offer",
      };
      await (await catalog.createOffer(service, 0)).wait();
      await (await erc20.transfer(buyer.address, price)).wait();
      await (await (erc20.connect(buyer) as any).approve(addresses.marketplace, price)).wait();
      await (await store.purchase(1, "0x", price)).wait();
      await (await (store.connect(authority) as any).markOrderDelivered(1, 0)).wait();
      await hre.network.provider.send("evm_increaseTime", [31 * 86_400]);
      await (await store.settleOrder(1)).wait();
      const owed = await router.treasuryAccrual(currency);
      expect(owed).to.equal(price);

      const safe = addresses.treasurySafe!;
      const signerAddress = await authority.getAddress();
      const action = await buildRouterWithdrawAction(createSafeWrapReader({ safe: safe as any, timelock: signerAddress }), {
        router: addresses.revenueRouter as any,
        token: currency as any,
        amount: owed,
        safe: safe as any,
      });
      const collect = () => authority.sendTransaction({ to: action.target, data: action.data });
      return { addresses, adapter: await ethers.getContractAt("TreasuryAdapter", addresses.treasuryAdapter), router, erc20, currency, owed, safe, authority, action, collect };
    }

    for (const [mode, tokens] of [["admin-managed", 0n], ["governance-managed", FOUNDER_TOKENS]] as const) {
      it(`${mode}: the Safe collects a sale, only for itself, and still cannot send tokens to the router`, async function () {
        const t = await sellAndCollect(mode, tokens);
        const refused = async (to: string, data: string) =>
          execAsOwner({ signer: t.authority, safe: t.safe, to, data }).then(() => "executed", (error: unknown) => String(error));
        const reason = (text: string) => new RegExp(`PolicyRejected\\(\\\\?"${ethers.encodeBytes32String(text)}`);

        await (await t.collect()).wait();
        expect(await t.erc20.balanceOf(t.safe)).to.equal(t.owed);
        expect(await t.router.treasuryAccrual(t.currency)).to.equal(0n);

        // Only the Safe itself can be paid
        const toDeployer = t.router.interface.encodeFunctionData("withdrawTreasury", [t.currency, t.owed, await t.authority.getAddress()]);
        expect(await refused(t.addresses.revenueRouter, toDeployer)).to.match(reason("ROUTER_TO_NOT_SAFE"));

        // The adapter builds the same call the Manager built
        const [target, value, data] = await t.adapter.buildRouterTreasuryWithdrawTx(t.addresses.revenueRouter, t.currency, t.owed);
        expect([target, value, data]).to.deep.equal([t.action.inner!.to, 0n, t.action.inner!.data]);

        // Tokens sent straight to the router could not be recovered
        const toRouter = t.erc20.interface.encodeFunctionData("transfer", [t.addresses.revenueRouter, t.owed]);
        expect(await refused(t.currency, toRouter)).to.match(reason("DEST_NOT_ALLOWED"));
        expect(await t.erc20.balanceOf(t.safe)).to.equal(t.owed);
      });
    }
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

  it("VERIFY fails when a Safe contract no longer carries the recorded code hash", async function () {
    const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: 0n });
    await wireCommunityRoles(communityId, addresses, config);
    const tampered = { ...addresses, safeCodeHashes: { ...addresses.safeCodeHashes!, safeL2: ethers.ZeroHash } };
    let error: unknown;
    try {
      await verifyCommunityDeployment(communityId, tampered, deployer);
    } catch (e) {
      error = e;
    }
    expect(String(error)).to.match(/Code hash mismatch for safeL2/);
    let missing: unknown;
    try {
      await verifyCommunityDeployment(communityId, { ...addresses, safeCodeHashes: undefined }, deployer);
    } catch (e) {
      missing = e;
    }
    expect(String(missing)).to.match(/misses the Safe code hashes/);
  });

  it("VERIFY without an explicit guardian list still checks the default guardians", async function () {
    const { communityId, addresses, config, deployer } = await deploy({ initialMembershipTokens: 0n });
    await wireCommunityRoles(communityId, addresses, config);
    expect(await verifyCommunityDeployment(communityId, addresses, deployer)).to.equal("admin-managed");
    const manager = await ethers.getContractAt("AccessManager", addresses.accessManager);
    await (await manager.revokeRole(18, deployer)).wait(); // TREASURY_GUARDIAN_ROLE
    let error: unknown;
    try {
      await verifyCommunityDeployment(communityId, addresses, deployer);
    } catch (e) {
      error = e;
    }
    expect(String(error)).to.match(/missing TREASURY_GUARDIAN_ROLE/);
  });

  it("a rerun after an interrupted guard install stops early with the recovery path (no half stack)", async function () {
    const first = await deploy({ initialMembershipTokens: 0n });
    const [signer] = await ethers.getSigners();
    const nextId = first.communityId + 1;
    const { safe } = await provisionTreasurySafe({
      signer,
      infra: first.config.safeInfra!,
      codeHashes: first.config.safeInfra!.codeHashes,
      communityId: nextId,
      owners: [first.deployer],
      threshold: 1,
    });
    // the interrupted run got as far as installing ITS guard on the deterministic Safe
    await installTreasuryGuard({ signer, safe, guard: first.addresses.treasuryGuard! });
    const registry = await ethers.getContractAt("CommunityRegistry", first.addresses.communityRegistry);
    const before = await registry.communityCount?.().catch(() => undefined);
    let error: unknown;
    try {
      await deployCommunityStack({ ...first.config, initialMembershipTokens: 0n });
    } catch (e) {
      error = e;
    }
    expect(String(error)).to.match(/interrupted earlier run/);
    expect(String(error)).to.match(/Resume that run/);
    if (before !== undefined) expect(await registry.communityCount()).to.equal(before);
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
    const config: CommunityDeployConfig = { ...defaultCommunityDeployConfig(deployer.address), treasuryStableToken: await deployStableToken(deployer), juryVrfWrapper: await deployMockVrfWrapper(deployer), supportedTokens: [deployer.address] };
    let error: unknown;
    try {
      await deployCommunityStack(config); // hardhat chain 31337: no canonical constants and no override
    } catch (e) {
      error = e;
    }
    expect(String(error)).to.match(/No canonical Safe/);
  });
});
