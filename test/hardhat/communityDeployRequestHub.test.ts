import { expect } from "chai";
import hre from "hardhat";
import {
  CommunityDeployConfig,
  defaultCommunityDeployConfig,
  deployCommunityStack,
  verifyCommunityDeployment,
  wireCommunityRoles,
} from "../../scripts/hardhat/community-deploy-lib";
import { deployStableToken } from "../../scripts/hardhat/local-stable-token";
import { deployMockVrfWrapper } from "../../scripts/hardhat/local-vrf-wrapper";

const { ethers } = hre;

const failure = async (run: () => Promise<unknown>) => {
  try {
    await run();
    return "";
  } catch (error) {
    return String(error);
  }
};

// SHI-351: anyone can call the hub, so nobody may use it, or move it to another community, while the deploy runs.
describe("Community deploy request hub (SHI-351)", function () {
  this.timeout(900_000);

  it("serves only its community, and opens when the registry lists it", async function () {
    const [deployer, stranger] = await ethers.getSigners();
    const config: CommunityDeployConfig = {
      ...defaultCommunityDeployConfig(deployer.address),
      communityName: "Request Hub",
      allowLegacyEoaTreasury: true,
      treasuryVault: deployer.address,
      treasuryStableToken: await deployStableToken(deployer),
      supportedTokens: [deployer.address],
      juryVrfWrapper: await deployMockVrfWrapper(deployer),
      juryVrfConfirmations: 30,
      initialMembershipTokens: 0n,
    };
    const { communityId, addresses } = await deployCommunityStack(config);
    const otherId = communityId + 1;
    const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);
    const hub = await ethers.getContractAt("RequestHub", addresses.requestHub, stranger);
    expect(await hub.communityId()).to.equal(BigInt(communityId));

    // What the stranger could have done at every block of the deploy
    const tryAt = (id: number, blockTag: number) =>
      failure(() => hub.createRequest.staticCall(id, "title", "cid", [], { blockTag }));
    const last = await ethers.provider.getBlockNumber();
    const seen: string[] = [];
    for (let block = last; (await ethers.provider.getCode(addresses.requestHub, block)) !== "0x"; block -= 1) {
      expect(await tryAt(otherId, block), `block ${block}`).to.match(/Community mismatch/);
      const error = await tryAt(communityId, block);
      const reason = /Community does not exist|RequestHub not registered for community/.exec(error);
      const state = reason?.[0] ?? (error || "open");
      if (seen[0] !== state) seen.unshift(state);
    }
    expect(seen).to.deep.equal(["Community does not exist", "RequestHub not registered for community", "open"]);

    await wireCommunityRoles(communityId, addresses, config);
    const verify = (changes: object = {}) =>
      verifyCommunityDeployment(communityId, { ...addresses, ...changes }, deployer.address, undefined, undefined, undefined, undefined, undefined, config);
    expect(await verify()).to.equal("admin-managed");

    // VERIFY: a hub built for another community or another registry
    const Hub = await ethers.getContractFactory("RequestHub");
    for (const args of [[addresses.communityRegistry, otherId], [addresses.paramController, communityId]] as const) {
      const wrong = await (await Hub.deploy(...args)).getAddress();
      await (await registry.setModuleAddress(communityId, ethers.id("requestHub"), wrong)).wait();
      expect(await failure(() => verify({ requestHub: wrong }))).to.match(/RequestHub belongs to another community or registry/);
    }
  });
});
