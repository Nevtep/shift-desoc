import { and, desc, eq, max } from "@ponder/core";
import { ponder } from "@/generated";

import { communityMembers, credentialApplications, credentialCourses, credentials, membershipInvites } from "../../ponder.schema";
import {
  projectCourseActivation,
  projectCourseDefined,
  projectCourseVerifierUpdated,
  projectCredentialApplicationClosed,
  projectCredentialApplied,
  projectCredentialIssued,
  projectCredentialRevoked,
} from "../credentials/projection";
import { deriveEngagementReadiness, fetchChainHeadBlock, fetchIndexedBlock } from "../engagements/readiness";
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
import { findRow } from "../store/find-row";

const meta = (event: any) => ({
  blockNumber: BigInt(event.block.number),
  txHash: String(event.transaction.hash),
});

const credentialMeta = (event: any) => ({ ...meta(event), occurredAt: toDate(BigInt(event.block.timestamp)) });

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
  const row = await findRow(context.db, communityMembers, buildMemberId(communityId, account));
  const current: MemberState | null = row
    ? { communityId, account: row.account, status: row.status, appId: row.appId, tokenId: row.tokenId, updatedAtBlock: row.updatedAtBlock, lastEventTxHash: row.lastEventTxHash }
    : null;
  await saveMember(context, reduceMember(current, build()), event);
};

ponder.on("CredentialManager:CredentialApplied", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CredentialManager");
  if (!resolved) return;
  await projectCredentialApplied(context.db, {
    communityId: resolved.communityId,
    appId: BigInt(event.args.appId),
    applicant: String(event.args.applicant),
    courseId: String(event.args.courseId),
    ...credentialMeta(event),
  });
  if (!isMemberCourse(String(event.args.courseId))) return;
  const account = String(event.args.applicant);
  await applyMember(context, event, resolved.communityId, account, () => ({
    kind: "applied", communityId: resolved.communityId, account, appId: BigInt(event.args.appId), ...meta(event),
  }));
});

// Ponder allows one handler per event: the credential projection (every course) and the
// community-member projection (member course only) share these handlers.
ponder.on("CredentialManager:CredentialIssued", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CredentialManager");
  if (!resolved) return;
  await projectCredentialIssued(context.db, {
    communityId: resolved.communityId,
    tokenId: BigInt(event.args.tokenId),
    appId: BigInt(event.args.appId),
    holder: String(event.args.applicant),
    courseId: String(event.args.courseId),
    ...credentialMeta(event),
  });
  if (!isMemberCourse(String(event.args.courseId))) return;
  const account = String(event.args.applicant);
  await applyMember(context, event, resolved.communityId, account, () => ({
    kind: "issued", communityId: resolved.communityId, account, tokenId: BigInt(event.args.tokenId), ...meta(event),
  }));
});

ponder.on("CredentialManager:CredentialRevoked", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CredentialManager");
  if (!resolved) return;
  await projectCredentialRevoked(context.db, {
    communityId: resolved.communityId,
    tokenId: BigInt(event.args.tokenId),
    metadata: String(event.args.metadata),
    ...credentialMeta(event),
  });
  if (!isMemberCourse(String(event.args.courseId))) return;
  const account = String(event.args.applicant);
  await applyMember(context, event, resolved.communityId, account, () => ({
    kind: "revoked", communityId: resolved.communityId, account, tokenId: BigInt(event.args.tokenId), ...meta(event),
  }));
});

const closeCredentialApplication = async (event: any, context: any, outcome: "rejected" | "withdrawn") => {
  const resolved = await resolveOrAlert(context, event, "CredentialManager");
  if (!resolved) return;
  await projectCredentialApplicationClosed(context.db, { communityId: resolved.communityId, appId: BigInt(event.args.appId), outcome, ...credentialMeta(event) });
  if (!isMemberCourse(String(event.args.courseId))) return;
  const account = String(event.args.applicant);
  await applyMember(context, event, resolved.communityId, account, () => ({
    kind: "closed", outcome, communityId: resolved.communityId, account, appId: BigInt(event.args.appId), ...meta(event),
  }));
};

ponder.on("CredentialManager:CredentialRejected", ({ event, context }) => closeCredentialApplication(event, context, "rejected"));
ponder.on("CredentialManager:CredentialWithdrawn", ({ event, context }) => closeCredentialApplication(event, context, "withdrawn"));

ponder.on("CredentialManager:CourseVerifierUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CredentialManager");
  if (!resolved) return;
  await projectCourseVerifierUpdated(context.db, {
    communityId: resolved.communityId,
    courseId: String(event.args.courseId),
    newVerifier: String(event.args.newVerifier),
    ...credentialMeta(event),
  });
});

