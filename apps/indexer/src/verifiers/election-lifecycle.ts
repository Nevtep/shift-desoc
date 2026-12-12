import { electionCandidates, electionVotes, verifierElections } from "../../ponder.schema";

// `db` is Ponder's context.db; typed loosely like the other projection helpers in this indexer.
type Db = any;
type Meta = { txHash: string; logIndex: number; blockNumber: bigint; occurredAt: Date };

export const buildElectionId = (communityId: number, electionId: bigint) => `${communityId}:${electionId}`;
export const buildCandidateId = (communityId: number, electionId: bigint, candidate: string) =>
  `${communityId}:${electionId}:${candidate.toLowerCase()}`;
const buildVoteId = buildCandidateId;

export async function projectElectionCreated(
  db: Db,
  input: {
    communityId: number; electionId: bigint; seats: number; applyEnd: bigint; voteEnd: bigint;
    termDuration: bigint; snapshot: bigint; metadataCid: string;
  } & Meta
) {
  await db
    .insert(verifierElections)
    .values({
      id: buildElectionId(input.communityId, input.electionId),
      communityId: input.communityId,
      electionId: input.electionId,
      seats: input.seats,
      applyEnd: input.applyEnd,
      voteEnd: input.voteEnd,
      termDuration: input.termDuration,
      snapshot: input.snapshot,
      metadataCid: input.metadataCid,
      finalized: false,
      winners: "[]",
      termEnd: null,
      createdAtBlock: input.blockNumber,
      createdTxHash: input.txHash,
      createdAt: input.occurredAt,
      updatedAtBlock: input.blockNumber,
    })
    .onConflictDoNothing();
}

export async function projectCandidateApplied(
  db: Db,
  input: { communityId: number; electionId: bigint; candidate: string; platformCid: string } & Meta
) {
  await db
    .insert(electionCandidates)
    .values({
      id: buildCandidateId(input.communityId, input.electionId, input.candidate),
      communityId: input.communityId,
      electionId: input.electionId,
      candidate: input.candidate.toLowerCase(),
      platformCid: input.platformCid,
      tally: 0n,
      appliedAt: input.occurredAt,
      updatedAtBlock: input.blockNumber,
    })
    .onConflictDoNothing();
}

/** The contract allows one vote per wallet, so a replayed event must not add its weight twice. */
export async function projectElectionVoteCast(
  db: Db,
  input: { communityId: number; electionId: bigint; voter: string; candidate: string; weight: bigint } & Meta
) {
  const voteId = buildVoteId(input.communityId, input.electionId, input.voter);
  if (await db.find(electionVotes, { id: voteId })) return;
  await db
    .insert(electionVotes)
    .values({
      id: voteId,
      communityId: input.communityId,
      electionId: input.electionId,
      voter: input.voter.toLowerCase(),
      candidate: input.candidate.toLowerCase(),
      weight: input.weight,
      castAt: input.occurredAt,
      txHash: input.txHash,
    })
    .onConflictDoNothing();
  const candidateId = buildCandidateId(input.communityId, input.electionId, input.candidate);
  const candidate = await db.find(electionCandidates, { id: candidateId });
  if (candidate) {
    await db.update(electionCandidates, { id: candidateId }).set({ tally: candidate.tally + input.weight, updatedAtBlock: input.blockNumber });
  }
}

export async function projectElectionFinalized(
  db: Db,
  input: { communityId: number; electionId: bigint; winners: string[]; termEnd: bigint } & Meta
) {
  const id = buildElectionId(input.communityId, input.electionId);
  if (!(await db.find(verifierElections, { id }))) return;
  await db
    .update(verifierElections, { id })
    .set({ finalized: true, winners: JSON.stringify(input.winners.map((w) => w.toLowerCase())), termEnd: input.termEnd, updatedAtBlock: input.blockNumber });
}

export type ElectionPhase = "applying" | "voting" | "awaiting_finalize" | "finalized";

/** Same boundaries as the contract: apply while now <= applyEnd, vote while applyEnd < now <= voteEnd. */
export function deriveElectionPhase(e: { applyEnd: bigint; voteEnd: bigint; finalized: boolean }, nowSeconds: bigint): ElectionPhase {
  if (e.finalized) return "finalized";
  if (nowSeconds <= e.applyEnd) return "applying";
  if (nowSeconds <= e.voteEnd) return "voting";
  return "awaiting_finalize";
}

type ElectionRow = typeof verifierElections.$inferSelect;
type CandidateRow = typeof electionCandidates.$inferSelect;
type VoteRow = Pick<typeof electionVotes.$inferSelect, "electionId">;

export function buildElectionsResponse(communityId: number, elections: ElectionRow[], candidates: CandidateRow[], votes: VoteRow[], nowSeconds: bigint) {
  const items = [...elections]
    .sort((a, b) => (a.electionId === b.electionId ? 0 : a.electionId > b.electionId ? -1 : 1))
    .map((e) => {
      const winners = JSON.parse(e.winners) as string[];
      const list = candidates
        .filter((c) => c.electionId === e.electionId)
        .sort((a, b) => (a.tally === b.tally ? 0 : a.tally > b.tally ? -1 : 1))
        .map((c) => ({ candidate: c.candidate, platformCid: c.platformCid, tally: c.tally, elected: winners.includes(c.candidate) }));
      return {
        electionId: e.electionId,
        seats: e.seats,
        applyEnd: e.applyEnd,
        voteEnd: e.voteEnd,
        termDuration: e.termDuration,
        termEnd: e.termEnd,
        snapshot: e.snapshot,
        metadataCid: e.metadataCid,
        phase: deriveElectionPhase(e, nowSeconds),
        winners,
        candidates: list,
        voterCount: votes.filter((v) => v.electionId === e.electionId).length,
      };
    });
  return { communityId, items };
}
