import { eq } from "@ponder/core";
import { ponder } from "@/generated";

import { treasuryPolicies, treasuryPolicyEvents } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, serialize, toDate } from "./api-utils";
import { buildPolicyId, decodeCallValue, decodePolicyKind, groupPolicies, type PolicyRow } from "./treasury";
import { buildTreasuryView } from "./safe-treasury-handlers";

ponder.on("TreasuryAdapter:PolicyUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "TreasuryAdapter");
  if (!resolved) return;
  const kind = decodePolicyKind(String(event.args.kind));
  const target = String(event.args.target).toLowerCase();
  const at = toDate(BigInt(event.block.timestamp));
  // Append-only history of every adapter policy change (SHI-247 S3), including kinds the current-state table skips.
  await context.db
    .insert(treasuryPolicyEvents)
    .values({
      id: `${event.transaction.hash}:${event.log.logIndex}`,
      communityId: resolved.communityId,
      source: "adapter",
      kind,
      target,
      value: String(event.args.value),
      txHash: String(event.transaction.hash),
      blockNumber: BigInt(event.block.number),
      logIndex: Number(event.log.logIndex),
      at,
    })
    .onConflictDoNothing();
  if (kind === "unknown") return;
  // setCallAllowed packs (selector << 1) | allowed: one row per (target, selector).
  const selector = kind === "call" ? decodeCallValue(BigInt(event.args.value)).selector : undefined;
  const values = {
    value: BigInt(event.args.value),
    updatedAtBlock: BigInt(event.block.number),
    txHash: String(event.transaction.hash),
    updatedAt: at,
  };
  await context.db
    .insert(treasuryPolicies)
    .values({ id: buildPolicyId(resolved.communityId, kind, target, selector), communityId: resolved.communityId, kind, target, ...values })
    .onConflictDoUpdate(values);
});

ponder.get("/communities/:communityId/treasury", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const policies = await c.db.select().from(treasuryPolicies).where(eq(treasuryPolicies.communityId, communityId));
  const view = await buildTreasuryView(c.db, communityId);
  // `builds` is kept as an empty list for response-shape compatibility: the adapter event it mirrored was never emitted (SHI-294).
  return c.json(serialize({ communityId, policies: groupPolicies(policies as PolicyRow[]), builds: [], ...view }));
});
