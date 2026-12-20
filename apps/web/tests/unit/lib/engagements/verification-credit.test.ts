import { keccak256, stringToHex, type Abi, type Address } from "viem";
import { describe, expect, it } from "vitest";

import { readVerificationState, type VerificationReadClient } from "../../../../lib/engagements/verification-credit";

const ENGAGEMENTS = "0x0000000000000000000000000000000000000008" as Address;
const REGISTRY = "0x0000000000000000000000000000000000000009" as Address;
const TOKEN = "0x000000000000000000000000000000000000000a" as Address;
const PARAMS = "0x000000000000000000000000000000000000000b" as Address;
const ME = "0x00000000000000000000000000000000000000A1" as Address;
const OTHER = "0x00000000000000000000000000000000000000b2" as Address;
const APPROVED = 1;
const REJECTED = 2;
const EPOCH = 2_592_000n;
const NOW = 100n * EPOCH + 5n;

type Answers = Record<string, unknown>;

const engagement = (status: number, jurors: Address[]) => [200n, OTHER, "cid", status, 1n, 2n, jurors, 2, 1, true];
const appeal = (status: number, jurors: Address[]) => [50n, OTHER, "why", status, 1n, 2n, jurors, 2, 1, true];

/** An approved engagement with a juror who voted for it, who can claim. */
const ELIGIBLE: Answers = {
  getEngagement: engagement(APPROVED, [OTHER, ME]),
  isFinal: true,
  verificationAction: 7n,
  verificationFinalized: false,
  verificationClaimed: false,
  appealOf: 0n,
  getJurorVote: [true, true],
  actionRegistry: REGISTRY,
  getValuableAction: { membershipTokenReward: 10 },
  membershipToken: TOKEN,
  paramController: PARAMS,
  getUint256: 0n,
  VERIFICATION_EPOCH: EPOCH,
  verificationCreditsInEpoch: 0n,
};

