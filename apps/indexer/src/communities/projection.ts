import { communities } from "../../ponder.schema";

type CommunityRegisteredEvent = {
  args: {
    communityId: bigint;
    name: string;
    creator: string;
    parentCommunityId: bigint;
  };
  block: { timestamp: bigint };
};

type CommunityRegisteredContext = {
  db: any;
  network: { chainId: number };
};

export const projectCommunityRegistered = async (
  context: CommunityRegisteredContext,
  event: CommunityRegisteredEvent,
) => {
  const communityId = Number(event.args.communityId);
  const payload = {
    chainId: context.network.chainId,
    name: event.args.name,
    metadataUri: null,
    parentCommunityId: Number(event.args.parentCommunityId),
    creator: event.args.creator.toLowerCase(),
    createdAt: new Date(Number(event.block.timestamp) * 1000),
  };

  await context.db
    .insert(communities)
    .values({
      id: communityId,
      ...payload,
    })
    .onConflictDoNothing();

  await context.db
    .update(communities, { id: communityId })
    .set(payload);
};
