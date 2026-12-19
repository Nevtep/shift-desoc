import { sbtAddOnFailures, sbtAddOns } from "../../ponder.schema";

// `db` is Ponder's context.db; typed loosely like the other projection helpers in this indexer.
type Db = any;

export type AddOnMeta = { txHash: string; blockNumber: bigint; occurredAt: Date };

export const buildAddOnKey = (communityId: number, addOn: string) => `${communityId}:${addOn.toLowerCase()}`;

export async function projectAddOnAdded(db: Db, input: { communityId: number; addOn: string } & AddOnMeta) {
  const fields = { active: true, removedAt: null, updatedAtBlock: input.blockNumber, lastEventTxHash: input.txHash };
  await db
    .insert(sbtAddOns)
    .values({
      id: buildAddOnKey(input.communityId, input.addOn),
      communityId: input.communityId,
      addOn: input.addOn.toLowerCase(),
      addedAt: input.occurredAt,
      ...fields,
    })
    .onConflictDoUpdate({ ...fields, addedAt: input.occurredAt });
}

export async function projectAddOnRemoved(db: Db, input: { communityId: number; addOn: string } & AddOnMeta) {
  const fields = { active: false, removedAt: input.occurredAt, updatedAtBlock: input.blockNumber, lastEventTxHash: input.txHash };
  await db
    .insert(sbtAddOns)
    .values({
      id: buildAddOnKey(input.communityId, input.addOn),
      communityId: input.communityId,
      addOn: input.addOn.toLowerCase(),
      addedAt: input.occurredAt,
      ...fields,
    })
    .onConflictDoUpdate(fields);
}

export async function projectAddOnFailed(
  db: Db,
  input: { communityId: number; addOn: string; tokenId: number; ended: boolean; logIndex: number } & AddOnMeta
) {
  const fields = {
    communityId: input.communityId,
    addOn: input.addOn.toLowerCase(),
    tokenId: input.tokenId,
    ended: input.ended,
    txHash: input.txHash,
    blockNumber: input.blockNumber,
    occurredAt: input.occurredAt,
  };
  await db.insert(sbtAddOnFailures).values({ id: `${input.txHash}:${input.logIndex}`, ...fields }).onConflictDoUpdate(fields);
}
