import { spawnSync } from "node:child_process";
import { expect } from "chai";
import hre from "hardhat";
import matrix from "../../apps/web/lib/deploy/access-matrix.json";
import {
  CommunityStackAddresses,
  assertReadyForHandoff,
  defaultCommunityDeployConfig,
  deployCommunityStack,
  handoffCommunityToGovernance,
  verifyCommunityDeployment,
  wireCommunityRoles,
} from "../../scripts/hardhat/community-deploy-lib";
import { readGrants } from "../../scripts/hardhat/access-verification";
import { deployStableToken } from "../../scripts/hardhat/local-stable-token";
import { deployMockVrfWrapper } from "../../scripts/hardhat/local-vrf-wrapper";
import { Roles } from "../../scripts/roles";

const { ethers } = hre;
const rpc = hre.network.provider;
const selector = (signature: string) => ethers.id(signature).slice(0, 10);
const failure = (run: Promise<unknown>) => run.then(() => "", (error) => String(error));

// SHI-348: what VERIFY and the handoff must refuse. Every case starts from the same wired, admin-managed community.
describe("VERIFY and handoff read the whole access wiring (SHI-348)", function () {
  this.timeout(900_000);
  const realSend = rpc.send;
  let snapshot: string;
  let x: Awaited<ReturnType<typeof wired>>;

  async function wired() {
    const [deployer] = await ethers.getSigners();
    const config = {
      ...defaultCommunityDeployConfig(deployer.address),
      communityName: "Access Verification",
      allowLegacyEoaTreasury: true,
      treasuryVault: deployer.address,
      treasuryStableToken: await deployStableToken(deployer),
      supportedTokens: [deployer.address],
      juryVrfWrapper: await deployMockVrfWrapper(deployer),
      juryVrfConfirmations: 30,
      initialMembershipTokens: 1_000n * 10n ** 18n,
    };
    const { communityId, addresses } = await deployCommunityStack(config);
    const adminManaged = { ...config, handoffToGovernance: false };
    await wireCommunityRoles(communityId, addresses, adminManaged);
    const manager: any = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
    const timelock: any = await ethers.getContractAt("ShiftTimelockController", addresses.timelock);
    const verify = (changes: object = {}, allowMissing = false) =>
      verifyCommunityDeployment(
        communityId, { ...addresses, ...changes }, deployer.address, undefined, undefined, undefined, undefined, allowMissing, config,
      );
    const handoff = (expected: object = {}) => handoffCommunityToGovernance(addresses, communityId, { juryVrf: config, ...expected });
    return { config, adminManaged, communityId, addresses, deployer: deployer.address, manager, timelock, verify, handoff };
  }

  before(async function () {
    x = await wired();
    expect(await x.verify()).to.equal("admin-managed");
    snapshot = await rpc.send("evm_snapshot", []);
  });
  afterEach(async function () {
    rpc.send = realSend;
    await rpc.send("evm_revert", [snapshot]);
    snapshot = await rpc.send("evm_snapshot", []);
  });

  /** VERIFY fails for this reason and the handoff refuses without sending anything. */
  async function refused(match: RegExp) {
    expect(await failure(x.verify())).to.match(match);
    const block = await ethers.provider.getBlockNumber();
    expect(await failure(x.handoff())).to.match(match);
    expect(await ethers.provider.getBlockNumber()).to.equal(block);
  }

  for (const [target, signature] of [
    ["juryRandomness", "request(uint256,uint256)"],
    ["engagements", "assignJury(uint256,uint256)"],
    ["verifierManager", "freezeJury(uint256,uint256,address[])"],
    ["verifierManager", "drawJury(uint256,uint256)"],
    ["treasuryAdapter", matrix.entries.find((entry) => entry.target === "treasuryAdapter")!.signatures[0]],
  ] as const) {
    it(`refuses ${target}.${signature} bound to another role`, async function () {
      const admin = matrix.entries.find((entry) => entry.target === target && entry.signatures.includes(signature))!.role === "ADMIN";
      await (await x.manager.setTargetFunctionRole(x.addresses[target], [selector(signature)], admin ? 2n ** 64n - 1n : 0n)).wait();
      await refused(new RegExp(`${target}\\.${signature.split("(")[0]}.* is bound to role`));
    });
  }

  it("refuses when Engagements lost the role that freezes and draws juries, or any module lost its own", async function () {
    for (const [role, holder, message] of [
      [Roles.VERIFIER_MANAGER_CALLER_ROLE, x.addresses.engagements, /Engagements missing VERIFIER_MANAGER_CALLER_ROLE/],
      [Roles.MEMBERSHIP_TOKEN_MINTER_ROLE, x.addresses.positionManager, /PositionManager missing MEMBERSHIP_TOKEN_MINTER_ROLE/],
    ] as const) {
      await (await x.manager.revokeRole(role, holder)).wait();
      await refused(message);
      await (await x.manager.grantRole(role, holder, 0)).wait();
    }
    expect(await x.verify()).to.equal("admin-managed");
  });

  for (const target of ["juryRandomness", "engagements", "verifierManager", "membershipInvites"] as const) {
    it(`refuses a closed ${target}`, async function () {
      await (await x.manager.setTargetClosed(x.addresses[target], true)).wait();
      await refused(new RegExp(`${target} is closed`));
    });
  }

  it("refuses a role whose admin is not ADMIN_ROLE", async function () {
    for (const role of [23n, 24n, 11n]) {
      await (await x.manager.setRoleAdmin(role, 77n)).wait();
      await refused(new RegExp(`role ${role} .*administered by role 77`));
      await (await x.manager.setRoleAdmin(role, 0n)).wait();
    }
  });

  it("with ALLOW_MISSING_MODULES, every module of the record is still the one of the registry and has code", async function () {
    const ready = (changes: object) =>
      failure(
        assertReadyForHandoff({ ...x.addresses, ...changes } as CommunityStackAddresses, x.communityId, x.deployer, {
          allowMissingModules: true,
          juryVrf: x.config,
        }),
      );
    const nobody = ethers.Wallet.createRandom().address;
    expect(await ready({})).to.equal("");
    for (const engagements of [nobody, x.addresses.positionManager]) {
      for (const juryRandomness of [undefined, "", ethers.ZeroAddress]) {
        expect(await ready({ juryRandomness, engagements })).to.match(/engagements.* is not the one in the CommunityRegistry/);
      }
      expect(await failure(x.verify({ juryRandomness: undefined, engagements }, true))).to.match(/engagements.* is not the one in/);
    }
    for (const key of ["governor", "storeCatalog", "draftsManager", "projectFactory", "membershipInvites", "workOffers"]) {
      expect(await ready({ [key]: nobody }), key).to.match(/CommunityRegistry|registered/);
    }
    await rpc.send("hardhat_setCode", [x.addresses.engagements, "0x"]);
    expect(await ready({ juryRandomness: undefined })).to.match(/engagements .*has no contract code/);
  });

  it("a second run repairs a rightful holder that has an execution delay", async function () {
    for (const [role, holder] of [
      [23n, x.addresses.engagements],
      [24n, x.addresses.juryRandomness],
      [15n, x.addresses.engagements],
      [16n, x.addresses.membershipInvites!],
    ] as const) {
      await (await x.manager.grantRole(role, holder, 50)).wait();
      expect(await failure(x.verify())).to.match(/with an execution delay/);
    }
    await wireCommunityRoles(x.communityId, x.addresses, x.adminManaged);
    expect(await x.verify()).to.equal("admin-managed");
  });

  it("does not take a role away to repair it when its grants are delayed", async function () {
    await (await x.manager.setGrantDelay(23n, 30 * 86_400)).wait();
    await rpc.send("evm_increaseTime", [6 * 86_400]);
    await rpc.send("evm_mine", []);
    await (await x.manager.grantRole(23n, x.addresses.engagements, 50)).wait();
    expect(await failure(wireCommunityRoles(x.communityId, x.addresses, x.adminManaged))).to.match(/role 23 has a grant delay of 2592000 seconds/i);
    expect((await x.manager.hasRole(23n, x.addresses.engagements))[0]).to.equal(true);
  });

  it("VERIFY needs the Governor in the timelock, and the deployer out of every timelock role", async function () {
    const proposer = await x.timelock.PROPOSER_ROLE();
    await (await x.timelock.grantRole(proposer, x.deployer)).wait();
    expect(await failure(x.verify())).to.match(/deployer holds PROPOSER_ROLE on the timelock/i);
    await (await x.timelock.revokeRole(proposer, x.deployer)).wait();
    await (await x.timelock.revokeRole(await x.timelock.CANCELLER_ROLE(), x.addresses.governor)).wait();
    await refused(/Governor is missing CANCELLER_ROLE on the timelock/);
  });

  describe("another wallet with the powers of the timelock", function () {
    const stranger = ethers.Wallet.createRandom().address;
    const timelockRoles = ["DEFAULT_ADMIN_ROLE", "PROPOSER_ROLE", "CANCELLER_ROLE"] as const;
    const realWarn = console.warn;
    let warnings: string[] = [];
    beforeEach(() => {
      warnings = [];
      console.warn = (...args: unknown[]) => void warnings.push(args.join(" "));
    });
    afterEach(() => void (console.warn = realWarn));

    async function handoffRefused(match: RegExp) {
      const block = await ethers.provider.getBlockNumber();
      expect(await failure(x.handoff())).to.match(match);
      expect(await ethers.provider.getBlockNumber()).to.equal(block);
      warnings = [];
      expect(await x.verify()).to.equal("admin-managed");
      expect(warnings.join("\n")).to.match(match);
    }

    it("refuses the handoff, and only warns while admin-managed", async function () {
      // Also one that acts with an execution delay
      for (const delayed of [false, true]) {
        await (await x.manager.grantRole(0n, stranger, delayed ? 50 : 0)).wait();
        await handoffRefused(new RegExp(`${stranger} holds ADMIN_ROLE.*revokeRole\\(uint64,address\\)" 0 ${stranger}`));
        await (await x.manager.revokeRole(0n, stranger)).wait();
      }
      for (const name of timelockRoles) {
        const role = await x.timelock[name]();
        await (await x.timelock.grantRole(role, stranger)).wait();
        await handoffRefused(new RegExp(`${stranger} holds ${name}.*revokeRole\\(bytes32,address\\)" ${role} ${stranger}`));
        await (await x.timelock.revokeRole(role, stranger)).wait();
      }
      await x.handoff();
      expect(await x.verify()).to.equal("governance-managed");
    });

    it("fails VERIFY of a governance-managed community, and names the wallet", async function () {
      await x.handoff();
      const timelock = await ethers.getImpersonatedSigner(x.addresses.timelock);
      await rpc.send("hardhat_setBalance", [x.addresses.timelock, "0xde0b6b3a7640000"]);
      await (await x.manager.connect(timelock).grantRole(0n, stranger, 0)).wait();
      expect(await failure(x.verify())).to.match(new RegExp(`${stranger} holds ADMIN_ROLE.*a proposal must call revokeRole`));
      await (await x.manager.connect(timelock).revokeRole(0n, stranger)).wait();
      for (const name of timelockRoles) {
        const role = await x.timelock[name]();
        await (await x.timelock.connect(timelock).grantRole(role, stranger)).wait();
        expect(await failure(x.verify())).to.match(new RegExp(`${stranger} holds ${name}`));
        await (await x.timelock.connect(timelock).revokeRole(role, stranger)).wait();
      }
      expect(await x.verify()).to.equal("governance-managed");
    });

    it("without the role history, refuses the handoff unless that is accepted, and VERIFY warns", async function () {
      rpc.send = async function (method: string, params?: any[]) {
        if (method === "eth_getLogs") throw new Error("range too large");
        return realSend.call(rpc, method, params);
      };
      await (await x.manager.grantRole(0n, x.addresses.marketplace, 0)).wait();
      await handoffRefused(new RegExp(`${x.addresses.marketplace} holds ADMIN_ROLE`));
      await (await x.manager.revokeRole(0n, x.addresses.marketplace)).wait();
      const block = await ethers.provider.getBlockNumber();
      for (const expected of [{}, { allowMissingModules: true }]) {
        expect(await failure(x.handoff(expected))).to.match(/role history.*another RPC.*ALLOW_UNREAD_ROLE_HISTORY=true/);
      }
      expect(await failure(wireCommunityRoles(x.communityId, x.addresses, { ...x.config, handoffToGovernance: true }))).to.match(/ALLOW_UNREAD_ROLE_HISTORY/);
      expect(await x.manager.hasRole(0n, x.addresses.timelock)).to.deep.equal([false, 0n]);
      expect((await x.manager.hasRole(0n, x.deployer))[0]).to.equal(true);
      expect(await ethers.provider.getBlockNumber()).to.be.at.least(block);
      await x.handoff({ allowUnreadRoleHistory: true });
      warnings = [];
      expect(await x.verify()).to.equal("governance-managed");
      expect(warnings.join("\n")).to.match(/only the known accounts were checked for ADMIN_ROLE and the timelock roles/);
    });
  });

  describe("with a node that limits the range of a query (SHI-349)", function () {
    const stranger = ethers.Wallet.createRandom().address;
    const realLog = console.log;
    let ranges: Array<[number, number]>;
    let most: number;
    let lines: string[];
    let deployed: number;
    beforeEach(async () => void (deployed = await ethers.provider.getBlockNumber()));

    /** Serves `limit` blocks per query of events. `fails` can refuse a served one. */
    function limitTo(limit: number, fails: (from: number, to: number) => Error | undefined = () => undefined) {
      [ranges, most, lines] = [[], 0, []];
      let running = 0;
      rpc.send = async function (method: string, params?: any[]) {
        // Hardhat answers "no code" for the blocks that hardhat_mine skipped
        if (method === "eth_getCode" && Number(params![1]) > deployed) return realSend.call(rpc, method, [params![0], "latest"]);
        if (method !== "eth_getLogs") return realSend.call(rpc, method, params);
        const head = await ethers.provider.getBlockNumber();
        const [from, to] = [params![0].fromBlock, params![0].toBlock].map((block) => (block === "latest" ? head : Number(block)));
        if (to - from >= limit) throw Object.assign(new Error(`eth_getLogs is limited to a ${limit} range`), { code: -32614 });
        const failed = fails(from, to);
        if (failed) throw failed;
        most = Math.max(most, ++running);
        await new Promise((resolve) => setTimeout(resolve, 2));
        running -= 1;
        ranges.push([from, to]);
        return realSend.call(rpc, method, params);
      };
      console.log = (...args: unknown[]) => void lines.push(args.join(" "));
    }
    afterEach(() => void (console.log = realLog));
    const mine = (blocks: number) => realSend.call(rpc, "hardhat_mine", [ethers.toQuantity(blocks)]);

    for (const limit of [10_000, 500, 200]) {
      it(`covers every block from the deployment with ${limit} blocks per query, and finds a wallet at the border of a part`, async function () {
        await mine(30_000);
        await (await x.manager.grantRole(0n, stranger, 0)).wait();
        const granted = await ethers.provider.getBlockNumber();
        await mine(limit - 1); // the grant is the first or the last block of a part
        const head = await ethers.provider.getBlockNumber();
        limitTo(limit);
        expect(await failure(x.handoff())).to.match(new RegExp(`${stranger} holds ADMIN_ROLE`));
        ranges.sort(([a], [b]) => a - b);
        expect(ranges.at(-1)![1]).to.equal(head);
        for (let i = 1; i < ranges.length; i += 1) expect(ranges[i][0]).to.equal(ranges[i - 1][1] + 1);
        expect(ranges.some(([from, to]) => from === granted || to === granted)).to.equal(true);
        // It starts before the AccessManager existed
        expect(await ethers.provider.getCode(x.addresses.accessManager, ranges[0][0])).to.equal("0x");
        expect(most).to.be.within(limit === 10_000 ? 1 : 2, 8);
      });
    }

    it("starts at the block of the record, unless the AccessManager already existed there", async function () {
      const [creation] = await x.manager.queryFilter(x.manager.filters.RoleGranted(0n));
      await mine(5_000);
      const start = async (startBlock: number | undefined) => {
        limitTo(500);
        const { gap } = await readGrants(x.addresses, startBlock);
        expect(gap).to.equal(undefined);
        return Math.min(...ranges.map(([from]) => from));
      };
      const before = creation.blockNumber - 1;
      expect(await start(before)).to.equal(before);
      // Records written before SHI-349 have the block where the deploy ended
      expect(await start(await ethers.provider.getBlockNumber())).to.be.lessThan(creation.blockNumber);
      expect(await start(undefined)).to.be.lessThan(creation.blockNumber);
    });

    it("hands over when the whole history was read", async function () {
      await mine(5_000);
      limitTo(500);
      await x.handoff();
      console.log = realLog;
      expect(await x.verify()).to.equal("governance-managed");
    });

    it("never hands over when one part could not be read, and says why", async function () {
      await mine(5_000);
      const head = await ethers.provider.getBlockNumber();
      limitTo(500, (from) => (from < head - 4_000 ? Object.assign(new Error("pruned history unavailable for this range"), { code: -32000 }) : undefined));
      expect(await failure(x.handoff())).to.match(/Refusing governance handoff.*role history.*refused even the shortest query.*another RPC/);
      expect(await ethers.provider.getBlockNumber()).to.equal(head);
    });

    it("shows the progress of a long read, and advises another RPC when it needs more than 10 minutes", async function () {
      await mine(5_000_000);
      const head = await ethers.provider.getBlockNumber();
      // Stops after the advice: 25,000 queries would take too long here
      limitTo(200, (from) => (from < head - 4_000 ? new Error("method not available") : undefined));
      expect(await failure(x.handoff())).to.match(/Refusing governance handoff/);
      expect(lines.join("\n")).to.match(/Reading who was granted each role: 0 %, about \d\d min left.*only 200 blocks per query.*use an RPC that serves a larger range/);
    });
  });

  it("says how to finish the replacement of a JuryRandomness that still holds role 24, and how to revoke the others", async function () {
    const old = ethers.Wallet.createRandom().address;
    await (await x.manager.grantRole(24n, old, 0)).wait();
    const jury = await failure(x.verify());
    expect(jury).to.contain(`cast send ${x.addresses.accessManager} "revokeRole(uint64,address)" 24 ${old}`);
    expect(jury).to.match(/replaced provider.*none of its requests is pending/);
    await (await x.manager.revokeRole(24n, old)).wait();
    await (await x.manager.grantRole(23n, old, 0)).wait();
    const caller = await failure(x.verify());
    expect(caller).to.contain(`cast send ${x.addresses.accessManager} "revokeRole(uint64,address)" 23 ${old}`);
    expect(caller).not.to.match(/replaced provider/);
  });

  it("SHI-349: asks for a proposal to revoke a role of the jury draw once the deployer gave ADMIN_ROLE up", async function () {
    const old = ethers.Wallet.createRandom().address;
    await x.handoff();
    await rpc.send("hardhat_setBalance", [x.addresses.timelock, "0xde0b6b3a7640000"]);
    const asTimelock: any = x.manager.connect(await ethers.getImpersonatedSigner(x.addresses.timelock));
    for (const role of [24n, 23n]) {
      await (await asTimelock.grantRole(role, old, 0)).wait();
      const message = await failure(x.verify());
      expect(message).to.contain(`a proposal must call revokeRole(${role}, ${old}) on ${x.addresses.accessManager}`);
      expect(message).not.to.match(/cast send/);
      if (role === 24n) expect(message).to.match(/replaced provider.*none of its requests is pending/);
      await (await asTimelock.revokeRole(role, old)).wait();
    }
  });

  it("finishes a handoff that stopped at any transaction, with the wiring or with the handoff command", async function () {
    const roles = [ethers.ZeroHash, await x.timelock.PROPOSER_ROLE(), await x.timelock.EXECUTOR_ROLE(), await x.timelock.CANCELLER_ROLE()];
    const deployerRoles = async () => {
      const held = await Promise.all(roles.map((role) => x.timelock.hasRole(role, x.deployer)));
      return held.filter(Boolean).length;
    };
    /** Fails the n-th transaction, before (lost = false) or after (lost = true) the chain takes it. */
    const interrupt = (n: number, lost: boolean) => {
      let count = 0;
      rpc.send = async function (method: string, params?: any[]) {
        if (method === "eth_sendTransaction" || method === "eth_sendRawTransaction") {
          count++;
          if (n && count === n && lost) await realSend.call(rpc, method, params);
          if (n && count >= n) throw new Error("INTERRUPTED");
        }
        return realSend.call(rpc, method, params);
      };
      return () => count;
    };
    const resumes = {
      wiring: () => wireCommunityRoles(x.communityId, x.addresses, { ...x.config, handoffToGovernance: true }),
      handoff: x.handoff,
    };
    // A role the design never gives the deployer is dropped too
    await (await x.timelock.grantRole(roles[1], x.deployer)).wait();
    const start = async () => {
      await rpc.send("evm_revert", [snapshot]);
      snapshot = await rpc.send("evm_snapshot", []);
      await (await x.timelock.grantRole(roles[1], x.deployer)).wait();
    };

    await start();
    const sent = interrupt(0, false);
    await x.handoff();
    const total = sent();
    rpc.send = realSend;
    expect(total).to.be.greaterThan(4);
    expect(await deployerRoles()).to.equal(0);

    for (const [name, resume] of Object.entries(resumes)) {
      for (const lost of [false, true]) {
        for (let n = 1; n <= total; n++) {
          const at = `${name}, transaction ${n}, ${lost ? "sent" : "not sent"}`;
          await start();
          interrupt(n, lost);
          expect(await failure(x.handoff()), at).to.match(/INTERRUPTED/);
          rpc.send = realSend;
          const finished = lost && n === total;
          if (!finished) expect(await failure(x.verify()), at).not.to.equal("");
          await resume();
          expect(await x.verify(), at).to.equal("governance-managed");
          expect(await deployerRoles(), at).to.equal(0);
        }
      }
    }
  });

  it("reads the new grants again right before each step that cannot be undone, and then finishes", async function () {
    const stranger = ethers.Wallet.createRandom().address;
    const [proposer, admin] = [await x.timelock.PROPOSER_ROLE(), ethers.ZeroHash];
    const IRREVERSIBLE = [
      (await ethers.getContractAt("CommunityRegistry", x.addresses.communityRegistry)).interface.getFunction("transferCommunityAdmin")!.selector,
      x.timelock.interface.encodeFunctionData("renounceRole", [admin, x.deployer]),
      x.manager.interface.encodeFunctionData("revokeRole", [0n, x.deployer]),
    ];
    const timelock = await ethers.getImpersonatedSigner(x.addresses.timelock);
    const roles = {
      PROPOSER_ROLE: { grant: () => x.timelock.connect(timelock).grantRole(proposer, stranger), revoke: () => x.timelock.connect(timelock).revokeRole(proposer, stranger) },
      ENGAGEMENTS_JURY_ASSIGNER_ROLE: { grant: () => x.manager.connect(timelock).grantRole(24n, stranger, 0), revoke: () => x.manager.connect(timelock).revokeRole(24n, stranger) },
      ADMIN_ROLE: { grant: () => x.manager.connect(timelock).grantRole(0n, stranger, 0), revoke: () => x.manager.connect(timelock).revokeRole(0n, stranger) },
    };
    /** Runs the handoff; the stranger gets the role right after the n-th transaction. */
    const run = async (n: number, grant: () => Promise<any> = async () => undefined) => {
      const sent: string[] = [];
      rpc.send = async function (method: string, params?: any[]) {
        const result = await realSend.call(rpc, method, params);
        if (method !== "eth_sendTransaction" || params![0].from.toLowerCase() !== x.deployer.toLowerCase()) return result;
        sent.push(params![0].data);
        if (sent.length === n) await grant();
        return result;
      };
      const message = await failure(x.handoff());
      rpc.send = realSend;
      return { message, sent };
    };
    const irreversible = (data: string) => IRREVERSIBLE.some((start) => data.startsWith(start));
    const start = async () => {
      await rpc.send("evm_revert", [snapshot]);
      snapshot = await rpc.send("evm_snapshot", []);
      await rpc.send("hardhat_setBalance", [x.addresses.timelock, "0xde0b6b3a7640000"]);
      // Roles that the handoff takes away, so there are transactions before each step
      await (await x.manager.grantRole(Roles.MEMBERSHIP_TOKEN_MINTER_ROLE, x.deployer, 0)).wait();
      await (await x.timelock.grantRole(proposer, x.deployer)).wait();
    };

    await start();
    const complete = await run(0);
    expect(complete.message).to.equal("");
    expect(complete.sent.filter(irreversible)).to.have.length(3);
    const adminGiven = complete.sent.indexOf(x.manager.interface.encodeFunctionData("grantRole", [0n, x.addresses.timelock, 0])) + 1;
    expect(adminGiven).to.be.greaterThan(0);

    for (const [name, role] of Object.entries(roles)) {
      // The timelock can grant the roles of the AccessManager once it holds ADMIN_ROLE
      for (let n = name === "PROPOSER_ROLE" ? 1 : adminGiven; n < complete.sent.length; n++) {
        const at = `${name} after transaction ${n}`;
        await start();
        const { message, sent } = await run(n, role.grant);
        expect(message, at).to.match(new RegExp(`${stranger} holds ${name}`));
        // After the deployer left the timelock, only a proposal can revoke a role of the timelock
        const left = sent.includes(x.timelock.interface.encodeFunctionData("renounceRole", [admin, x.deployer]));
        expect(message, at).to.match(name === "PROPOSER_ROLE" && left ? /a proposal must call revokeRole(?!.*cast send)/ : /cast send/);
        expect(sent.slice(n).filter(irreversible), at).to.deep.equal([]);
        expect((await x.manager.hasRole(0n, x.deployer))[0], at).to.equal(true);
        await (await role.revoke()).wait();
        await x.handoff();
        expect(await x.verify(), at).to.equal("governance-managed");
      }
    }
  });

  it("stops when the history can no longer be read before such a step, unless that was accepted", async function () {
    await (await x.manager.grantRole(Roles.MEMBERSHIP_TOKEN_MINTER_ROLE, x.deployer, 0)).wait();
    const run = (expected: object) => {
      let sent = false;
      rpc.send = async function (method: string, params?: any[]) {
        if (method === "eth_getLogs" && sent) throw new Error("range too large");
        sent ||= method === "eth_sendTransaction";
        return realSend.call(rpc, method, params);
      };
      return failure(x.handoff(expected)).finally(() => void (rpc.send = realSend));
    };
    expect(await run({})).to.match(/role history.*ALLOW_UNREAD_ROLE_HISTORY=true/);
    expect((await x.manager.hasRole(0n, x.deployer))[0]).to.equal(true);
    expect(await run({ allowUnreadRoleHistory: true })).to.equal("");
    expect(await x.verify()).to.equal("governance-managed");
  });

  it("without ADMIN_ROLE, a new run stops only for a timelock role that the deployer can still revoke", async function () {
    const stranger = ethers.Wallet.createRandom().address;
    const proposer = await x.timelock.PROPOSER_ROLE();
    await x.handoff();
    await rpc.send("hardhat_setBalance", [x.addresses.timelock, "0xde0b6b3a7640000"]);
    const timelock = await ethers.getImpersonatedSigner(x.addresses.timelock);
    // As a handoff that stopped between giving ADMIN_ROLE up and leaving the timelock
    await (await x.timelock.connect(timelock).grantRole(ethers.ZeroHash, x.deployer)).wait();
    await (await x.timelock.grantRole(proposer, stranger)).wait();
    await (await x.manager.connect(timelock).grantRole(0n, stranger, 0)).wait();
    expect(await failure(x.handoff())).to.match(new RegExp(`${stranger} holds PROPOSER_ROLE`)).and.not.to.match(/holds ADMIN_ROLE/);
    expect(await x.timelock.hasRole(ethers.ZeroHash, x.deployer)).to.equal(true);
    await (await x.timelock.revokeRole(proposer, stranger)).wait();
    await x.handoff();
    expect(await x.timelock.hasRole(ethers.ZeroHash, x.deployer)).to.equal(false);
    expect(await failure(x.verify())).to.match(new RegExp(`${stranger} holds ADMIN_ROLE`));
  });

  it("VERIFY fails, and a new run finishes, when only the timelock role was left", async function () {
    await x.handoff();
    const impersonated = await ethers.getImpersonatedSigner(x.addresses.timelock);
    await rpc.send("hardhat_setBalance", [x.addresses.timelock, "0xde0b6b3a7640000"]);
    for (const resume of [x.handoff, () => wireCommunityRoles(x.communityId, x.addresses, x.config)]) {
      await (await x.timelock.connect(impersonated).grantRole(ethers.ZeroHash, x.deployer)).wait();
      expect(await failure(x.verify())).to.match(/deployer holds DEFAULT_ADMIN_ROLE on the timelock/i);
      await resume();
      expect(await x.verify()).to.equal("governance-managed");
    }
    expect(await failure(wireCommunityRoles(x.communityId, x.addresses, x.adminManaged))).to.match(/already handed off/);
  });

  it("the deploy commands check the VRF wrapper before they deploy the shared infrastructure", function () {
    const run = spawnSync("npx", ["hardhat", "run", "scripts/hardhat/deploy-shared-infra.ts", "--network", "hardhat"], {
      cwd: hre.config.paths.root,
      env: { ...process.env, DISABLE_FORK: "1", JURY_VRF_WRAPPER: "", JURY_VRF_CONFIRMATIONS: "" },
      encoding: "utf8",
    });
    const output = run.stdout + run.stderr;
    expect(run.status).to.equal(1);
    expect(output).to.match(/Chain 31337 has no Chainlink VRF wrapper/);
    expect(output).not.to.match(/deploy:start|deploy:sent|deployed/i);
  });
});
