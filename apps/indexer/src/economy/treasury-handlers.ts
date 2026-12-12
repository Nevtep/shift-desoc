import { desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { treasuryPolicies, treasuryTxBuilds } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "./api-utils";
import { buildPolicyId, decodePolicyKind, groupPolicies, type PolicyRow } from "./treasury";

ponder.on("TreasuryAdapter:PolicyUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "TreasuryAdapter");
  if (!resolved) return;
  const kind = decodePolicyKind(String(event.args.kind));
  if (kind === "unknown") return;
  const target = String(event.args.target).toLowerCase();
  const at = toDate(BigInt(event.block.timestamp));
  const values = {
    value: BigInt(event.args.value),
    updatedAtBlock: BigInt(event.block.number),
    txHash: String(event.transaction.hash),
    updatedAt: at,
  };
  await context.db
    .insert(treasuryPolicies)
    .values({ id: buildPolicyId(resolved.communityId, kind, target), communityId: resolved.communityId, kind, target, ...values })
    .onConflictDoUpdate(values);
});

ponder.on("TreasuryAdapter:TxBuilt", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "TreasuryAdapter");
  if (!resolved) return;
  await context.db
    .insert(treasuryTxBuilds)
    .values({
      id: `${event.transaction.hash}:${event.log.logIndex}`,
      communityId: resolved.communityId,
      txKind: String(event.args.txKind),
      target: String(event.args.target).toLowerCase(),
      value: BigInt(event.args.value),
      dataHash: String(event.args.dataHash),
      txHash: String(event.transaction.hash),
      blockNumber: BigInt(event.block.number),
      at: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
});

ponder.get("/communities/:communityId/treasury", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const [policies, builds] = await Promise.all([
    c.db.select().from(treasuryPolicies).where(eq(treasuryPolicies.communityId, communityId)),
    c.db
      .select()
      .from(treasuryTxBuilds)
      .where(eq(treasuryTxBuilds.communityId, communityId))
      .orderBy(desc(treasuryTxBuilds.blockNumber))
      .limit(limit)
      .offset(offset),
  ]);
  return c.json(serialize({ communityId, policies: groupPolicies(policies as PolicyRow[]), builds }));
});
