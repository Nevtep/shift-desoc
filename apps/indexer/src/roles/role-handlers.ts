import { and, desc, eq } from "@ponder/core";
import { readDb } from "../db/read";
import { ponder } from "@/generated";

import { communityRoles } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";
import { buildRoleId, reduceRole, type RoleEvent, type RoleState } from "./roles";

const meta = (event: any) => ({
  blockNumber: BigInt(event.block.number),
  txHash: String(event.transaction.hash),
});

const applyRole = async (context: any, event: any, build: RoleEvent) => {
  const id = buildRoleId(build.communityId, build.source, build.roleKey, build.account);
  const rows = await readDb(context.db).select().from(communityRoles).where(eq(communityRoles.id, id)).limit(1);
  const row = rows[0];
  const current: RoleState | null = row
    ? {
        communityId: row.communityId,
        source: row.source,
        roleKey: row.roleKey,
        account: row.account,
        active: row.active,
        delay: row.delay,
        updatedAtBlock: row.updatedAtBlock,
        lastEventTxHash: row.lastEventTxHash,
      }
    : null;
  const state = reduceRole(current, build);
  const values = {
    active: state.active,
    delay: state.delay,
    updatedAtBlock: state.updatedAtBlock,
    lastEventTxHash: state.lastEventTxHash,
    updatedAt: toDate(BigInt(event.block.timestamp)),
  };
  await context.db
    .insert(communityRoles)
    .values({ id, communityId: state.communityId, source: state.source, roleKey: state.roleKey, account: state.account, ...values })
    .onConflictDoUpdate(values);
};

ponder.on("ShiftAccessManager:RoleGranted", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ShiftAccessManager");
  if (!resolved) return;
  await applyRole(context, event, {
    kind: "granted",
    communityId: resolved.communityId,
    source: "access",
    roleKey: String(event.args.roleId),
    account: String(event.args.account),
    delay: Number(event.args.delay),
    ...meta(event),
  });
});

ponder.on("ShiftAccessManager:RoleRevoked", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ShiftAccessManager");
  if (!resolved) return;
  await applyRole(context, event, {
    kind: "revoked",
    communityId: resolved.communityId,
    source: "access",
    roleKey: String(event.args.roleId),
    account: String(event.args.account),
    ...meta(event),
  });
});

ponder.on("CommunityRegistry:CommunityRoleGranted", async ({ event, context }) => {
  await applyRole(context, event, {
    kind: "granted",
    communityId: Number(event.args.communityId),
    source: "community",
    roleKey: String(event.args.role).toLowerCase(),
    account: String(event.args.user),
    delay: 0,
    ...meta(event),
  });
});

ponder.on("CommunityRegistry:CommunityRoleRevoked", async ({ event, context }) => {
  await applyRole(context, event, {
    kind: "revoked",
    communityId: Number(event.args.communityId),
    source: "community",
    roleKey: String(event.args.role).toLowerCase(),
    account: String(event.args.user),
    ...meta(event),
  });
});

ponder.get("/communities/:communityId/roles", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const account = c.req.query("account")?.toLowerCase();
  const includeRevoked = c.req.query("includeRevoked") === "true";
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const conditions = [eq(communityRoles.communityId, communityId)];
  if (!includeRevoked) conditions.push(eq(communityRoles.active, true));
  if (account) conditions.push(eq(communityRoles.account, account));
  const rows = await c.db
    .select()
    .from(communityRoles)
    .where(and(...conditions))
    .orderBy(desc(communityRoles.updatedAtBlock))
    .limit(limit)
    .offset(offset);
  return c.json(serialize({ communityId, items: rows, nextOffset: offset + rows.length }));
});
