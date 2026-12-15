import { appealJurors, engagementAppeals } from "../../ponder.schema";
import { findRow } from "../store/find-row";
import { buildAppealProjectionId } from "./projection";

// `db` is Ponder's context.db; typed loosely like the other projection helpers in this indexer.
type Db = any;

export const buildAppealJurorId = (communityId: number, appealId: number, juror: string) =>
  `${communityId}:${appealId}:${juror.toLowerCase()}`;

/** Panel members of an appeal; never overwrites a recorded decision, so replays are safe. */
export async function projectAppealJurors(db: Db, input: { communityId: number; appealId: number; jurors: readonly string[] }) {
  for (const juror of input.jurors) {
    await db
      .insert(appealJurors)
      .values({
        id: buildAppealJurorId(input.communityId, input.appealId, juror),
        communityId: input.communityId,
        appealId: input.appealId,
        juror: juror.toLowerCase(),
        decision: null,
        decidedAt: null,
      })
      .onConflictDoNothing();
  }
}

export async function projectAppealPanelDrawn(
  db: Db,
  input: { communityId: number; appealId: number; jurors: readonly string[]; drawnAt: Date; txHash: string }
) {
  await projectAppealJurors(db, input);
  const id = buildAppealProjectionId(input.communityId, input.appealId);
  if (!(await findRow(db, engagementAppeals, id))) return;
  await db.update(engagementAppeals, { id }).set({ panelDrawnAt: input.drawnAt, panelTxHash: input.txHash });
}

/** `AppealVoted`: a juror votes once, so a recorded decision is never counted or changed again. */
export async function projectAppealVote(
  db: Db,
  input: { communityId: number; appealId: number; juror: string; approve: boolean; votedAt: Date; txHash: string }
) {
  const jurorId = buildAppealJurorId(input.communityId, input.appealId, input.juror);
  if ((await findRow(db, appealJurors, jurorId))?.decision) return;
  await projectAppealJurors(db, { ...input, jurors: [input.juror] });
  await db.update(appealJurors, { id: jurorId }).set({ decision: input.approve ? "APPROVE" : "REJECT", decidedAt: input.votedAt });

  const appealKey = buildAppealProjectionId(input.communityId, input.appealId);
  const appeal = await findRow(db, engagementAppeals, appealKey);
  if (!appeal) return;
  await db.update(engagementAppeals, { id: appealKey }).set({
    lastVoteTxHash: input.txHash,
    ...(input.approve ? { approvalsCount: appeal.approvalsCount + 1 } : { rejectionsCount: appeal.rejectionsCount + 1 }),
  });
}

type AppealRow = typeof engagementAppeals.$inferSelect;
type AppealJurorRow = typeof appealJurors.$inferSelect;

/** Body of `GET /communities/:communityId/appeals/:appealId`; the tally stays null until a panel exists. */
export function buildAppealResponse(appeal: AppealRow, jurors: AppealJurorRow[]) {
  const drawn = appeal.panelDrawnAt != null;
  return {
    communityId: appeal.communityId,
    appealId: appeal.appealId,
    engagementId: appeal.engagementId,
    appellant: appeal.appellant,
    reason: appeal.reason,
    status: appeal.status,
    submittedAt: appeal.submittedAt,
    resolvedAt: appeal.resolvedAt,
    txHash: appeal.txHash,
    panelDrawnAt: appeal.panelDrawnAt,
    panelTxHash: appeal.panelTxHash,
    approvalsCount: drawn ? appeal.approvalsCount : null,
    rejectionsCount: drawn ? appeal.rejectionsCount : null,
    jurors: [...jurors]
      .sort((a, b) => a.juror.localeCompare(b.juror))
      .map(({ juror, decision, decidedAt }) => ({ juror, decision, decidedAt })),
  };
}
