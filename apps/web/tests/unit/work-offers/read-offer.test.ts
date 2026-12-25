import { describe, expect, it, vi } from "vitest";
import { encodeFunctionResult, decodeFunctionResult, toFunctionSelector, zeroAddress, type Abi, type Address } from "viem";

import artifact from "../../../abis/WorkOffers.json";
import { readDeliverable, readOfferState, readHeldTask } from "../../../lib/work-offers/read-offer";
import { ARBITRATOR, DAY, ENGAGEMENTS, FUNDER, MODULE, NOW, OTHER, SAFE, TIMEOUT, USDC, WORKER } from "./helpers";

const abi = artifact.abi as Abi;
const CREDENTIALS = "0x00000000000000000000000000000000000000b1" as Address;
const PERMISSIONS = "0x00000000000000000000000000000000000000b2" as Address;
const ACCESS = "0x00000000000000000000000000000000000000b3" as Address;
const ACTIONS = "0x00000000000000000000000000000000000000b4" as Address;
const VERIFIERS = "0x00000000000000000000000000000000000000b5" as Address;
const ROLE = `0x${"11".repeat(32)}`;
const NO_REQUIREMENT = { kind: 0, id: `0x${"00".repeat(32)}` };

type Reads = Record<string, unknown | ((args: readonly unknown[], address: string) => unknown)>;

const offer = (over: Record<string, unknown> = {}, terms: Record<string, unknown> = {}) => {
  const result = {
    terms: {
      funder: FUNDER, fromTreasury: false, actionTypeId: 3n, currency: USDC, amount: 5n, deliveryPeriod: 7 * DAY, reviewPeriod: 5 * DAY,
      engagements: ENGAGEMENTS, arbitrator: ARBITRATOR, arbitratorExtraData: "0x", descriptionURI: "ipfs://d", ...terms,
    },
    status: 1, chosenWorker: zeroAddress, worker: zeroAddress, deadline: 0n, engagementsBefore: 0n, engagementId: 0n, approved: false,
    reviewEnds: 0n, disputedAt: 0n, disputeId: 0n, ...over,
  };
  return decodeFunctionResult({ abi, functionName: "getOffer", data: encodeFunctionResult({ abi, functionName: "getOffer", result } as never) } as never);
};
const engagement = (over: { participant?: string; typeId?: bigint; status?: number; deadline?: number; jurors?: string[]; resolved?: boolean } = {}) => [
  over.typeId ?? 3n, over.participant ?? WORKER, "cid", over.status ?? 0, BigInt(NOW - DAY), BigInt(over.deadline ?? NOW + DAY), over.jurors ?? [OTHER], 0n, 0n, over.resolved ?? false,
];

function client(reads: Reads) {
  const base: Reads = {
    getOffer: offer(), paused: false, ARBITRATION_TIMEOUT: BigInt(TIMEOUT), isMember: true, taskOf: 0n, cannotTakeAgain: false, permissions: PERMISSIONS,
    arbitrationCost: 77n, actionRegistry: ACTIONS, verifierManager: VERIFIERS, isValuableActionActive: true, getValuableAction: { maxConcurrent: 2n, panelSize: 3n },
    getParticipantCooldown: 0n, activeEngagementCounts: 0n, getEligibleVerifierCount: 5n, hasVerifierPower: false,
  };
  const all = { ...base, ...reads };
  return {
    getBlock: vi.fn(async () => ({ timestamp: BigInt(NOW) })),
    readContract: vi.fn(async ({ functionName, args = [], address }: { functionName: string; args?: readonly unknown[]; address: string }) => {
      if (!(functionName in all)) throw new Error(`unexpected read ${functionName}`);
      const value = all[functionName];
      const out = typeof value === "function" ? (value as (a: readonly unknown[], t: string) => unknown)(args, address) : value;
      if (out instanceof Error) throw out;
      return out;
    }),
  };
}

const input = (account?: Address, positions: Array<{ positionTokenId: string; roleTypeId: string | null }> | Error = []) => ({
  moduleAddress: MODULE,
  offerId: 4n,
  account,
  modules: { engagementsManager: ENGAGEMENTS, credentialManager: CREDENTIALS, accessManager: ACCESS },
  positionsOf: async () => {
    if (positions instanceof Error) throw positions;
    return positions;
  },
});

