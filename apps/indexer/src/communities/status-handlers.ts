import { ponder } from "../ponder";

import { communities } from "../../ponder.schema";
import { findRow } from "../store/find-row";

ponder.on("CommunityRegistry:CommunityStatusChanged", async ({ event, context }) => {
  const row = await findRow(context.db, communities, Number(event.args.communityId) as unknown as string);
  if (!row) return;
  await context.db.update(communities, { id: Number(event.args.communityId) }).set({ active: Boolean(event.args.active) });
});
