import { moduleKeys } from "../../src/discovery/module-keys";
import { createFakeDb, fakeEvent } from "./fake-indexing-db";
import { emit } from "./ponder-stub";

export const ENGAGEMENTS = "0x00000000000000000000000000000000000000e1";
export const MANAGER = "0x00000000000000000000000000000000000000a1";
export const APPEAL_BASE = 1n << 128n;
export const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;

/** Source of random numbers: in no registry, only `JuryRequested` names it. */
export const RANDOMNESS = "0x00000000000000000000000000000000000000c1";

/** Drives the real handlers of one community the way the contracts emit, one transaction per call. */
export const createFlow = ({ db = createFakeDb(), communityId = 3, engagements = ENGAGEMENTS, manager = MANAGER } = {}) => {
  const community = BigInt(communityId);
  db.__seedWindow({ emitterAddress: engagements, communityId, moduleKey: moduleKeys.ENGAGEMENTS });
  db.__seedWindow({ emitterAddress: manager, communityId, moduleKey: moduleKeys.VERIFIER_MANAGER });
  const context = { db, network: { chainId: 84532 } };
  let block = 100;
  const tx = () => `0x${(++block).toString(16).padStart(64, "0")}`;
  const sent: Array<[string, any]> = [];
  const send = (name: string, args: Record<string, unknown>, hash: string, emitter = name.startsWith("VerifierManager") ? manager : engagements) => {
    const event = fakeEvent(args, { emitter, tx: hash, block, ts: 1_700_000_000 + block });
    sent.push([name, event]);
    return emit(name, event, context);
  };
  /** Delivers again the events already sent (all of them, or those of one name). */
  const replay = async (only?: string) => {
    for (const [name, event] of [...sent]) if (!only || name === only) await emit(name, event, context);
  };

  const submit = (engagementId: bigint, participant = addr(0xfeed)) =>
    send("Engagements:EngagementSubmitted", { engagementId, typeId: 1n, participant, evidenceCID: "cid" }, tx());
  const draw = async (engagementId: bigint, jurors: string[]) => {
    const hash = tx();
    await send("VerifierManager:JurorsSelected", { engagementId, communityId: community, jurors, powers: jurors.map(() => 1n), seed: 1n, weighted: false }, hash);
    await send("Engagements:JurorsAssigned", { engagementId, jurors }, hash);
  };
  const resolved = (engagementId: bigint, status: number, hash = tx()) =>
    send("Engagements:EngagementResolved", { engagementId, status, finalApprovals: 0, finalRejections: 0 }, hash);
  const vote = (engagementId: bigint, verifier: string, approve: boolean) =>
    send("Engagements:EngagementVerified", { engagementId, verifier, approve }, tx());
  const expire = async (engagementId: bigint, silent: string[]) => {
    const hash = tx();
    await send("Engagements:JurorsNonParticipation", { engagementId, jurors: silent }, hash);
    await resolved(engagementId, 2, hash);
  };
  const appeal = (appealId: bigint, engagementId: bigint) =>
    send("Engagements:AppealSubmitted", { appealId, engagementId, appellant: addr(0xfeed), reason: "please" }, tx());
  const drawAppeal = async (appealId: bigint, engagementId: bigint, jurors: string[]) => {
    const hash = tx();
    await send("VerifierManager:JurorsSelected", { engagementId: APPEAL_BASE + appealId, communityId: community, jurors, powers: jurors.map(() => 1n), seed: 1n, weighted: false }, hash);
    await send("Engagements:AppealJurorsAssigned", { appealId, engagementId, jurors }, hash);
  };
  /** `outcome` closes the appeal in the same transaction as this vote, like `voteAppeal` reaching quorum. */
  const voteAppeal = async (appealId: bigint, engagementId: bigint, juror: string, approve: boolean, outcome?: 1 | 2) => {
    const hash = tx();
    await send("Engagements:AppealVoted", { appealId, juror, approve }, hash);
    if (outcome === undefined) return;
    if (outcome === 1) await resolved(engagementId, 1, hash);
    await send("Engagements:AppealResolved", { appealId, status: outcome }, hash);
  };
  const expireAppeal = (appealId: bigint) => send("Engagements:AppealResolved", { appealId, status: 2 }, tx());


  /** `submit` and `submitAppeal` request the number in their own transaction. */
  const request = (requestId: bigint, engagementId: bigint, appealId = 0n, randomness = RANDOMNESS) =>
    send("Engagements:JuryRequested", { engagementId, appealId, requestId, randomness, price: 11_000_000_000_000n }, tx());
  const numberArrives = (requestId: bigint, selectionId: bigint, randomness = RANDOMNESS) =>
    send("JuryRandomness:NumberReceived", { requestId, selectionId, number: 99n }, tx(), randomness);

  return { db, replay, request, numberArrives, send, tx, submit, draw, vote, resolved, expire, appeal, drawAppeal, voteAppeal, expireAppeal };
};
