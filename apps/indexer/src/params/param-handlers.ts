import { and, desc, eq } from "@ponder/core";
import { parseAbi } from "viem";
import { ponder } from "../ponder";

import { paramChanges } from "../../ponder.schema";
import { getEventMeta } from "../discovery/resolve-or-alert";
import { writeUnmappedEmitterTelemetry } from "../discovery/unmapped-emitter-telemetry";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";
import { buildParamChangeId, formatParamValue, type ParamKind } from "./params";

const registryAbi = parseAbi(["function paramController() view returns (address)"]);

/**
 * One ParamController serves every community, and its events say which one. Any contract can send the same events, so
 * only the one fixed in the registry counts.
 */
const isParamController = async (context: any, event: any) => {
  const address = context.contracts.CommunityRegistry.address;
  const real = await context.client.readContract({ abi: registryAbi, address, functionName: "paramController", cache: "immutable" });
  const { eventName, ...meta } = getEventMeta(event);
  if (String(real).toLowerCase() === meta.emitterAddress) return true;
  await writeUnmappedEmitterTelemetry({ db: context.db, chainId: context.network.chainId, moduleKeyHint: "PARAM_CONTROLLER", eventName, ...meta });
  return false;
};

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
  if (!(await isParamController(context, event))) return;
  await record(context, event, "uint", event.args.value as bigint);
});

ponder.on("ParamController:BoolParamSet", async ({ event, context }) => {
  if (!(await isParamController(context, event))) return;
  await record(context, event, "bool", Boolean(event.args.value));
});

ponder.on("ParamController:AddressArrayParamSet", async ({ event, context }) => {
  if (!(await isParamController(context, event))) return;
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
