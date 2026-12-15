import { and, eq, sql } from "@ponder/core";
import { ponder } from "@/generated";

import {
  communities,
  credentials,
  engagements,
  engagementSbts,
  positions,
  positionTypes,
  verifierEvents,
  verifierReputation,
  verifiers,
} from "../../ponder.schema";
import { parseCommunityId, serialize } from "../economy/api-utils";
import { buildWalletReputationResponse } from "./reputation";
import { buildWalletProfileResponse, buildWalletSbtsResponse } from "./sbts";

// SHI-218: every SBT a wallet holds in a community, typed and with its current status.
ponder.get("/communities/:communityId/members/:address/sbts", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const address = c.req.param("address").toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(address)) return c.json({ error: "invalid address" }, 400);

  const [sbts, credentialRows, positionRows, typeRows] = await Promise.all([
    c.db
      .select()
      .from(engagementSbts)
      .where(and(eq(engagementSbts.communityId, communityId), sql`lower(${engagementSbts.subject}) = ${address}`)),
    c.db.select().from(credentials).where(and(eq(credentials.communityId, communityId), eq(credentials.holder, address))),
    c.db.select().from(positions).where(and(eq(positions.communityId, communityId), eq(positions.holder, address))),
    c.db.select().from(positionTypes).where(eq(positionTypes.communityId, communityId)),
  ]);
  return c.json(
    serialize(buildWalletSbtsResponse(communityId, address, { sbts, credentials: credentialRows, positions: positionRows, positionTypes: typeRows }))
  );
});

// SHI-223: the connected wallet's profile across every community.
ponder.get("/wallets/:address/sbts", async (c) => {
  const address = c.req.param("address").toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(address)) return c.json({ error: "invalid address" }, 400);
  const [sbts, credentialRows, positionRows, typeRows] = await Promise.all([
    c.db.select().from(engagementSbts).where(sql`lower(${engagementSbts.subject}) = ${address}`),
    c.db.select().from(credentials).where(eq(credentials.holder, address)),
    c.db.select().from(positions).where(eq(positions.holder, address)),
    c.db.select().from(positionTypes),
  ]);
  return c.json(serialize(buildWalletProfileResponse(address, { sbts, credentials: credentialRows, positions: positionRows, positionTypes: typeRows })));
});

// SHI-325: the public reputation profile of a wallet across every community.
ponder.get("/wallets/:address/reputation", async (c) => {
  const address = c.req.param("address").toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(address)) return c.json({ error: "invalid address" }, 400);
  const [sbts, credentialRows, positionRows, revoked, scored, roster, history] = await Promise.all([
    c.db.select().from(engagementSbts).where(sql`lower(${engagementSbts.subject}) = ${address}`),
    c.db.select().from(credentials).where(eq(credentials.holder, address)),
    c.db.select().from(positions).where(eq(positions.holder, address)),
    c.db.select().from(engagements).where(and(sql`lower(${engagements.participant}) = ${address}`, eq(engagements.status, "REVOKED"))),
    c.db.select().from(verifierReputation).where(eq(verifierReputation.verifier, address)),
    c.db.select().from(verifiers).where(eq(verifiers.verifier, address)),
    c.db.select().from(verifierEvents).where(eq(verifierEvents.verifier, address)),
  ]);
  const ids = [...new Set([...sbts, ...credentialRows, ...positionRows, ...scored, ...roster].map((r) => r.communityId))];
  const names = await Promise.all(ids.map((id) => c.db.select().from(communities).where(eq(communities.id, id)).limit(1)));
  return c.json(
    serialize(
      buildWalletReputationResponse(address, {
        sbts,
        credentials: credentialRows,
        positions: positionRows,
        revoked,
        verifierReputation: scored,
        roster,
        verifierEvents: history.map((e) => ({ communityId: e.communityId, occurredAt: e.occurredAt })),
        communities: names.flat(),
      })
    )
  );
});
