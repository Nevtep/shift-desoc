import { expect } from "chai";
import { communityConfigFromEnv, stagedConfigFromEnv } from "../../scripts/hardhat/env-config";
import { defaultCommunityDeployConfig, resolveTreasuryGuardians, treasuryGuardiansFromEnv } from "../../scripts/hardhat/community-deploy-lib";

const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";
const C = "0x3333333333333333333333333333333333333333";

// Every Hardhat script (deploy, wiring, rehearsal) builds its config through this one function, so the env
// the owner exports means the same thing in deploy, wiring and VERIFY.
describe("communityConfigFromEnv", () => {
  const base = defaultCommunityDeployConfig(A);

  it("reads TREASURY_GUARDIANS so wiring grants the same guardians VERIFY expects", () => {
    const config = communityConfigFromEnv(base, { TREASURY_GUARDIANS: ` ${B}, ${C} ,` });
    expect(config.treasuryGuardians).to.deep.equal([B, C]);
    expect(resolveTreasuryGuardians(config)).to.deep.equal([B, C]);
    const saved = process.env.TREASURY_GUARDIANS;
    process.env.TREASURY_GUARDIANS = `${B},${C}`;
    try {
      expect(treasuryGuardiansFromEnv(A)).to.deep.equal(resolveTreasuryGuardians(config));
    } finally {
      if (saved === undefined) delete process.env.TREASURY_GUARDIANS;
      else process.env.TREASURY_GUARDIANS = saved;
    }
  });

  it("defaults the guardians to the founder when TREASURY_GUARDIANS is unset", () => {
    const config = communityConfigFromEnv(base, { FOUNDER_ADDRESS: B });
    expect(config.treasuryGuardians).to.equal(undefined);
    expect(resolveTreasuryGuardians(config)).to.deep.equal([B]);
  });

  it("keeps the previous parsing of the other variables", () => {
    const config = communityConfigFromEnv(base, {
      INITIAL_MEMBERSHIP_TOKENS: "1000",
      HANDOFF_TO_GOVERNANCE: "true",
      SUPPORTED_TOKENS: `${B},${C}`,
      TREASURY_STABLE_TOKEN: B,
      VOTING_PERIOD: "7",
      PROPOSAL_THRESHOLD: "5",
    });
    expect(config.initialMembershipTokens).to.equal(1000n);
    expect(config.handoffToGovernance).to.equal(true);
    expect(config.supportedTokens).to.deep.equal([B, C]);
    expect(config.treasuryStableToken).to.equal(B);
    expect(config.votingPeriod).to.equal(7);
    expect(config.proposalThreshold).to.equal(5n);
    const unset = communityConfigFromEnv(base, {});
    expect(unset.initialMembershipTokens).to.equal(0n);
    expect(unset.votingPeriod).to.equal(base.votingPeriod);
  });
});

describe("stagedConfigFromEnv (deploy-hardhat-staged)", () => {
  const base = defaultCommunityDeployConfig(A);

  it("wires everything VERIFY reads from the same env, the arbitrator included", () => {
    const config = stagedConfigFromEnv(base, { COMMERCE_ARBITRATOR: B, TREASURY_GUARDIANS: C }, A);
    expect(config.commerceArbitrator).to.equal(B);
    expect(config.treasuryGuardians).to.deep.equal([C]);
    expect(config.allowLegacyEoaTreasury).to.equal(true);
    expect(config.treasuryStableToken).to.equal(A);
  });
});
