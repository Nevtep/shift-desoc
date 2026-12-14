import { desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { communities, communityAdmins, communityAlliances } from "../../ponder.schema";
import { parseCommunityId, serialize, toDate } from "../economy/api-utils";
import { findRow } from "../store/find-row";
import { buildAdminId, reduceAdmin, summarizeAdmins, type AdminEvent, type AdminState } from "./admins";

// CommunityRegistry events carry the communityId themselves, so no emitter mapping is needed.
const applyAdmin = async (event: any, context: any, kind: AdminEvent["kind"], by: string) => {
  const communityId = Number(event.args.communityId);
  const account = String(event.args.account).toLowerCase();
  const id = buildAdminId(communityId, account);
  const row = await findRow(context.db, communityAdmins, id);
  const current: AdminState | null = row
    ? { communityId, account, active: row.active, grantedBy: row.grantedBy, revokedBy: row.revokedBy, updatedAtBlock: row.updatedAtBlock }
    : null;
  const next = reduceAdmin(current, { kind, communityId, account, by, blockNumber: BigInt(event.block.number) });
  const values = {
    active: next.active,
    grantedBy: next.grantedBy,
    revokedBy: next.revokedBy,
    updatedAtBlock: next.updatedAtBlock,
    updatedAt: toDate(BigInt(event.block.timestamp)),
  };
  await context.db.insert(communityAdmins).values({ id, communityId, account, ...values }).onConflictDoUpdate(values);
};

ponder.on("CommunityRegistry:CommunityAdminGranted", ({ event, context }) => applyAdmin(event, context, "granted", String(event.args.grantedBy)));
ponder.on("CommunityRegistry:CommunityAdminRevoked", ({ event, context }) => applyAdmin(event, context, "revoked", String(event.args.revokedBy)));

ponder.on("CommunityRegistry:CommunityStatusChanged", async ({ event, context }) => {
  const row = await findRow(context.db, communities, Number(event.args.communityId) as unknown as string);
  if (!row) return;
  await context.db.update(communities, { id: Number(event.args.communityId) }).set({ active: Boolean(event.args.active) });
});

ponder.on("CommunityRegistry:CommunityAllianceFormed", async ({ event, context }) => {
  const a = Number(event.args.communityId1);
  const b = Number(event.args.communityId2);
  const [low, high] = a < b ? [a, b] : [b, a];
  await context.db
    .insert(communityAlliances)
    .values({ id: `${low}:${high}`, communityId1: low, communityId2: high, formedAt: toDate(BigInt(event.block.timestamp)) })
    .onConflictDoNothing();
});

ponder.get("/communities/:communityId/admins", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const rows = await c.db.select().from(communityAdmins).where(eq(communityAdmins.communityId, communityId)).orderBy(desc(communityAdmins.updatedAtBlock));
  return c.json(serialize({ communityId, summary: summarizeAdmins(rows), items: rows }));
});