describe("readOfferState: the offer's own contract says what is possible", () => {
  it("reads every fact of an open offer, the arbitrator's limit included, from the offer's contract", async () => {
    const c = client({});
    const state = (await readOfferState(c, input(OTHER)))!;
    expect(state.offer).toMatchObject({ status: "OPEN", offerId: 4n });
    expect(state.facts).toMatchObject({ now: NOW, paused: false, arbitrationTimeout: TIMEOUT, engagementsReplaced: false, chosenCannotTake: false });
    expect(state.facts.viewer).toMatchObject({ address: OTHER, isMember: true, heldTask: 0n, cannotTakeAgain: false });
    expect(state.action).toEqual({ active: true, nextAllowed: 0, openEngagements: 0, maxConcurrent: 2, panelSize: 3, eligibleVerifiers: 5, isVerifier: false });
    for (const name of ["getOffer", "paused", "ARBITRATION_TIMEOUT", "taskOf"]) {
      expect(c.readContract).toHaveBeenCalledWith(expect.objectContaining({ address: MODULE, functionName: name }));
    }
  });

  it("an offer that does not exist is null, and a failed read throws", async () => {
    expect(await readOfferState(client({ getOffer: offer({ status: 0 }) }), input())).toBeNull();
    await expect(readOfferState(client({ getOffer: new Error("rpc") }), input())).rejects.toThrow("rpc");
  });

  it("notices a replaced engagements contract and a chosen worker who already had the offer", async () => {
    const state = (await readOfferState(client({ getOffer: offer({ chosenWorker: WORKER }, { engagements: OTHER }), cannotTakeAgain: (args: readonly unknown[]) => String(args[1]).toLowerCase() === WORKER }), input(OTHER)))!;
    expect(state.facts).toMatchObject({ engagementsReplaced: true, chosenCannotTake: true });
  });

  it("without the action's facts it says so instead of hiding the warning", async () => {
    const state = (await readOfferState(client({ getEligibleVerifierCount: new Error("rpc") }), input(OTHER)))!;
    expect(state.action).toBeNull();
  });

  it.each([
    ["no jury yet", engagement({ jurors: [] }), { isFinal: false }, { phase: "drawing", until: NOW + DAY }],
    ["voting", engagement(), { isFinal: false }, { phase: "voting", until: NOW + DAY }],
    ["the vote expired", engagement({ deadline: NOW - 1 }), { isFinal: false }, { phase: "expired", noJury: false }],
    ["no jury in time", engagement({ jurors: [], deadline: NOW - 1 }), { isFinal: false }, { phase: "expired", noJury: true }],
    ["approved", engagement({ status: 1, resolved: true }), { isFinal: true }, { phase: "final", approved: true }],
    ["rejected, can appeal", engagement({ status: 2, resolved: true }), { isFinal: false, appealOf: 0n, resolvedAt: BigInt(NOW - 5), APPEAL_WINDOW: 100n }, { phase: "appealOpen", until: NOW + 95 }],
    ["appealed", engagement({ status: 2, resolved: true }), { isFinal: false, appealOf: 3n, resolvedAt: BigInt(NOW - 5), APPEAL_WINDOW: 100n }, { phase: "appealed" }],
    ["rejected for good", engagement({ status: 2, resolved: true }), { isFinal: true }, { phase: "final", approved: false }],
  ])("DELIVERED: %s", async (_name, row, reads, jury) => {
    const state = (await readOfferState(client({ getOffer: offer({ status: 3, worker: WORKER, engagementId: 12n }), getEngagement: row, ...reads }), input()))!;
    expect(state.facts.jury).toEqual(jury);
  });

  it("reads the arbitrator's fee while someone can go to them", async () => {
    const review = offer({ status: 4, worker: WORKER, engagementId: 12n, approved: true, reviewEnds: BigInt(NOW + 5) });
    expect((await readOfferState(client({ getOffer: review }), input()))!.fee).toBe(77n);
    expect((await readOfferState(client({ getOffer: review, arbitrationCost: new Error("down") }), input()))!.fee).toBeNull();
  });
});