ponder.on("CredentialManager:CourseDefined", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CredentialManager");
  if (!resolved) return;
  await projectCourseDefined(context.db, {
    communityId: resolved.communityId,
    courseId: String(event.args.courseId),
    verifier: String(event.args.verifier),
    active: Boolean(event.args.active),
    ...credentialMeta(event),
  });
});

ponder.on("CredentialManager:CourseActivationUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "CredentialManager");
  if (!resolved) return;
  await projectCourseActivation(context.db, {
    communityId: resolved.communityId,
    courseId: String(event.args.courseId),
    active: Boolean(event.args.active),
    ...credentialMeta(event),
  });
});

// --- invitations ------------------------------------------------------------------

const applyInvite = async (context: any, event: any, communityId: number, invitee: string, build: () => InviteEvent) => {
  const id = buildInviteId(communityId, invitee);
  const row = await findRow(context.db, membershipInvites, id);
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
  if (!["member", "requested", "revoked", "rejected", "withdrawn"].includes(status)) return c.json({ error: "invalid status" }, 400);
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

const COURSE_ID_RE = /^0x[0-9a-fA-F]{64}$/;

ponder.get("/communities/:communityId/credentials", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const holder = c.req.query("holder")?.toLowerCase();
  const courseId = c.req.query("courseId")?.toLowerCase();
  const status = c.req.query("status");
  if (holder && !/^0x[0-9a-f]{40}$/.test(holder)) return c.json({ error: "invalid holder" }, 400);
  if (courseId && !COURSE_ID_RE.test(courseId)) return c.json({ error: "invalid courseId" }, 400);
  if (status && !["issued", "revoked"].includes(status)) return c.json({ error: "invalid status" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const conditions = [eq(credentials.communityId, communityId)];
  if (holder) conditions.push(eq(credentials.holder, holder));
  if (courseId) conditions.push(eq(credentials.courseId, courseId));
  if (status) conditions.push(eq(credentials.status, status));
  const rows = await c.db
    .select()
    .from(credentials)
    .where(and(...conditions))
    .orderBy(desc(credentials.updatedAtBlock))
    .limit(limit)
    .offset(offset);
  return c.json(serialize({ communityId, items: rows, nextOffset: offset + rows.length }));
});

ponder.get("/communities/:communityId/credential-applications", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const applicant = c.req.query("applicant")?.toLowerCase();
  const status = c.req.query("status");
  if (applicant && !/^0x[0-9a-f]{40}$/.test(applicant)) return c.json({ error: "invalid applicant" }, 400);
  if (status && !["pending", "approved", "rejected", "withdrawn"].includes(status)) return c.json({ error: "invalid status" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const conditions = [eq(credentialApplications.communityId, communityId)];
  if (applicant) conditions.push(eq(credentialApplications.applicant, applicant));
  if (status) conditions.push(eq(credentialApplications.status, status));
  const rows = await c.db
    .select()
    .from(credentialApplications)
    .where(and(...conditions))
    .orderBy(desc(credentialApplications.appId))
    .limit(limit)
    .offset(offset);
  return c.json(serialize({ communityId, items: rows, nextOffset: offset + rows.length }));
});

ponder.get("/communities/:communityId/credential-courses", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const rows = await c.db
    .select()
    .from(credentialCourses)
    .where(eq(credentialCourses.communityId, communityId))
    .orderBy(desc(credentialCourses.updatedAtBlock));
  return c.json(serialize({ communityId, items: rows }));
});

ponder.get("/communities/:communityId/credentials/readiness", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const network = process.env.PONDER_NETWORK === "base" ? "base" : "base_sepolia";
  const rpcUrl =
    network === "base"
      ? (process.env.RPC_BASE ?? "https://mainnet.base.org")
      : (process.env.RPC_BASE_SEPOLIA ?? "https://sepolia.base.org");
  const [activity, indexedBlock, chainHeadBlock] = await Promise.all([
    c.db.select({ at: max(credentials.issuedAt) }).from(credentials).where(eq(credentials.communityId, communityId)),
    fetchIndexedBlock(new URL("/status", c.req.url).toString(), network),
    fetchChainHeadBlock(rpcUrl),
  ]);
  const latestActivityAt = activity[0]?.at instanceof Date ? activity[0].at : null;
  return c.json(deriveEngagementReadiness({ indexedBlock, chainHeadBlock, latestActivityAt }));
});
