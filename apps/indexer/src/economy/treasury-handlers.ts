import { eq } from "@ponder/core";
import { ponder } from "@/generated";

import { treasuryPolicies } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, serialize, toDate } from "./api-utils";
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

ponder.get("/communities/:communityId/treasury", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const policies = await c.db.select().from(treasuryPolicies).where(eq(treasuryPolicies.communityId, communityId));
  // `builds` is kept as an empty list for response-shape compatibility: the adapter event it mirrored was never emitted (SHI-294).
  return c.json(serialize({ communityId, policies: groupPolicies(policies as PolicyRow[]), builds: [] }));
});
