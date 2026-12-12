import { and, eq, sql } from "@ponder/core";
import { ponder } from "@/generated";

import { credentials, engagementSbts, positions } from "../../ponder.schema";
import { parseCommunityId, serialize } from "../economy/api-utils";
import { buildWalletSbtsResponse } from "./sbts";

// SHI-218: every SBT a wallet holds in a community, typed and with its current status.
ponder.get("/communities/:communityId/members/:address/sbts", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const address = c.req.param("address").toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(address)) return c.json({ error: "invalid address" }, 400);

  const [sbts, credentialRows, positionRows] = await Promise.all([
    c.db
      .select()
      .from(engagementSbts)
      .where(and(eq(engagementSbts.communityId, communityId), sql`lower(${engagementSbts.subject}) = ${address}`)),
    c.db.select().from(credentials).where(and(eq(credentials.communityId, communityId), eq(credentials.holder, address))),
    c.db.select().from(positions).where(and(eq(positions.communityId, communityId), eq(positions.holder, address))),
  ]);
  return c.json(serialize(buildWalletSbtsResponse(communityId, address, { sbts, credentials: credentialRows, positions: positionRows })));
});
