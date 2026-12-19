import { nextApplicationStatus } from "../lifecycle/applications";
import { positionApplications, positionTypes, positions } from "../../ponder.schema";

// `db` is Ponder's context.db; typed loosely like the other projection helpers in this indexer.
type Db = any;

export type PositionMeta = { txHash: string; blockNumber: bigint; occurredAt: Date };

export const buildPositionKey = (communityId: number, tokenId: bigint) => `${communityId}:${tokenId}`;
export const buildApplicationKey = (communityId: number, appId: bigint) => `${communityId}:${appId}`;
export const buildPositionTypeKey = (communityId: number, roleTypeId: string) => `${communityId}:${roleTypeId.toLowerCase()}`;

/** PositionManager.CloseOutcome enum order. */
const OUTCOMES = ["SUCCESS", "NEUTRAL", "NEGATIVE"] as const;

export async function projectPositionTypeDefined(
  db: Db,
  input: { communityId: number; roleTypeId: string; points: number; membershipGrant: bigint; active: boolean } & PositionMeta
) {
  const values = {
    points: input.points,
    membershipGrant: input.membershipGrant,
    active: input.active,
    updatedAtBlock: input.blockNumber,
    lastEventTxHash: input.txHash,
    updatedAt: input.occurredAt,
  };
  await db
    .insert(positionTypes)
    .values({ id: buildPositionTypeKey(input.communityId, input.roleTypeId), communityId: input.communityId, roleTypeId: input.roleTypeId.toLowerCase(), ...values })
    .onConflictDoUpdate(values);
}

export async function projectPositionApplied(
  db: Db,
  input: { communityId: number; appId: bigint; applicant: string; roleTypeId: string } & PositionMeta
) {
  await db
    .insert(positionApplications)
    .values({
      id: buildApplicationKey(input.communityId, input.appId),
      communityId: input.communityId,
      appId: input.appId,
      applicant: input.applicant.toLowerCase(),
      roleTypeId: input.roleTypeId.toLowerCase(),
      status: "pending",
      positionTokenId: null,
      appliedAt: input.occurredAt,
      updatedAtBlock: input.blockNumber,
      lastEventTxHash: input.txHash,
    })
    .onConflictDoNothing();
}

export async function projectPositionAssigned(
  db: Db,
  input: { communityId: number; appId: bigint; applicant: string; positionTokenId: bigint } & PositionMeta
) {
  const appKey = buildApplicationKey(input.communityId, input.appId);
  const application = await db.find(positionApplications, { id: appKey });
  if (application && application.status === "pending") {
    await db
      .update(positionApplications, { id: appKey })
      .set({ status: "approved", positionTokenId: input.positionTokenId, updatedAtBlock: input.blockNumber, lastEventTxHash: input.txHash });
  }
  // A replay never reopens a position that was already closed.
  await db
    .insert(positions)
    .values({
      id: buildPositionKey(input.communityId, input.positionTokenId),
      communityId: input.communityId,
      positionTokenId: input.positionTokenId,
      appId: input.appId,
      holder: input.applicant.toLowerCase(),
      roleTypeId: application?.roleTypeId ?? null,
      status: "assigned",
      outcome: null,
      roleTokenId: null,
      assignedAt: input.occurredAt,
      assignedTxHash: input.txHash,
      closedAt: null,
      closedTxHash: null,
      updatedAtBlock: input.blockNumber,
    })
    .onConflictDoNothing();
}

/** `appoint` assigns without an application: `appId` 0, which the contract never issues. */
export async function projectPositionAppointed(
  db: Db,
  input: { communityId: number; holder: string; roleTypeId: string; positionTokenId: bigint } & PositionMeta
) {
  await db
    .insert(positions)
    .values({
      id: buildPositionKey(input.communityId, input.positionTokenId),
      communityId: input.communityId,
      positionTokenId: input.positionTokenId,
      appId: 0n,
      holder: input.holder.toLowerCase(),
      roleTypeId: input.roleTypeId.toLowerCase(),
      status: "assigned",
      outcome: null,
      roleTokenId: null,
      assignedAt: input.occurredAt,
      assignedTxHash: input.txHash,
      closedAt: null,
      closedTxHash: null,
      updatedAtBlock: input.blockNumber,
    })
    .onConflictDoNothing();
}

export async function projectPositionClosed(
  db: Db,
  input: { communityId: number; positionTokenId: bigint; outcome: number; endedAt: bigint; roleTokenId: bigint } & PositionMeta
) {
  const id = buildPositionKey(input.communityId, input.positionTokenId);
  const existing = await db.find(positions, { id });
  if (!existing) return;
  await db.update(positions, { id }).set({
    status: "closed",
    outcome: OUTCOMES[input.outcome] ?? "NEUTRAL",
    roleTokenId: input.roleTokenId > 0n ? input.roleTokenId : null,
    closedAt: new Date(Number(input.endedAt) * 1000),
    closedTxHash: input.txHash,
    updatedAtBlock: input.blockNumber,
  });
}

/** `rejectApplication` / `withdrawApplication` (SHI-282): only a still-pending application can be closed. */
export async function projectPositionApplicationClosed(
  db: Db,
  input: { communityId: number; appId: bigint; outcome: "rejected" | "withdrawn" } & PositionMeta
) {
  const id = buildApplicationKey(input.communityId, input.appId);
  const existing = await db.find(positionApplications, { id });
  if (!existing) return;
  await db.update(positionApplications, { id }).set({
    status: nextApplicationStatus(existing.status, input.outcome),
    updatedAtBlock: input.blockNumber,
    lastEventTxHash: input.txHash,
  });
}
