import { and, desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { communityMembers, membershipInvites } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";
import {
  buildInviteId,
  buildMemberId,
  isMemberCourse,
  reduceInvite,
  reduceMember,
  type InviteEvent,
  type InviteState,
  type MemberEvent,
  type MemberState,
} from "./members";

const meta = (event: any) => ({
  blockNumber: BigInt(event.block.number),
  txHash: String(event.transaction.hash),
});

const saveMember = async (context: any, state: MemberState, event: any) => {
  const values = {
    status: state.status,
    appId: state.appId,
    tokenId: state.tokenId,
    updatedAtBlock: state.updatedAtBlock,
    lastEventTxHash: state.lastEventTxHash,
    updatedAt: toDate(BigInt(event.block.timestamp)),
  };
  await context.db
    .insert(communityMembers)
    .values({ id: buildMemberId(state.communityId, state.account), communityId: state.communityId, account: state.account, ...values })
    .onConflictDoUpdate(values);
};

const applyMember = async (context: any, event: any, communityId: number, account: string, build: () => MemberEvent) => {
  const rows = await context.db.select().from(communityMembers).where(eq(communityMembers.id, buildMemberId(communityId, account))).limit(1);
  const row = rows[0];
  const current: MemberState | null = row
    ? { communityId, account: row.account, status: row.status, appId: row.appId, tokenId: row.tokenId, updatedAtBlock: row.updatedAtBlock, lastEventTxHash: row.lastEventTxHash }
    : null;
  await saveMember(context, reduceMember(current, build()), event);
};

ponder.on("CredentialManager:CredentialApplied", async ({ event, context }) => {
  if (!isMemberCourse(String(event.args.courseId))) return;
  const resolved = await resolveOrAlert(context, event, "CredentialManager");
  if (!resolved) return;
  const account = String(event.args.applicant);
  await applyMember(context, event, resolved.communityId, account, () => ({
    kind: "applied", communityId: resolved.communityId, account, appId: BigInt(event.args.appId), ...meta(event),
  }));
});

ponder.on("CredentialManager:CredentialIssued", async ({ event, context }) => {
  if (!isMemberCourse(String(event.args.courseId))) return;
  const resolved = await resolveOrAlert(context, event, "CredentialManager");
  if (!resolved) return;
  const account = String(event.args.applicant);
  await applyMember(context, event, resolved.communityId, account, () => ({
    kind: "issued", communityId: resolved.communityId, account, tokenId: BigInt(event.args.tokenId), ...meta(event),
  }));
});

ponder.on("CredentialManager:CredentialRevoked", async ({ event, context }) => {
  if (!isMemberCourse(String(event.args.courseId))) return;
  const resolved = await resolveOrAlert(context, event, "CredentialManager");
  if (!resolved) return;
  const account = String(event.args.applicant);
  await applyMember(context, event, resolved.communityId, account, () => ({
    kind: "revoked", communityId: resolved.communityId, account, tokenId: BigInt(event.args.tokenId), ...meta(event),
  }));
});

// --- invitations ------------------------------------------------------------------

const applyInvite = async (context: any, event: any, communityId: number, invitee: string, build: () => InviteEvent) => {
  const id = buildInviteId(communityId, invitee);
  const rows = await context.db.select().from(membershipInvites).where(eq(membershipInvites.id, id)).limit(1);
  const row = rows[0];
  const current: InviteState | null = row
    ? { communityId, invitee: row.invitee, inviter: row.inviter, status: row.status, expiresAt: row.expiresAt, tokenId: row.tokenId, updatedAtBlock: row.updatedAtBlock, lastEventTxHash: row.lastEventTxHash }
    : null;
  const state = reduceInvite(current, build());
  const values = {
    inviter: state.inviter,
    status: state.status,
    expiresAt: state.expiresAt,
    tokenId: state.tokenId,
    updatedAtBlock: state.updatedAtBlock,
    lastEventTxHash: state.lastEventTxHash,
    updatedAt: toDate(BigInt(event.block.timestamp)),
  };
  await context.db
    .insert(membershipInvites)
    .values({ id, communityId, invitee: state.invitee, ...values })
    .onConflictDoUpdate(values);
};

ponder.on("MembershipInvites:InviteSent", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "MembershipInvites");
  if (!resolved) return;
  await applyInvite(context, event, resolved.communityId, String(event.args.invitee), () => ({
    kind: "sent", communityId: resolved.communityId, invitee: String(event.args.invitee), inviter: String(event.args.inviter),
    expiresAt: BigInt(event.args.expiresAt), ...meta(event),
  }));
});

ponder.on("MembershipInvites:InviteCancelled", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "MembershipInvites");
  if (!resolved) return;
  await applyInvite(context, event, resolved.communityId, String(event.args.invitee), () => ({
    kind: "cancelled", communityId: resolved.communityId, invitee: String(event.args.invitee), inviter: String(event.args.inviter), ...meta(event),
  }));
});

ponder.on("MembershipInvites:InviteAccepted", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "MembershipInvites");
  if (!resolved) return;
  await applyInvite(context, event, resolved.communityId, String(event.args.invitee), () => ({
    kind: "accepted", communityId: resolved.communityId, invitee: String(event.args.invitee), inviter: String(event.args.inviter),
    tokenId: BigInt(event.args.tokenId), ...meta(event),
  }));
});

// --- API --------------------------------------------------------------------------

ponder.get("/communities/:communityId/members", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const status = c.req.query("status") ?? "member";
  if (!["member", "requested", "revoked"].includes(status)) return c.json({ error: "invalid status" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const rows = await c.db
    .select()
    .from(communityMembers)
    .where(and(eq(communityMembers.communityId, communityId), eq(communityMembers.status, status)))
    .orderBy(desc(communityMembers.updatedAtBlock))
    .limit(limit)
    .offset(offset);
  return c.json(serialize({ communityId, status, items: rows, nextOffset: offset + rows.length }));
});

ponder.get("/communities/:communityId/members/:account", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  const account = c.req.param("account").toLowerCase();
  if (!communityId || !/^0x[0-9a-f]{40}$/.test(account)) return c.json({ error: "invalid identifiers" }, 400);
  const rows = await c.db.select().from(communityMembers).where(eq(communityMembers.id, buildMemberId(communityId, account))).limit(1);
  return c.json(serialize({ communityId, account, member: rows[0] ?? null }));
});

ponder.get("/communities/:communityId/invites", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const invitee = c.req.query("invitee")?.toLowerCase();
  const status = c.req.query("status");
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const conditions = [eq(membershipInvites.communityId, communityId)];
  if (invitee) conditions.push(eq(membershipInvites.invitee, invitee));
  if (status) conditions.push(eq(membershipInvites.status, status));
  const rows = await c.db
    .select()
    .from(membershipInvites)
    .where(and(...conditions))
    .orderBy(desc(membershipInvites.updatedAtBlock))
    .limit(limit)
    .offset(offset);
  return c.json(serialize({ communityId, items: rows, nextOffset: offset + rows.length }));
});
