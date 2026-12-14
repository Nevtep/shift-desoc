import { desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { communityTokenEvents } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "./api-utils";
import { summarizeToken, type TokenEventKind, type TokenEventRow } from "./community-token";

const big = (v: unknown) => (v === undefined || v === null ? 0n : BigInt(v as bigint));

const record = async (
  context: any,
  event: any,
  kind: TokenEventKind,
  parts: { account?: unknown; a?: unknown; b?: unknown; c?: unknown; note?: string }
) => {
  const resolved = await resolveOrAlert(context, event, "CommunityToken");
  if (!resolved) return;
  await context.db
    .insert(communityTokenEvents)
    .values({
      id: `${event.transaction.hash}:${event.log.logIndex}`,
      communityId: resolved.communityId,
      kind,
      account: parts.account ? String(parts.account).toLowerCase() : null,
      a: big(parts.a),
      b: big(parts.b),
      c: big(parts.c),
      note: parts.note ?? null,
      txHash: String(event.transaction.hash),
      blockNumber: BigInt(event.block.number),
      at: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
};

ponder.on("CommunityToken:TokensMinted", ({ event, context }) =>
  record(context, event, "minted", { account: event.args.to, a: event.args.usdcAmount, b: event.args.tokensAmount })
);
ponder.on("CommunityToken:TokensRedeemed", ({ event, context }) =>
  record(context, event, "redeemed", { account: event.args.from, a: event.args.tokensAmount, b: event.args.usdcAmount, c: event.args.fee })
);
ponder.on("CommunityToken:RedemptionFeeUpdated", ({ event, context }) =>
  record(context, event, "redemptionFeeUpdated", { a: event.args.oldFee, b: event.args.newFee })
);
ponder.on("CommunityToken:TreasuryUpdated", ({ event, context }) =>
  record(context, event, "treasuryUpdated", { account: event.args.newTreasury })
);
ponder.on("CommunityToken:MaxSupplyUpdated", ({ event, context }) =>
  record(context, event, "maxSupplyUpdated", { a: event.args.oldMax, b: event.args.newMax })
);

ponder.get("/communities/:communityId/token", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const rows = await c.db
    .select()
    .from(communityTokenEvents)
    .where(eq(communityTokenEvents.communityId, communityId))
    .orderBy(desc(communityTokenEvents.blockNumber));
  const summary = summarizeToken(rows as unknown as TokenEventRow[]);
  return c.json(serialize({ communityId, summary, events: rows.slice(offset, offset + limit) }));
});
