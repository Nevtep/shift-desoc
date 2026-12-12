import { and, desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { paramChanges } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";
import { buildParamChangeId, formatParamValue, type ParamKind } from "./params";

// ParamController is shared policy infrastructure: every row is scoped by the communityId the event carries.
const record = async (context: any, event: any, kind: ParamKind, value: bigint | boolean | readonly string[]) => {
  const row = {
    id: buildParamChangeId(String(event.transaction.hash), Number(event.log.logIndex)),
    communityId: Number(event.args.communityId),
    paramKey: String(event.args.key).toLowerCase(),
    kind,
    value: formatParamValue(kind, value),
    blockNumber: BigInt(event.block.number),
    txHash: String(event.transaction.hash),
    timestamp: toDate(BigInt(event.block.timestamp)),
  };
  await context.db.insert(paramChanges).values(row).onConflictDoNothing();
};

ponder.on("ParamController:UintParamSet", async ({ event, context }) => {
  if (!(await resolveOrAlert(context, event, "ParamController"))) return;
  await record(context, event, "uint", event.args.value as bigint);
});

ponder.on("ParamController:BoolParamSet", async ({ event, context }) => {
  if (!(await resolveOrAlert(context, event, "ParamController"))) return;
  await record(context, event, "bool", Boolean(event.args.value));
});

ponder.on("ParamController:AddressArrayParamSet", async ({ event, context }) => {
  if (!(await resolveOrAlert(context, event, "ParamController"))) return;
  await record(context, event, "addressArray", (event.args.value as readonly string[]).map(String));
});

ponder.get("/communities/:communityId/params/history", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const key = c.req.query("key")?.toLowerCase();
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const conditions = [eq(paramChanges.communityId, communityId)];
  if (key) conditions.push(eq(paramChanges.paramKey, key));
  const rows = await c.db
    .select()
    .from(paramChanges)
    .where(and(...conditions))
    .orderBy(desc(paramChanges.blockNumber))
    .limit(limit)
    .offset(offset);
  return c.json(serialize({ communityId, items: rows, nextOffset: offset + rows.length }));
});
