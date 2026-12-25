/**
 * Verifier reputation (SHI-302): accuracy of a juror's votes against the final outcome of engagement verification.
 * It reads panel votes only; it is independent of the participant's reputation by design.
 */
import { appealJurors, jurorAssignments, verifierPanels, verifierReputation, verifierReputationVotes } from "../../ponder.schema";
import { findRow } from "../store/find-row";

// `db` is Ponder's context.db; typed loosely like the other projection helpers in this indexer.
type Db = any;

export type PanelKind = "engagement" | "appeal";
export type FinalOutcome = "APPROVED" | "REJECTED";
/** `matched: null` is a missed vote. */
export type Verdict = { matched: boolean | null };
export type Totals = { votes: number; matches: number; missed: number };

const ZERO: Totals = { votes: 0, matches: 0, missed: 0 };

export const buildPanelId = (communityId: number, kind: PanelKind, subjectId: number) => `${communityId}:${kind}:${subjectId}`;
export const buildReputationId = (communityId: number, verifier: string) => `${communityId}:${verifier.toLowerCase()}`;

/** Null while there is nothing to count: no decision recorded. */
export function judge(decision: string | null | undefined, final: FinalOutcome): Verdict | null {
  if (decision === "NO_VOTE") return { matched: null };
  if (decision !== "APPROVE" && decision !== "REJECT") return null;
  return { matched: (decision === "APPROVE") === (final === "APPROVED") };
}

const count = (totals: Totals, verdict: Verdict, sign: 1 | -1): Totals =>
  verdict.matched === null
    ? { ...totals, missed: totals.missed + sign }
    : { ...totals, votes: totals.votes + sign, matches: totals.matches + (verdict.matched ? sign : 0) };

/** Replaces the verdict a juror already had on the same panel, so a flipped outcome never counts twice. */
export function applyVerdict(totals: Totals, previous: Verdict | null, next: Verdict): Totals {
  return count(previous ? count(totals, previous, -1) : totals, next, 1);
}

/** Basis points, null without votes. */
export const accuracyBps = ({ votes, matches }: Totals) => (votes === 0 ? null : Math.round((matches * 10_000) / votes));

export const toReputation = (row: Totals | null | undefined) => {
  const { votes, matches, missed } = row ?? ZERO;
  return { votes, matches, missed, accuracyBps: accuracyBps({ votes, matches, missed }) };
};

export async function projectVerifierPanel(
  db: Db,
  input: { communityId: number; kind: PanelKind; subjectId: number; jurors: readonly string[] }
) {
  const jurors = input.jurors.map((j) => j.toLowerCase());
  await db
    .insert(verifierPanels)
    .values({ id: buildPanelId(input.communityId, input.kind, input.subjectId), communityId: input.communityId, kind: input.kind, subjectId: input.subjectId, jurors })
    .onConflictDoUpdate({ jurors });
}

// Both juror tables are keyed `communityId:subjectId:juror` with a lowercase juror.
const jurorRow = (db: Db, communityId: number, kind: PanelKind, subjectId: number, juror: string) =>
  findRow(db, kind === "appeal" ? appealJurors : jurorAssignments, `${communityId}:${subjectId}:${juror}`);

const panelJurors = async (db: Db, communityId: number, kind: PanelKind, subjectId: number): Promise<string[]> =>
  (await findRow(db, verifierPanels, buildPanelId(communityId, kind, subjectId)))?.jurors ?? [];

/** An appeal has no non-participation event: an expired panel's silent jurors are recorded here. */
export async function recordAppealNoVotes(db: Db, input: { communityId: number; appealId: number; at: Date }) {
  for (const juror of await panelJurors(db, input.communityId, "appeal", input.appealId)) {
    const row = await jurorRow(db, input.communityId, "appeal", input.appealId, juror);
    if (!row || row.decision) continue;
    await db.update(appealJurors, { id: row.id }).set({ decision: "NO_VOTE", decidedAt: input.at });
  }
}

/** Scores every juror of a resolved panel; safe to run again with the same or a different outcome. */
export async function scorePanel(
  db: Db,
  input: { communityId: number; kind: PanelKind; subjectId: number; final: FinalOutcome; at: Date }
) {
  const { communityId, kind, subjectId } = input;
  for (const juror of await panelJurors(db, communityId, kind, subjectId)) {
    const next = judge((await jurorRow(db, communityId, kind, subjectId, juror))?.decision, input.final);
    if (!next) continue;
    const markerId = `${buildPanelId(communityId, kind, subjectId)}:${juror}`;
    const marker = await findRow(db, verifierReputationVotes, markerId);
    if (marker && marker.matched === next.matched) continue;

    const id = buildReputationId(communityId, juror);
    const totals = applyVerdict((await findRow(db, verifierReputation, id)) ?? ZERO, marker ? { matched: marker.matched } : null, next);
    const values = {
      votes: totals.votes,
      matches: totals.matches,
      missed: totals.missed,
      accuracyBps: accuracyBps(totals),
      updatedAt: input.at,
    };
    await db.insert(verifierReputation).values({ id, communityId, verifier: juror, ...values }).onConflictDoUpdate(values);
    await db
      .insert(verifierReputationVotes)
      .values({ id: markerId, communityId, matched: next.matched })
      .onConflictDoUpdate({ matched: next.matched });
  }
}
