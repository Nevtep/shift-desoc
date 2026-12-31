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
      EXECUTION_DELAY: "7",
      PROPOSAL_THRESHOLD: "5",
    });
    expect(config.initialMembershipTokens).to.equal(1000n);
    expect(config.handoffToGovernance).to.equal(true);
    expect(config.supportedTokens).to.deep.equal([B, C]);
    expect(config.treasuryStableToken).to.equal(B);
    expect(config.executionDelay).to.equal(7);
    expect(config.proposalThreshold).to.equal(5n);
    const unset = communityConfigFromEnv(base, {});
    expect(unset.initialMembershipTokens).to.equal(0n);
    expect(unset.executionDelay).to.equal(base.executionDelay);
  });
});

describe("communityConfigFromEnv revenue policy (SHI-333)", () => {
  const base = defaultCommunityDeployConfig(A);

  it("defaults to a 50% investor cap and a 50/50 work/treasury split", () => {
    const config = communityConfigFromEnv(base, {});
    expect(config.investorShareCapBps).to.equal(5000);
    expect(config.workShareBps).to.equal(5000);
    expect(config.investmentArbitrator).to.equal(undefined);
  });

  it("reads INVESTOR_SHARE_CAP_BPS, WORK_SHARE_BPS and INVESTMENT_ARBITRATOR", () => {
    const config = communityConfigFromEnv(base, { INVESTOR_SHARE_CAP_BPS: "2500", WORK_SHARE_BPS: "0", INVESTMENT_ARBITRATOR: B });
    expect(config.investorShareCapBps).to.equal(2500);
    expect(config.workShareBps).to.equal(0);
    expect(config.investmentArbitrator).to.equal(B);
  });

  it("reads WORK_OFFERS_ARBITRATOR, with none by default", () => {
    expect(communityConfigFromEnv(base, {}).workOffersArbitrator).to.equal(undefined);
    expect(communityConfigFromEnv(base, { WORK_OFFERS_ARBITRATOR: B }).workOffersArbitrator).to.equal(B);
  });

  it("rejects basis points outside 0-10000 before any transaction", () => {
    expect(() => communityConfigFromEnv(base, { INVESTOR_SHARE_CAP_BPS: "10001" })).to.throw(/INVESTOR_SHARE_CAP_BPS must be a whole number/);
    expect(() => communityConfigFromEnv(base, { WORK_SHARE_BPS: "12.5" })).to.throw(/WORK_SHARE_BPS must be a whole number/);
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