function chain(over: Answers = {}) {
  const answers = { ...ELIGIBLE, ...over };
  const calls: { address: Address; functionName: string; args?: readonly unknown[] }[] = [];
  const client: VerificationReadClient = {
    readContract: async ({ address, abi, functionName, args }) => {
      const declared = (abi as Abi).find((item) => item.type === "function" && item.name === functionName);
      if (!declared || declared.type !== "function") throw new Error(`${functionName} is not in the compiled ABI`);
      expect(args?.length ?? 0).toBe(declared.inputs.length);
      calls.push({ address, functionName, args });
      const answer = answers[functionName];
      if (answer === undefined) throw new Error(`unexpected read ${functionName}`);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    getBlock: async () => ({ timestamp: NOW }),
  };
  return { client, calls };
}

const read = (over: Answers = {}, account: Address | undefined = ME) =>
  readVerificationState(chain(over).client, { engagements: ENGAGEMENTS, communityId: 1n, engagementId: 50n, account });

describe("readVerificationState (SHI-354)", () => {
  it("lets a juror who voted with the final outcome claim, and says the reward", async () => {
    expect(await read()).toEqual({ final: true, closed: false, reward: 10, claimBlock: null });
  });

  it("asks about this engagement and this wallet, and the limit of this community", async () => {
    const { client, calls } = chain();
    await readVerificationState(client, { engagements: ENGAGEMENTS, communityId: 3n, engagementId: 50n, account: ME });
    const argsOf = (name: string) => calls.find((call) => call.functionName === name);
    expect(argsOf("verificationClaimed")).toMatchObject({ address: ENGAGEMENTS, args: [50n, ME] });
    expect(argsOf("getJurorVote")).toMatchObject({ address: ENGAGEMENTS, args: [50n, ME] });
    expect(argsOf("getValuableAction")).toMatchObject({ address: REGISTRY, args: [7n] });
    expect(argsOf("getUint256")).toMatchObject({ address: PARAMS, args: [3n, keccak256(stringToHex("MAX_PANELS_PER_EPOCH"))] });
    expect(argsOf("verificationCreditsInEpoch")).toMatchObject({ address: ENGAGEMENTS, args: [ME, 100n] });
  });

  it.each([
    ["credits are off in the community", { verificationAction: 0n }, "creditsDisabled"],
    ["the outcome is not final", { isFinal: false }, "notFinal"],
    ["it was claimed already", { verificationClaimed: true }, "alreadyClaimed"],
    ["the wallet was not in the jury", { getEngagement: engagement(APPROVED, [OTHER]) }, "notJuror"],
    ["the juror did not vote", { getJurorVote: [false, false] }, "didNotVote"],
    ["the juror voted against an approval", { getJurorVote: [true, false] }, "votedAgainst"],
    ["the juror voted for a rejected engagement", { getEngagement: engagement(REJECTED, [ME]) }, "votedAgainst"],
    ["the default limit of 10 is reached", { verificationCreditsInEpoch: 10n }, "limitReached"],
    ["the limit of the community is reached", { getUint256: 2n, verificationCreditsInEpoch: 2n }, "limitReached"],
  ])("does not let claim when %s", async (_case, over, claimBlock) => {
    expect((await read(over)).claimBlock).toBe(claimBlock);
  });

  it("lets a juror claim who voted against a rejected engagement, and under the limit of the community", async () => {
    expect((await read({ getEngagement: engagement(REJECTED, [ME]), getJurorVote: [true, false] })).claimBlock).toBeNull();
    expect((await read({ getUint256: 20n, verificationCreditsInEpoch: 19n })).claimBlock).toBeNull();
  });

  describe("with an appeal", () => {
    const appealed = { getEngagement: engagement(APPROVED, [OTHER]), appealOf: 4n, getAppeal: appeal(APPROVED, [ME]) };

    it("reads the vote of a juror of the appeal", async () => {
      expect((await read({ ...appealed, getAppealJurorVote: [true, true] })).claimBlock).toBeNull();
      expect((await read({ ...appealed, getAppealJurorVote: [true, false] })).claimBlock).toBe("votedAgainst");
      expect((await read({ ...appealed, getAppealJurorVote: [false, false] })).claimBlock).toBe("didNotVote");
    });

    it("judges a juror of both panels by the first one, as the contract does", async () => {
      const both = { ...appealed, getEngagement: engagement(APPROVED, [ME]), getJurorVote: [true, false], getAppealJurorVote: [true, true] };
      expect((await read(both)).claimBlock).toBe("votedAgainst");
    });

    it("does not count a wallet in neither panel", async () => {
      expect((await read({ ...appealed, getAppeal: appeal(APPROVED, [OTHER]) })).claimBlock).toBe("notJuror");
    });
  });

  it("needs a wallet to claim, and still says whether the verification can be closed", async () => {
    const { client, calls } = chain({ verificationFinalized: true });
    const state = await readVerificationState(client, { engagements: ENGAGEMENTS, communityId: 1n, engagementId: 50n });
    expect(state).toEqual({ final: true, closed: true, reward: 10, claimBlock: "disconnected" });
    expect(calls.map((call) => call.functionName)).not.toContain("verificationClaimed");
  });

  it("has no reward to show while credits are off", async () => {
    expect((await read({ verificationAction: 0n })).reward).toBeNull();
  });

  it.each(Object.keys(ELIGIBLE))("throws when %s cannot be read, instead of assuming an answer", async (functionName) => {
    await expect(read({ [functionName]: new Error("RPC down") })).rejects.toThrow("RPC down");
  });

  it.each(["isFinal", "verificationFinalized", "verificationAction", "verificationClaimed", "getJurorVote", "getEngagement", "verificationCreditsInEpoch"])(
    "throws when %s answers something else",
    async (functionName) => {
      await expect(read({ [functionName]: "what" })).rejects.toThrow();
    },
  );
});
