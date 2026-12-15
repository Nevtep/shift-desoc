import { appealJurors } from "../../ponder.schema";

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
