import { deployStableToken } from "../../scripts/hardhat/local-stable-token";
import { deployMockVrfWrapper } from "../../scripts/hardhat/local-vrf-wrapper";
import { expect } from "chai";
import hre from "hardhat";
import {
  defaultCommunityDeployConfig,
  deployCommunityStack,
  loadDeploymentFile,
  verifyCommunityDeployment,
  wireCommunityRoles,
} from "../../scripts/hardhat/community-deploy-lib";

describe("Community deploy dry-run", function () {
  it("deploys stack, wires roles, and verifies invariants", async function () {
    this.timeout(600_000);

    const { ethers } = hre;
    const [deployer] = await ethers.getSigners();

    const config = defaultCommunityDeployConfig(deployer.address);
    config.allowLegacyEoaTreasury = true; // legacy dry run: no Safe on the local network
    config.communityName = "DryRun Community";
    config.treasuryVault = deployer.address;
    config.treasuryStableToken = await deployStableToken(deployer);
    config.juryVrfWrapper = await deployMockVrfWrapper(deployer);
    config.supportedTokens = [deployer.address];

    const { communityId, addresses } = await deployCommunityStack(config);
    expect(communityId).to.be.greaterThan(0);

    // SHI-347: what the registry shows is what the Governor applies, in seconds (1 day and 5 days).
    const governor = await ethers.getContractAt("ShiftGovernor", addresses.governor);
    expect(await governor.CLOCK_MODE()).to.equal("mode=timestamp");
    expect(await governor.votingDelay()).to.equal(86_400n);
    expect(await governor.votingPeriod()).to.equal(432_000n);
    const paramController = await ethers.getContractAt("ParamController", addresses.paramController);
    const [debateWindow, voteWindow] = await paramController.getGovernanceParams(communityId);
    expect(debateWindow).to.equal(await governor.votingDelay());
    expect(voteWindow).to.equal(await governor.votingPeriod());
    const { configuration, startBlock } = loadDeploymentFile(hre.network.name)!;
    // SHI-349: the role history is read from here, so it must be a block before the community existed
    expect(await ethers.provider.getCode(addresses.accessManager, startBlock)).to.equal("0x");
    expect(configuration).to.include({ votingDelay: 86_400, votingPeriod: 432_000 });

    await wireCommunityRoles(communityId, addresses, config);
    await verifyCommunityDeployment(communityId, addresses);
  });
});