describe("readOfferState: who manages a treasury offer", () => {
  const review = offer({ status: 4, worker: WORKER, engagementId: 12n, approved: true, reviewEnds: BigInt(NOW + 5) }, { fromTreasury: true, funder: SAFE });
  const selector = { accept: toFunctionSelector("accept(uint256,uint256)"), object: toFunctionSelector("object(uint256,string,uint256)") };

  it("the authority acts without a position", async () => {
    const state = (await readOfferState(client({ getOffer: review, canCall: [true, 0] }), input(OTHER)))!;
    expect(state.facts.viewer!.permits).toEqual({ accept: 0n, object: 0n });
  });

  it("finds the position the permission asks for and confirms it with the contract", async () => {
    const passes = vi.fn((args: readonly unknown[]) => args[2] === selector.object && args[3] === 9n);
    const state = (await readOfferState(
      client({ getOffer: review, canCall: [false, 0], getRequirement: (args: readonly unknown[]) => (args[1] === selector.object ? { kind: 1, id: ROLE } : NO_REQUIREMENT), passes }),
      input(OTHER, [{ positionTokenId: "8", roleTypeId: `0x${"22".repeat(32)}` }, { positionTokenId: "9", roleTypeId: ROLE }])
    ))!;
    expect(state.facts.viewer!.permits).toEqual({ object: 9n });
    expect(passes).toHaveBeenCalledWith([OTHER, MODULE, selector.object, 9n], PERMISSIONS);
  });

  it("finds the credential when the permission asks for one", async () => {
    const state = (await readOfferState(
      client({ getOffer: review, canCall: [false, 0], getRequirement: { kind: 2, id: ROLE }, credentialTokenId: 6n, passes: true }),
      input(OTHER)
    ))!;
    expect(state.facts.viewer!.permits).toEqual({ accept: 6n, object: 6n });
  });

  it("a delayed grant or a position closed since then gives nothing", async () => {
    const reads = { getOffer: review, canCall: [false, 60], getRequirement: { kind: 1, id: ROLE }, passes: false };
    const state = (await readOfferState(client(reads), input(OTHER, [{ positionTokenId: "9", roleTypeId: ROLE }])))!;
    expect(state.facts.viewer!.permits).toEqual({});
    expect(state.permitsUnknown).toBe(false);
  });

  it("says when the permission could not be checked: it is not the same as not having one", async () => {
    const reads = { getOffer: review, canCall: [false, 0], getRequirement: { kind: 1, id: ROLE } };
    const state = (await readOfferState(client(reads), input(OTHER, new Error("indexer down"))))!;
    expect(state).toMatchObject({ permitsUnknown: true });
  });

  it("does not look for permissions on a member's offer", async () => {
    const c = client({ getOffer: offer({ status: 4, worker: WORKER, reviewEnds: BigInt(NOW + 5) }) });
    await readOfferState(c, input(FUNDER));
    expect(c.readContract).not.toHaveBeenCalledWith(expect.objectContaining({ functionName: "canCall" }));
  });
});

describe("readDeliverable: only engagements the contract would accept", () => {
  const taken = { engagements: ENGAGEMENTS, actionTypeId: 3n, engagementsBefore: 10n };
  it("the worker's own, of this action, submitted after taking", async () => {
    const rows: Record<string, unknown> = {
      "11": engagement(), "12": engagement({ participant: OTHER }), "13": engagement({ typeId: 4n }), "14": engagement({ status: 2, resolved: true }), "9": engagement(),
    };
    const c = client({ lastEngagementId: 14n, getEngagement: (args: readonly unknown[]) => rows[String(args[0])] });
    expect(await readDeliverable(c, taken, WORKER, [9n, 11n])).toEqual([
      { engagementId: 14n, status: "REJECTED", resolved: true },
      { engagementId: 11n, status: "PENDING", resolved: false },
    ]);
  });
  it("looks at the newest ones only, plus those the indexer knows", async () => {
    const getEngagement = vi.fn((args: readonly unknown[]) => (args[0] === 20n || args[0] === 500n ? engagement() : engagement({ participant: OTHER })));
    const c = client({ lastEngagementId: 500n, getEngagement });
    expect((await readDeliverable(c, taken, WORKER, [20n])).map((e) => e.engagementId)).toEqual([500n, 20n]);
    expect(getEngagement.mock.calls.length).toBeLessThanOrEqual(51);
  });
});

it("readHeldTask: the task someone holds in this contract", async () => {
  expect(await readHeldTask(client({ taskOf: 4n }), MODULE, WORKER)).toBe(4n);
});
