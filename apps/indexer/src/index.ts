import { and, count, desc, eq, graphql, max, or, sql } from "@ponder/core";
import {
  engagements,
  engagementAppeals,
  appealJurors,
  verifierReputation,
  engagementSbts,
  valuableActions,
  verifiers,
  verifierEvents,
  comments,
  communities,
  draftReviews,
  draftVersions,
  drafts,
  emitterMappingActive,
  emitterMappingWindows,
  jurorAssignments,
  verifierElections,
  electionCandidates,
  electionVotes,
  jurorSelections,
  fraudReports,
  proposalVotes,
  proposals,
  requests,
  unmappedEmitterAlerts,
} from "../ponder.schema";

import { indexerNetwork } from "./discovery/indexer-network.js";
import { projectCommunityRegistered } from "./communities/projection";
import { projectTokenIssued } from "./engagements/sbt-projection";
import { parsePersonFilters } from "./engagements/person-filter";
import { correlateEngagementSbts } from "./engagements/sbt-correlation";
import { projectJuryAssigned, projectJurySubjectResolved, readJuryRequests, type JuryKind } from "./engagements/jury-requests";
import {
  buildAppealResponse,
  projectAppealJurors,
  projectAppealPanelDrawn,
  projectAppealVote,
} from "./engagements/appeal-panel";
import {
  buildAppealProjectionId,
  projectAppealResolved,
  projectAppealSubmitted,
  projectEngagementResolved,
  projectEngagementSubmitted,
} from "./engagements/projection";
import {
  deriveEngagementReadiness,
  fetchChainHeadBlock,
  fetchIndexedBlock,
} from "./engagements/readiness";
import { buildSetUpdatesResponse } from "./verifiers/elections";
import {
  buildElectionsResponse,
  projectCandidateApplied,
  projectElectionCreated,
  projectElectionFinalized,
  projectElectionVoteCast,
} from "./verifiers/election-lifecycle";
import { serialize } from "./economy/api-utils";
import { buildFraudReportsResponse, projectFraudReport, projectJurorSelection } from "./verifiers/fraud";
import {
  projectVerifierGranted,
  projectVerifierPowerAdjusted,
  projectVerifierRevoked,
  projectVerifierSetUpdated,
  projectVerifierUnbanned,
  projectVerifiersBanned,
} from "./verifiers/projection";
import { buildRosterResponse } from "./verifiers/roster";
import { decodeSelectionId } from "./verifiers/selection-id";
import {
  buildReputationId,
  projectVerifierPanel,
  recordAppealNoVotes,
  scorePanel,
  toReputation,
} from "./verifiers/reputation";
import { decodeAbiParameters, keccak256, parseAbiParameters, type Address, type Hex } from "viem";
import { ponder } from "./ponder";
import { contractModuleKeyAllowlists } from "./discovery/module-key-allowlists";
import { applyModuleAddressUpdate } from "./discovery/mapping-windows";
import { normalizeModuleKey } from "./discovery/module-keys";
import { resolveCommunityFromEmitter } from "./discovery/resolve-community-from-emitter";
import { getEventMeta, resolveOrAlert } from "./discovery/resolve-or-alert";
import {
  deriveLegacyStatus,
  reduceValuableActionLifecycle,
  toValuableActionProjectionId,
  type ValuableActionProjectionState,
} from "./valuable-actions/projection";
import { findRow } from "./store/find-row";
import { projectTreasurySafeRegistered } from "./economy/safe-treasury-handlers";

// --- API ROUTES (Hono via Ponder) -------------------------------------------------

// Expose GraphQL endpoint for the web app and tooling.
ponder.use("/graphql", graphql());

ponder.get("/api/health", (c) => c.json({ ok: true }));

ponder.get("/api/discovery/health", async (c) => {
  const [activeCountRow] = await c.db.select({ count: count() }).from(emitterMappingActive);
  const [unmappedCountRow] = await c.db.select({ count: count() }).from(unmappedEmitterAlerts);

  return c.json({
    activeEmitterMappings: Number(activeCountRow?.count ?? 0),
    unmappedEmitterAlerts: Number(unmappedCountRow?.count ?? 0),
  });
});

ponder.get("/communities", async (c) => {
  const { limit, offset } = parsePagination(c.req.query("limit"), c.req.query("offset"));

  const rows = await c.db
    .select()
    .from(communities)
    .orderBy(desc(communities.createdAt))
    .limit(limit)
    .offset(offset);

  return c.json({ items: rows, nextOffset: offset + rows.length });
});

// Single community (SHI-206): the Manager reads `creator` here instead of scanning CommunityRegistered logs.
ponder.get("/communities/:communityId", async (c) => {
  const id = Number(c.req.param("communityId"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "invalid community id" }, 400);
  const rows = await c.db.select().from(communities).where(eq(communities.id, id)).limit(1);
  const row = rows[0];
  if (!row) return c.json({ community: null }, 404);
  return c.json({ community: row });
});

ponder.get("/requests", async (c) => {
  const { limit, offset } = parsePagination(c.req.query("limit"), c.req.query("offset"));
  const communityId = toNumberOrNull(c.req.query("communityId"));

  const rows = await c.db
    .select()
    .from(requests)
    .where(combineAnd([communityId ? eq(requests.communityId, communityId) : undefined]))
    .orderBy(desc(requests.createdAt))
    .limit(limit)
    .offset(offset);

  return c.json({ items: rows, nextOffset: offset + rows.length });
});

ponder.get("/requests/:id", async (c) => {
  const requestKey = c.req.param("id");
  if (!requestKey || !requestKey.includes(":")) return c.json({ error: "invalid request id" }, 400);

  const request = await c.db.select().from(requests).where(eq(requests.id, requestKey)).limit(1);
  if (request.length === 0) return c.json({ error: "not found" }, 404);

  const requestRow = request[0]!;

  const commentsForRequest = await c.db
    .select()
    .from(comments)
    .where(
      and(
        eq(comments.communityId, requestRow.communityId),
        eq(comments.requestId, requestRow.requestId)
      )
    )
    .orderBy(desc(comments.createdAt));

  const draftsForRequest = await c.db
    .select()
    .from(drafts)
    .where(
      and(
        eq(drafts.communityId, requestRow.communityId),
        eq(drafts.requestId, requestRow.requestId)
      )
    )
    .orderBy(desc(drafts.updatedAt));

  return c.json({ request: { ...request[0], comments: commentsForRequest, drafts: draftsForRequest } });
});

ponder.get("/drafts", async (c) => {
  const { limit, offset } = parsePagination(c.req.query("limit"), c.req.query("offset"));
  const communityId = toNumberOrNull(c.req.query("communityId"));
  const requestId = toNumberOrNull(c.req.query("requestId"));

  const rows = await c.db
    .select()
    .from(drafts)
    .where(
      combineAnd([
        communityId ? eq(drafts.communityId, communityId) : undefined,
        requestId ? eq(drafts.requestId, requestId) : undefined,
      ])
    )
    .orderBy(desc(drafts.updatedAt))
    .limit(limit)
    .offset(offset);

  return c.json({ items: rows, nextOffset: offset + rows.length });
});

ponder.get("/drafts/:id", async (c) => {
  const draftKey = c.req.param("id");
  if (!draftKey || !draftKey.includes(":")) return c.json({ error: "invalid draft id" }, 400);

  const draft = await c.db.select().from(drafts).where(eq(drafts.id, draftKey)).limit(1);
  if (draft.length === 0) return c.json({ error: "not found" }, 404);

  const draftRow = draft[0]!;

  const versions = await c.db
    .select()
    .from(draftVersions)
    .where(and(eq(draftVersions.communityId, draftRow.communityId), eq(draftVersions.draftId, draftRow.draftId)))
    .orderBy(desc(draftVersions.versionNumber));

  const reviews = await c.db
    .select()
    .from(draftReviews)
    .where(and(eq(draftReviews.communityId, draftRow.communityId), eq(draftReviews.draftId, draftRow.draftId)))
    .orderBy(desc(draftReviews.createdAt));

  return c.json({ draft: draft[0], versions, reviews });
});

ponder.get("/proposals", async (c) => {
  const { limit, offset } = parsePagination(c.req.query("limit"), c.req.query("offset"));
  const communityId = toNumberOrNull(c.req.query("communityId"));

  const rows = await c.db
    .select()
    .from(proposals)
    .where(combineAnd([communityId ? eq(proposals.communityId, communityId) : undefined]))
    .orderBy(desc(proposals.createdAt))
    .limit(limit)
    .offset(offset);

  return c.json({ items: rows, nextOffset: offset + rows.length });
});

ponder.get("/proposals/:id", async (c) => {
  const proposalKey = c.req.param("id");
  const proposal = await c.db.select().from(proposals).where(eq(proposals.id, proposalKey)).limit(1);
  if (proposal.length === 0) return c.json({ error: "not found" }, 404);

  const proposalRow = proposal[0]!;

  const votes = await c.db
    .select()
    .from(proposalVotes)
    .where(
      and(
        eq(proposalVotes.communityId, proposalRow.communityId),
        eq(proposalVotes.proposalId, proposalRow.proposalId)
      )
    )
    .orderBy(desc(proposalVotes.castAt));

  return c.json(serialize({ proposal: proposal[0], votes }));
});

ponder.get("/engagements", async (c) => {
  const { limit, offset } = parsePagination(c.req.query("limit"), c.req.query("offset"));
  const communityId = toNumberOrNull(c.req.query("communityId"));

  // Additive person filters (SHI-192): participant, juror (+ pendingReview), status. Without them the response is unchanged.
  const person = parsePersonFilters({
    participant: c.req.query("participant"),
    juror: c.req.query("juror"),
    pendingReview: c.req.query("pendingReview"),
    status: c.req.query("status"),
  });
  if (!person.ok) return c.json({ error: person.error }, 400);

  let assigned: Array<{ communityId: number; engagementId: number }> | undefined;
  if (person.juror) {
    const assignments = await c.db
      .select()
      .from(jurorAssignments)
      .where(
        combineAnd([
          sql`lower(${jurorAssignments.juror}) = ${person.juror}`,
          communityId ? eq(jurorAssignments.communityId, communityId) : undefined,
          person.pendingReview ? sql`${jurorAssignments.decision} is null` : undefined,
        ])
      );
    assigned = assignments.map((a) => ({ communityId: a.communityId, engagementId: a.engagementId }));
    if (assigned.length === 0) return c.json({ items: [], nextOffset: offset });
  }

  const rows = await c.db
    .select()
    .from(engagements)
    .where(
      combineAnd([
        communityId ? eq(engagements.communityId, communityId) : undefined,
        person.participant ? sql`lower(${engagements.participant}) = ${person.participant}` : undefined,
        person.status ? eq(engagements.status, person.status) : undefined,
        person.pendingReview ? eq(engagements.status, "PENDING") : undefined,
        assigned
          ? or(
              ...assigned.map((a) =>
                and(eq(engagements.communityId, a.communityId), eq(engagements.engagementId, a.engagementId))
              )
            )
          : undefined,
      ])
    )
    .orderBy(desc(engagements.submittedAt))
    .limit(limit)
    .offset(offset);

  const juryRequest = await readJuryRequests(c, rows.map((row) => row.id));
  return c.json(serialize({ items: rows.map((row) => ({ ...row, juryRequest: juryRequest(row.id) })), nextOffset: offset + rows.length }));
});

ponder.get("/engagements/:id", async (c) => {
  const engagementKey = c.req.param("id");
  if (!engagementKey || !engagementKey.includes(":")) return c.json({ error: "invalid engagement id" }, 400);

  const engagement = await c.db.select().from(engagements).where(eq(engagements.id, engagementKey)).limit(1);
  if (engagement.length === 0) return c.json({ error: "not found" }, 404);

  const engagementRow = engagement[0]!;

  const jurors = await c.db
    .select()
    .from(jurorAssignments)
    .where(
      and(
        eq(jurorAssignments.communityId, engagementRow.communityId),
        eq(jurorAssignments.engagementId, engagementRow.engagementId)
      )
    )
    .orderBy(desc(jurorAssignments.weight));

  // Additive: appeals for this engagement (SHI-19). Existing `engagement` and `jurors` are unchanged.
  const appeals = await c.db
    .select()
    .from(engagementAppeals)
    .where(
      and(
        eq(engagementAppeals.communityId, engagementRow.communityId),
        eq(engagementAppeals.engagementId, engagementRow.engagementId)
      )
    )
    .orderBy(desc(engagementAppeals.appealId));

  const sbtCandidates = await c.db
    .select()
    .from(engagementSbts)
    .where(
      and(
        eq(engagementSbts.communityId, engagementRow.communityId),
        eq(engagementSbts.subject, engagementRow.participant)
      )
    );
  const sbts = correlateEngagementSbts(engagementRow, sbtCandidates);

  // Additive (SHI-309): the panel and votes of this engagement's appeal (the contract allows one appeal).
  const appealPanelRows = await Promise.all(
    appeals.map((appeal) =>
      c.db
        .select()
        .from(appealJurors)
        .where(and(eq(appealJurors.communityId, appeal.communityId), eq(appealJurors.appealId, appeal.appealId)))
    )
  );

  // Block numbers and juror weights are bigint columns: plain c.json() cannot encode them.
  const juryRequest = await readJuryRequests(c, [engagementRow.id]);
  return c.json(
    serialize({
      engagement: engagement[0],
      jurors,
      appeals: appeals.map((appeal) => ({ ...appeal, juryRequest: juryRequest(engagementRow.id, appeal.appealId) })),
      sbts,
      appealJurors: appealPanelRows.flat(),
      juryRequest: juryRequest(engagementRow.id),
    })
  );
});

ponder.get("/communities/:communityId/valuable-actions", async (c) => {
  const communityId = Number(c.req.param("communityId"));
  if (!Number.isFinite(communityId) || communityId <= 0) {
    return c.json({ error: "invalid community id" }, 400);
  }

  const { limit, offset } = parsePagination(c.req.query("limit"), c.req.query("offset"));
  const rows = await c.db
    .select()
    .from(valuableActions)
    .where(eq(valuableActions.communityId, communityId))
    .orderBy(desc(valuableActions.actionId))
    .limit(limit)
    .offset(offset);

  return c.json(serialize({
    communityId,
    items: rows,
    nextOffset: offset + rows.length,
  }));
});

ponder.get("/communities/:communityId/valuable-actions/:actionId", async (c) => {
  const communityId = Number(c.req.param("communityId"));
  const actionId = Number(c.req.param("actionId"));
  if (!Number.isFinite(communityId) || communityId <= 0 || !Number.isFinite(actionId) || actionId < 0) {
    return c.json({ error: "invalid identifiers" }, 400);
  }

  const id = toValuableActionProjectionId(communityId, actionId);
  const rows = await c.db.select().from(valuableActions).where(eq(valuableActions.id, id)).limit(1);
  if (rows.length === 0) return c.json({ error: "not found" }, 404);

  return c.json(serialize({ communityId, actionId, item: rows[0] }));
});

ponder.get("/communities/:communityId/valuable-actions/readiness", async (c) => {
  const communityId = Number(c.req.param("communityId"));
  if (!Number.isFinite(communityId) || communityId <= 0) {
    return c.json({ error: "invalid community id" }, 400);
  }

  const rows = await c.db
    .select()
    .from(valuableActions)
    .where(eq(valuableActions.communityId, communityId))
    .orderBy(desc(valuableActions.updatedAtBlock))
    .limit(1);

  if (rows.length === 0) {
    return c.json({
      status: "unavailable",
      indexedBlock: null,
      chainHeadBlock: null,
      blockLag: null,
      indexedAt: null,
      details: "No Valuable Action projection data available for this community.",
    });
  }

  const head = rows[0]!;
  const nowMs = Date.now();
  const updatedMs = new Date(head.updatedAt).getTime();
  const ageMs = Math.max(nowMs - updatedMs, 0);
  const status = ageMs > 180_000 ? "lagging" : "healthy";

  return c.json({
    status,
    indexedBlock: head.updatedAtBlock.toString(),
    chainHeadBlock: head.updatedAtBlock.toString(),
    blockLag: "0",
    indexedAt: head.updatedAt.toISOString(),
    details: status === "healthy" ? "Projection is up to date." : "Projection update appears delayed.",
  });
});

ponder.get("/communities/:communityId/engagements/readiness", async (c) => {
  const communityId = Number(c.req.param("communityId"));
  if (!Number.isFinite(communityId) || communityId <= 0) {
    return c.json({ error: "invalid community id" }, 400);
  }

  const { key: network, rpcUrl } = indexerNetwork();

  const [engagementActivity, jurorActivity, indexedBlock, chainHeadBlock] = await Promise.all([
    c.db
      .select({ submittedAt: max(engagements.submittedAt), resolvedAt: max(engagements.resolvedAt) })
      .from(engagements)
      .where(eq(engagements.communityId, communityId)),
    c.db
      .select({ decidedAt: max(jurorAssignments.decidedAt) })
      .from(jurorAssignments)
      .where(eq(jurorAssignments.communityId, communityId)),
    fetchIndexedBlock(new URL("/status", c.req.url).toString(), network),
    fetchChainHeadBlock(rpcUrl),
  ]);

  const stamps = [
    engagementActivity[0]?.submittedAt,
    engagementActivity[0]?.resolvedAt,
    jurorActivity[0]?.decidedAt,
  ].filter((v): v is Date => v instanceof Date);
  const latestActivityAt = stamps.length ? new Date(Math.max(...stamps.map((d) => d.getTime()))) : null;

  return c.json(deriveEngagementReadiness({ indexedBlock, chainHeadBlock, latestActivityAt }));
});

ponder.get("/communities/:communityId/verifiers", async (c) => {
  const communityId = Number(c.req.param("communityId"));
  if (!Number.isFinite(communityId) || communityId <= 0) {
    return c.json({ error: "invalid community id" }, 400);
  }
  const [rows, reputationRows] = await Promise.all([
    c.db.select().from(verifiers).where(eq(verifiers.communityId, communityId)),
    c.db.select().from(verifierReputation).where(eq(verifierReputation.communityId, communityId)),
  ]);
  const byVerifier = new Map<string, typeof verifierReputation.$inferSelect>(reputationRows.map((r) => [r.verifier, r]));
  const roster = buildRosterResponse(communityId, rows);
  return c.json({ ...roster, items: roster.items.map((item) => ({ ...item, reputation: toReputation(byVerifier.get(item.verifier.toLowerCase())) })) });
});

ponder.get("/communities/:communityId/elections", async (c) => {
  const communityId = Number(c.req.param("communityId"));
  if (!Number.isFinite(communityId) || communityId <= 0) return c.json({ error: "invalid community id" }, 400);
  const [elections, candidates, votes] = await Promise.all([
    c.db.select().from(verifierElections).where(eq(verifierElections.communityId, communityId)),
    c.db.select().from(electionCandidates).where(eq(electionCandidates.communityId, communityId)),
    c.db.select({ electionId: electionVotes.electionId }).from(electionVotes).where(eq(electionVotes.communityId, communityId)),
  ]);
  return c.json(serialize(buildElectionsResponse(communityId, elections, candidates, votes, BigInt(Math.floor(Date.now() / 1000)))));
});

ponder.get("/communities/:communityId/verifier-set-updates", async (c) => {
  const communityId = Number(c.req.param("communityId"));
  if (!Number.isFinite(communityId) || communityId <= 0) return c.json({ error: "invalid community id" }, 400);
  const rows = await c.db
    .select()
    .from(verifierEvents)
    .where(and(eq(verifierEvents.communityId, communityId), eq(verifierEvents.kind, "SET_UPDATED")));
  return c.json(serialize(buildSetUpdatesResponse(communityId, rows)));
});

ponder.get("/communities/:communityId/verifiers/readiness", async (c) => {
  const communityId = Number(c.req.param("communityId"));
  if (!Number.isFinite(communityId) || communityId <= 0) {
    return c.json({ error: "invalid community id" }, 400);
  }

  const { key: network, rpcUrl } = indexerNetwork();

  const [activity, indexedBlock, chainHeadBlock] = await Promise.all([
    c.db
      .select({ occurredAt: max(verifierEvents.occurredAt) })
      .from(verifierEvents)
      .where(eq(verifierEvents.communityId, communityId)),
    fetchIndexedBlock(new URL("/status", c.req.url).toString(), network),
    fetchChainHeadBlock(rpcUrl),
  ]);

  const latestActivityAt = activity[0]?.occurredAt instanceof Date ? activity[0].occurredAt : null;
  return c.json(deriveEngagementReadiness({ indexedBlock, chainHeadBlock, latestActivityAt }));
});

ponder.get("/communities/:communityId/fraud-reports", async (c) => {
  const communityId = Number(c.req.param("communityId"));
  if (!Number.isFinite(communityId) || communityId <= 0) return c.json({ error: "invalid community id" }, 400);
  const engagementParam = c.req.query("engagementId");
  const engagementId = engagementParam === undefined ? null : Number(engagementParam);
  if (engagementId !== null && (!Number.isInteger(engagementId) || engagementId < 0)) return c.json({ error: "invalid engagement id" }, 400);
  const conditions = [eq(fraudReports.communityId, communityId)];
  if (engagementId !== null) conditions.push(eq(fraudReports.engagementId, engagementId));
  const [reports, roster] = await Promise.all([
    c.db.select().from(fraudReports).where(and(...conditions)),
    c.db.select().from(verifiers).where(eq(verifiers.communityId, communityId)),
  ]);
  return c.json(serialize(buildFraudReportsResponse(communityId, reports, roster)));
});

ponder.get("/communities/:communityId/engagements/:engagementId/jury", async (c) => {
  const communityId = Number(c.req.param("communityId"));
  const engagementId = Number(c.req.param("engagementId"));
  if (!Number.isInteger(communityId) || communityId <= 0 || !Number.isInteger(engagementId) || engagementId < 0) {
    return c.json({ error: "invalid identifiers" }, 400);
  }
  const engagementKey = buildEngagementId(communityId, engagementId);
  const [juryRequest, selection, jurors] = await Promise.all([
    readJuryRequests(c, [engagementKey]),
    c.db.select().from(jurorSelections).where(eq(jurorSelections.id, `${communityId}:${engagementId}`)).limit(1),
    c.db
      .select()
      .from(jurorAssignments)
      .where(and(eq(jurorAssignments.communityId, communityId), eq(jurorAssignments.engagementId, engagementId)))
      .orderBy(desc(jurorAssignments.weight)),
  ]);
  return c.json(serialize({ communityId, engagementId, selection: selection[0] ?? null, jurors, juryRequest: juryRequest(engagementKey) }));
});

ponder.get("/communities/:communityId/appeals/:appealId", async (c) => {
  const communityId = Number(c.req.param("communityId"));
  const appealId = Number(c.req.param("appealId"));
  const isId = (id: number) => Number.isInteger(id) && id > 0 && id <= 2_147_483_647;
  if (!isId(communityId) || !isId(appealId)) return c.json({ error: "invalid identifiers" }, 400);

  const appealRows = await c.db
    .select()
    .from(engagementAppeals)
    .where(eq(engagementAppeals.id, buildAppealProjectionId(communityId, appealId)))
    .limit(1);
  const appeal = appealRows[0];
  if (!appeal) return c.json({ error: "not found" }, 404);
  const jurors = await c.db
    .select()
    .from(appealJurors)
    .where(and(eq(appealJurors.communityId, communityId), eq(appealJurors.appealId, appealId)));
  const engagementKey = buildEngagementId(communityId, appeal.engagementId);
  const juryRequest = (await readJuryRequests(c, [engagementKey]))(engagementKey, appealId);
  return c.json(serialize({ ...buildAppealResponse(appeal, jurors), juryRequest }));
});

ponder.get("/communities/:communityId/verifiers/:address", async (c) => {
  const communityId = Number(c.req.param("communityId"));
  const address = c.req.param("address").toLowerCase();
  if (!Number.isFinite(communityId) || communityId <= 0 || !/^0x[0-9a-f]{40}$/.test(address)) {
    return c.json({ error: "invalid identifiers" }, 400);
  }

  const [rows, history, reputationRows] = await Promise.all([
    c.db.select().from(verifiers).where(eq(verifiers.id, `${communityId}:${address}`)).limit(1),
    c.db
      .select()
      .from(verifierEvents)
      .where(and(eq(verifierEvents.communityId, communityId), eq(verifierEvents.verifier, address)))
      .orderBy(desc(verifierEvents.blockNumber), desc(verifierEvents.logIndex))
      .limit(200),
    c.db.select().from(verifierReputation).where(eq(verifierReputation.id, buildReputationId(communityId, address))).limit(1),
  ]);
  if (rows.length === 0 && history.length === 0) return c.json({ error: "not found" }, 404);

  const [item] = buildRosterResponse(communityId, rows).items;
  // History amounts and block numbers are bigint columns: plain c.json() cannot encode them.
  return c.json(serialize({ communityId, verifier: address, item: item ?? null, history, reputation: toReputation(reputationRows[0]) }));
});

// A verifier's accuracy in every community (SHI-302 S7).
ponder.get("/verifiers/:address/reputation", async (c) => {
  const address = c.req.param("address").toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(address)) return c.json({ error: "invalid address" }, 400);
  const rows = await c.db.select().from(verifierReputation).where(eq(verifierReputation.verifier, address));
  const communities = [...rows]
    .sort((a, b) => a.communityId - b.communityId)
    .map((row) => ({ communityId: row.communityId, ...toReputation(row) }));
  return c.json({ address, communities });
});

ponder.get("/communities/:communityId/valuable-actions/:actionId/authority", async (c) => {
  const communityId = Number(c.req.param("communityId"));
  const actionId = Number(c.req.param("actionId"));
  if (!Number.isFinite(communityId) || communityId <= 0 || !Number.isFinite(actionId) || actionId < 0) {
    return c.json({ error: "invalid identifiers" }, 400);
  }

  const boundaryValid = true;
  const operations = ["create", "edit", "activate", "deactivate"].map((operation) => ({
    operation,
    mode: "blocked",
    reasonCode: "authority_not_resolved",
    reasonMessage: "Authority resolution is unavailable for this route.",
    evaluatedAtBlock: null,
  }));

  return c.json({
    communityId,
    actionId,
    boundaryValid,
    operations,
  });
});

ponder.post("/communities/:communityId/valuable-actions/boundary-check", async (c) => {
  const communityId = Number(c.req.param("communityId"));
  const body = await c.req.json().catch(() => ({}));
  const actionId = Number((body as { actionId?: number | string }).actionId ?? -1);
  const boundaryValid = Number.isFinite(communityId) && communityId > 0 && Number.isFinite(actionId) && actionId >= 0;

  return c.json({
    communityId,
    actionId,
    boundaryValid,
    reasonCode: boundaryValid ? "ok" : "invalid_input",
    reasonMessage: boundaryValid ? "Boundary check passed." : "Invalid community or action identifier.",
  });
});

// --- EVENT HANDLERS -------------------------------------------------------------

const requestStatuses = ["OPEN_DEBATE", "FROZEN", "ARCHIVED"] as const;
const draftStatuses = ["DRAFTING", "REVIEW", "FINALIZED", "ESCALATED", "WON", "LOST"] as const;
const reviewTypes = ["SUPPORT", "OPPOSE", "NEUTRAL", "REQUEST_CHANGES"] as const;
const engagementStatuses = ["PENDING", "APPROVED", "REJECTED"] as const;

const toDate = (timestamp: bigint) => new Date(Number(timestamp) * 1000);
const toNumberOrNull = (value: string | null | undefined) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

type Filter = ReturnType<typeof eq> | undefined;

const combineAnd = (filters: Filter[]) => {
  const present = filters.filter(Boolean) as Exclude<Filter, undefined>[];
  if (present.length === 0) return undefined;
  let acc = present[0]!;
  for (let i = 1; i < present.length; i += 1) {
    acc = and(acc, present[i]!);
  }
  return acc;
};

const parsePagination = (limitRaw: string | null, offsetRaw: string | null) => {
  const limit = Math.min(Math.max(toNumberOrNull(limitRaw) ?? 20, 1), 100);
  const offset = Math.max(toNumberOrNull(offsetRaw) ?? 0, 0);
  return { limit, offset };
};

const buildRequestId = (communityId: number, requestId: number) => `${communityId}:${requestId}`;
const buildCommentId = (communityId: number, commentId: number) => `${communityId}:${commentId}`;
const buildDraftId = (communityId: number, draftId: number) => `${communityId}:${draftId}`;
const buildDraftVersionId = (communityId: number, draftId: number, versionNumber: number) =>
  `${communityId}:${draftId}:${versionNumber}`;
const buildReviewId = (communityId: number, draftId: number, reviewer: Address) =>
  `${communityId}:${draftId}:${reviewer.toLowerCase()}`;
const buildProposalId = (communityId: number, proposalId: bigint | string) => `${communityId}:${proposalId.toString()}`;
const buildVoteId = (communityId: number, proposalId: bigint, voter: Address) =>
  `${communityId}:${proposalId.toString()}:${voter.toLowerCase()}`;
const buildEngagementId = (communityId: number, engagementId: number) => `${communityId}:${engagementId}`;
const buildValuableActionId = (communityId: number, actionId: number) => `${communityId}:${actionId}`;
const buildJurorAssignmentId = (communityId: number, engagementId: number, juror: Address) =>
  `${communityId}:${engagementId}:${juror.toLowerCase()}`;

const asValuableActionProjection = (current: any): ValuableActionProjectionState | null => {
  if (!current) return null;
  return {
    communityId: Number(current.communityId),
    actionId: Number(current.actionId),
    titleTemplate: current.titleTemplate,
    evidenceSpecCid: current.evidenceSpecCid,
    metadataSchemaId: current.metadataSchemaId,
    isActive: Boolean(current.isActive),
    status: (current.status ?? deriveLegacyStatus(current)) as ValuableActionProjectionState["status"],
    proposer: current.proposer ?? null,
    createdAtBlock: BigInt(current.createdAtBlock),
    updatedAtBlock: BigInt(current.updatedAtBlock),
    activatedAtBlock: current.activatedAtBlock ? BigInt(current.activatedAtBlock) : null,
    deactivatedAtBlock: current.deactivatedAtBlock ? BigInt(current.deactivatedAtBlock) : null,
    cancelledAtBlock: current.cancelledAtBlock ? BigInt(current.cancelledAtBlock) : null,
    rejectedAtBlock: current.rejectedAtBlock ? BigInt(current.rejectedAtBlock) : null,
    lastEventTxHash: String(current.lastEventTxHash),
    lastEventName: String(current.lastEventName),
  };
};

async function upsertValuableActionProjection({
  context,
  communityId,
  actionId,
  next,
  event,
}: {
  context: any;
  communityId: number;
  actionId: number;
  next: ValuableActionProjectionState;
  event: any;
}) {
  const now = toDate(BigInt(event.block.timestamp));

  await context.db
    .insert(valuableActions)
    .values({
      id: buildValuableActionId(communityId, actionId),
      communityId,
      actionId,
      titleTemplate: next.titleTemplate,
      evidenceSpecCid: next.evidenceSpecCid,
      metadataSchemaId: next.metadataSchemaId,
      isActive: next.isActive,
      status: next.status,
      proposer: next.proposer,
      createdAtBlock: next.createdAtBlock,
      updatedAtBlock: next.updatedAtBlock,
      activatedAtBlock: next.activatedAtBlock,
      deactivatedAtBlock: next.deactivatedAtBlock,
      cancelledAtBlock: next.cancelledAtBlock,
      rejectedAtBlock: next.rejectedAtBlock,
      lastEventTxHash: next.lastEventTxHash,
      lastEventName: next.lastEventName,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      titleTemplate: next.titleTemplate,
      evidenceSpecCid: next.evidenceSpecCid,
      metadataSchemaId: next.metadataSchemaId,
      isActive: next.isActive,
      status: next.status,
      updatedAtBlock: next.updatedAtBlock,
      activatedAtBlock: next.activatedAtBlock,
      deactivatedAtBlock: next.deactivatedAtBlock,
      cancelledAtBlock: next.cancelledAtBlock,
      rejectedAtBlock: next.rejectedAtBlock,
      lastEventTxHash: next.lastEventTxHash,
      lastEventName: next.lastEventName,
      updatedAt: now,
    });
}


ponder.on("CommunityRegistry:CommunityRegistered", async ({ event, context }) => {
  await projectCommunityRegistered(context, event);
});

ponder.on("CommunityRegistry:CommunityMetadataURIUpdated", async ({ event, context }) => {
  const communityId = Number(event.args.communityId);

  await context.db
    .update(communities, { id: communityId })
    .set({ metadataUri: event.args.newMetadataURI });
});

ponder.on("CommunityRegistry:CommunityParentUpdated", async ({ event, context }) => {
  const communityId = Number(event.args.communityId);

  await context.db
    .update(communities, { id: communityId })
    .set({ parentCommunityId: Number(event.args.newParentCommunityId) });
});

ponder.on("CommunityRegistry:ModuleAddressUpdated", async ({ event, context }) => {
  const meta = getEventMeta(event);
  const moduleKey = normalizeModuleKey(String(event.args.moduleKey));

  // The treasury Safe is registered under the treasuryVault key (SHI-245): start its custody projection (SHI-247).
  if (moduleKey === "TREASURY_VAULT" && String(event.args.newAddress) !== "0x0000000000000000000000000000000000000000") {
    await projectTreasurySafeRegistered(context, event, { communityId: Number(event.args.communityId), safe: String(event.args.newAddress) });
  }

  await applyModuleAddressUpdate(
    {
      db: context.db,
      network: context.network,
    },
    {
      communityId: Number(event.args.communityId),
      moduleKey,
      oldAddress: String(event.args.oldAddress),
      newAddress: String(event.args.newAddress),
      blockNumber: meta.blockNumber,
      logIndex: meta.logIndex,
      txHash: meta.txHash,
      timestamp: meta.timestamp,
    }
  );
});

ponder.on("RequestHub:RequestCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "RequestHub");
  if (!resolved) return;

  const requestId = Number(event.args.requestId);

  await context.db
    .insert(requests)
    .values({
      id: buildRequestId(resolved.communityId, requestId),
      requestId,
      communityId: resolved.communityId,
      author: event.args.author,
      status: requestStatuses[0],
      cid: event.args.cid,
      tags: event.args.tags,
      createdAt: toDate(event.block.timestamp),
    })
    .onConflictDoNothing();
});

ponder.on("RequestHub:CommentPosted", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "RequestHub");
  if (!resolved) return;

  const commentId = Number(event.args.commentId);

  await context.db
    .insert(comments)
    .values({
      id: buildCommentId(resolved.communityId, commentId),
      commentId,
      communityId: resolved.communityId,
      requestId: Number(event.args.requestId),
      author: event.args.author,
      cid: event.args.cid,
      parentId: Number(event.args.parentCommentId) === 0 ? null : Number(event.args.parentCommentId),
      createdAt: toDate(event.block.timestamp),
      isModerated: false,
    })
    .onConflictDoNothing();
});

ponder.on("RequestHub:RequestStatusChanged", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "RequestHub");
  if (!resolved) return;

  const requestId = Number(event.args.requestId);
  const statusIndex = Number(event.args.newStatus);
  await context.db
    .update(requests, { id: buildRequestId(resolved.communityId, requestId) })
    .set({ status: requestStatuses[statusIndex] ?? requestStatuses[0] });
});

ponder.on("RequestHub:CommentModerated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "RequestHub");
  if (!resolved) return;

  await context.db
    .update(comments, { id: buildCommentId(resolved.communityId, Number(event.args.commentId)) })
    .set({ isModerated: event.args.hidden });
});

ponder.on("DraftsManager:DraftCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "DraftsManager");
  if (!resolved) return;

  const now = toDate(event.block.timestamp);
  const draftId = Number(event.args.draftId);
  const draftKey = buildDraftId(resolved.communityId, draftId);
  const actionBundle = await readDraftActionBundleOrFallback({ context, event, draftId });

  await context.db
    .insert(drafts)
    .values({
      id: draftKey,
      draftId,
      communityId: resolved.communityId,
      requestId: Number(event.args.requestId),
      status: draftStatuses[0],
      targets: actionBundle.targets,
      values: actionBundle.values,
      calldatas: actionBundle.calldatas,
      actionsHash: actionBundle.actionsHash,
      latestVersionCid: event.args.versionCID,
      escalatedProposalId: null,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      communityId: resolved.communityId,
      requestId: Number(event.args.requestId),
      status: draftStatuses[0],
      targets: actionBundle.targets,
      values: actionBundle.values,
      calldatas: actionBundle.calldatas,
      actionsHash: actionBundle.actionsHash,
      latestVersionCid: event.args.versionCID,
      updatedAt: now,
    });

  await context.db
    .insert(draftVersions)
    .values({
      id: buildDraftVersionId(resolved.communityId, draftId, 0),
      communityId: resolved.communityId,
      draftId,
      versionNumber: 0,
      cid: event.args.versionCID,
      contributor: event.args.author,
      createdAt: now,
    })
    .onConflictDoNothing();
});

async function readDraftActionBundleOrFallback({
  context,
  event,
  draftId,
}: {
  context: any;
  event: any;
  draftId: number;
}) {
  const fallbackHash = String(event.args.actionsHash ?? "0x");

  try {
    const onchainDraft = await context.client.readContract({
      abi: event.abi,
      address: event.log.address,
      functionName: "getDraft",
      args: [BigInt(draftId)],
    });

    const tuple = onchainDraft as {
      actions?: {
        targets?: string[];
        values?: bigint[];
        calldatas?: string[];
        actionsHash?: string;
      };
      [index: number]: unknown;
    };

    const actionsTuple = (tuple.actions ?? tuple[4] ?? {}) as {
      targets?: unknown;
      values?: unknown;
      calldatas?: unknown;
      actionsHash?: unknown;
      [index: number]: unknown;
    };

    const targets = Array.isArray(actionsTuple.targets)
      ? actionsTuple.targets.map((value) => String(value))
      : Array.isArray(actionsTuple[0])
      ? (actionsTuple[0] as unknown[]).map((value) => String(value))
      : [];

    const valuesRaw = Array.isArray(actionsTuple.values)
      ? actionsTuple.values
      : Array.isArray(actionsTuple[1])
      ? (actionsTuple[1] as unknown[])
      : [];

    const values = valuesRaw.map((value) => {
      if (typeof value === "bigint") return value.toString();
      if (typeof value === "number") return Math.trunc(value).toString();
      return String(value);
    });

    const calldatas = Array.isArray(actionsTuple.calldatas)
      ? actionsTuple.calldatas.map((value) => String(value))
      : Array.isArray(actionsTuple[2])
      ? (actionsTuple[2] as unknown[]).map((value) => String(value))
      : [];

    const actionsHashCandidate =
      typeof actionsTuple.actionsHash === "string"
        ? actionsTuple.actionsHash
        : typeof actionsTuple[3] === "string"
        ? String(actionsTuple[3])
        : fallbackHash;

    return {
      targets,
      values,
      calldatas,
      actionsHash: actionsHashCandidate,
    };
  } catch (error) {
    console.warn("[indexer] failed to enrich draft action bundle from chain, using fallback", {
      draftId,
      error,
    });

    return {
      targets: [],
      values: [],
      calldatas: [],
      actionsHash: fallbackHash,
    };
  }
}

ponder.on("DraftsManager:VersionSnapshot", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "DraftsManager");
  if (!resolved) return;

  const draftId = Number(event.args.draftId);
  const versionNumber = Number(event.args.versionNumber);
  const createdAt = toDate(event.block.timestamp);
  const draftKey = buildDraftId(resolved.communityId, draftId);

  await context.db
    .insert(draftVersions)
    .values({
      id: buildDraftVersionId(resolved.communityId, draftId, versionNumber),
      communityId: resolved.communityId,
      draftId,
      versionNumber,
      cid: event.args.versionCID,
      contributor: event.args.contributor,
      createdAt,
    })
    .onConflictDoUpdate({ cid: event.args.versionCID, contributor: event.args.contributor, createdAt });

  await context.db
    .update(drafts, { id: draftKey })
    .set({ latestVersionCid: event.args.versionCID, updatedAt: createdAt });
});

ponder.on("DraftsManager:ReviewSubmitted", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "DraftsManager");
  if (!resolved) return;

  const draftId = Number(event.args.draftId);
  const createdAt = toDate(event.block.timestamp);
  const stance = reviewTypes[Number(event.args.reviewType)] ?? reviewTypes[0];

  await context.db
    .insert(draftReviews)
    .values({
      id: buildReviewId(resolved.communityId, draftId, event.args.reviewer),
      communityId: resolved.communityId,
      draftId,
      reviewer: event.args.reviewer,
      stance,
      commentCid: event.args.reasonCID,
      createdAt,
    })
    .onConflictDoUpdate({ stance, commentCid: event.args.reasonCID, createdAt });
});

ponder.on("DraftsManager:ReviewRetracted", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "DraftsManager");
  if (!resolved) return;

  const draftId = Number(event.args.draftId);
  await context.db.delete(draftReviews, { id: buildReviewId(resolved.communityId, draftId, event.args.reviewer) });
});

ponder.on("DraftsManager:DraftStatusChanged", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "DraftsManager");
  if (!resolved) return;

  const draftId = Number(event.args.draftId);
  const status = draftStatuses[Number(event.args.newStatus)] ?? draftStatuses[0];
  const updatedAt = toDate(event.block.timestamp);

  await context.db
    .update(drafts, { id: buildDraftId(resolved.communityId, draftId) })
    .set({ status, updatedAt });
});

ponder.on("DraftsManager:ProposalEscalated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "DraftsManager");
  if (!resolved) return;

  const draftId = Number(event.args.draftId);
  const proposalId = event.args.proposalId;
  const proposalKey = buildProposalId(resolved.communityId, proposalId);
  const createdAt = toDate(event.block.timestamp);
  const multiChoiceOptions = event.args.isMultiChoice
    ? Array.from({ length: Number(event.args.numOptions) }, (_, i) => i)
    : null;

  await context.db
    .update(drafts, { id: buildDraftId(resolved.communityId, draftId) })
    .set({ escalatedProposalId: proposalKey, status: draftStatuses[3], updatedAt: createdAt });

  await context.db
    .insert(proposals)
    .values({
      id: proposalKey,
      proposalId: proposalId.toString(),
      communityId: resolved.communityId,
      proposer: event.transaction.from,
      descriptionCid: null,
      descriptionHash: null,
      targets: [],
      values: [],
      calldatas: [],
      state: "Active",
      createdAt,
      queuedAt: null,
      executedAt: null,
      multiChoiceOptions,
    })
    .onConflictDoUpdate({ multiChoiceOptions, state: "Active", createdAt });
});

ponder.on("DraftsManager:ProposalOutcomeUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "DraftsManager");
  if (!resolved) return;

  const proposalId = event.args.proposalId.toString();
  const outcome = draftStatuses[Number(event.args.outcome)] ?? draftStatuses[5];
  const updatedAt = toDate(event.block.timestamp);

  await context.db
    .update(drafts, { id: buildDraftId(resolved.communityId, Number(event.args.draftId)) })
    .set({ status: outcome, updatedAt });

  await context.db
    .update(proposals, { id: buildProposalId(resolved.communityId, proposalId) })
    .set({ state: outcome });
});

/**
 * Executing a proposal sends this hash, so it is taken from the bytes the Governor hashed: the text in `event.args` has
 * no null characters, and any invalid UTF-8 in it is already replaced.
 */
const hashOfDescription = (data: Hex) => {
  const parameters = parseAbiParameters("uint256, address, address[], uint256[], bytes[], bytes[], uint256, uint256, bytes");
  return keccak256(decodeAbiParameters(parameters, data)[8]);
};

ponder.on("ShiftGovernor:ProposalCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ShiftGovernor");
  if (!resolved) return;

  const createdAt = toDate(event.block.timestamp);
  const proposalKey = buildProposalId(resolved.communityId, event.args.proposalId);
  const description = event.args.description;
  const descriptionHash = hashOfDescription(event.log.data);

  await context.db
    .insert(proposals)
    .values({
      id: proposalKey,
      proposalId: event.args.proposalId.toString(),
      communityId: resolved.communityId,
      proposer: event.args.proposer,
      descriptionCid: description,
      descriptionHash,
      targets: event.args.targets,
      values: event.args.values.map((val) => val.toString()),
      calldatas: event.args.calldatas,
      state: "Active",
      createdAt,
      queuedAt: null,
      executedAt: null,
      multiChoiceOptions: null,
    })
    .onConflictDoUpdate({
      proposer: event.args.proposer,
      descriptionCid: description,
      descriptionHash,
      targets: event.args.targets,
      values: event.args.values.map((val) => val.toString()),
      calldatas: event.args.calldatas,
      state: "Active",
      createdAt,
    });
});

ponder.on("ShiftGovernor:MultiChoiceProposalCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ShiftGovernor");
  if (!resolved) return;

  // The standard ProposalCreated of the same transaction already inserted the envelope row.
  const options = Array.from({ length: Number(event.args.numOptions) }, (_, i) => i);
  await context.db
    .update(proposals, { id: buildProposalId(resolved.communityId, event.args.proposalId) })
    .set({ multiChoiceOptions: options });
});

ponder.on("ShiftGovernor:MultiChoiceOptionsCommitted", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ShiftGovernor");
  if (!resolved) return;

  const bundles = event.args.targets.map((targets, i) => ({
    targets: [...targets],
    values: event.args.values[i].map((val) => val.toString()),
    calldatas: [...event.args.calldatas[i]],
  }));
  await context.db
    .update(proposals, { id: buildProposalId(resolved.communityId, event.args.proposalId) })
    .set({ multiChoiceBundles: bundles, multiChoiceOptionsHash: event.args.optionsHash });
});

ponder.on("ShiftGovernor:MultiChoiceWinnerSelected", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ShiftGovernor");
  if (!resolved) return;

  await context.db
    .update(proposals, { id: buildProposalId(resolved.communityId, event.args.proposalId) })
    .set({ multiChoiceWinner: Number(event.args.winnerIndex) });
});

ponder.on("ShiftGovernor:ProposalCanceled", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ShiftGovernor");
  if (!resolved) return;

  await context.db
    .update(proposals, { id: buildProposalId(resolved.communityId, event.args.proposalId) })
    .set({ state: "Canceled" });
});

ponder.on("ShiftGovernor:ProposalQueued", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ShiftGovernor");
  if (!resolved) return;

  const queuedAt = toDate(event.block.timestamp);
  await context.db
    .update(proposals, { id: buildProposalId(resolved.communityId, event.args.proposalId) })
    .set({ state: "Queued", queuedAt });
});

ponder.on("ShiftGovernor:ProposalExecuted", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ShiftGovernor");
  if (!resolved) return;

  const executedAt = toDate(event.block.timestamp);
  await context.db
    .update(proposals, { id: buildProposalId(resolved.communityId, event.args.proposalId) })
    .set({ state: "Executed", executedAt });
});

ponder.on("ShiftGovernor:VoteCast", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ShiftGovernor");
  if (!resolved) return;

  const castAt = toDate(event.block.timestamp);
  const id = buildVoteId(resolved.communityId, event.args.proposalId, event.args.voter);

  await context.db
    .insert(proposalVotes)
    .values({
      id,
      communityId: resolved.communityId,
      proposalId: event.args.proposalId.toString(),
      voter: event.args.voter,
      weight: event.args.weight,
      optionIndex: Number(event.args.support),
      castAt,
    })
    .onConflictDoUpdate({ weight: event.args.weight, optionIndex: Number(event.args.support), castAt });
});

ponder.on("ShiftGovernor:MultiChoiceVoteCast", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ShiftGovernor");
  if (!resolved) return;

  const castAt = toDate(event.block.timestamp);
  const id = buildVoteId(resolved.communityId, event.args.proposalId, event.args.voter);

  await context.db
    .insert(proposalVotes)
    .values({
      id,
      communityId: resolved.communityId,
      proposalId: event.args.proposalId.toString(),
      voter: event.args.voter,
      weight: event.args.totalWeight,
      optionIndex: null,
      castAt,
    })
    .onConflictDoUpdate({ weight: event.args.totalWeight, optionIndex: null, castAt });
});

ponder.on("Engagements:EngagementSubmitted", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Engagements");
  if (!resolved) return;

  const meta = getEventMeta(event);
  await projectEngagementSubmitted(context.db, {
    communityId: resolved.communityId,
    engagementId: Number(event.args.engagementId),
    valuableActionId: Number(event.args.typeId),
    participant: event.args.participant,
    evidenceManifestCid: event.args.evidenceCID,
    submittedAt: toDate(event.block.timestamp),
    evidence: { eventName: "EngagementSubmitted", txHash: meta.txHash, blockNumber: meta.blockNumber },
  });
});

const verifierMeta = (event: any) => {
  const meta = getEventMeta(event);
  return { txHash: meta.txHash, logIndex: meta.logIndex, blockNumber: meta.blockNumber, occurredAt: meta.timestamp };
};

ponder.on("VerifierManager:JurorsSelected", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "VerifierManager");
  if (!resolved) return;

  const jurors = event.args.jurors as Address[];
  const powers = event.args.powers as bigint[];
  const selection = decodeSelectionId(BigInt(event.args.engagementId));
  if (!selection) {
    console.warn("[indexer][jurors] selection id out of range, skipped", { selectionId: String(event.args.engagementId) });
    return;
  }
  // The jury of an appeal is drawn under an offset id: it is not an engagement.
  if (selection.kind === "appeal") {
    await projectAppealJurors(context.db, { communityId: resolved.communityId, appealId: selection.appealId, jurors });
    return;
  }
  const { engagementId } = selection;
  // The same draw again must not erase the votes it already has.
  const drawn = await findRow(context.db, jurorSelections, buildEngagementId(resolved.communityId, engagementId));
  if (drawn?.selectedTxHash === getEventMeta(event).txHash) return;

  for (let i = 0; i < jurors.length; i += 1) {
    const juror = jurors[i]!;
    await context.db
      .insert(jurorAssignments)
      .values({
        id: buildJurorAssignmentId(resolved.communityId, engagementId, juror),
        communityId: resolved.communityId,
        engagementId,
        juror,
        weight: powers[i],
        decision: null,
        decidedAt: null,
      })
      .onConflictDoUpdate({ weight: powers[i], decision: null, decidedAt: null });
  }

  await projectJurorSelection(context.db, {
    communityId: resolved.communityId,
    engagementId,
    jurors,
    powers,
    seed: BigInt(event.args.seed),
    weighted: Boolean(event.args.weighted),
    ...verifierMeta(event),
  });
});

ponder.on("VerifierManager:FraudReported", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "VerifierManager");
  if (!resolved) return;
  // Incorrect votes on an appeal panel are reported under its selection id: file them under the appealed engagement.
  const selection = decodeSelectionId(BigInt(event.args.engagementId));
  let engagementId: number | null = selection?.kind === "engagement" ? selection.engagementId : null;
  if (selection?.kind === "appeal") {
    const appeal = await findRow(context.db, engagementAppeals, buildAppealProjectionId(resolved.communityId, selection.appealId));
    engagementId = appeal?.engagementId ?? null;
  }
  if (engagementId === null) {
    console.warn("[indexer][fraud] report for an unknown selection, skipped", { selectionId: String(event.args.engagementId) });
    return;
  }
  await projectFraudReport(context.db, {
    communityId: resolved.communityId,
    engagementId,
    offenders: [...(event.args.offenders as readonly string[])],
    evidenceCid: String(event.args.evidenceCID),
    ...verifierMeta(event),
  });
});

ponder.on("VerifierPowerToken1155:VerifierGranted", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "VerifierPowerToken1155");
  if (!resolved) return;
  await projectVerifierGranted(context.db, {
    communityId: resolved.communityId,
    verifier: event.args.to,
    amount: event.args.amount,
    reasonCid: event.args.reasonCID,
    ...verifierMeta(event),
  });
});

ponder.on("VerifierPowerToken1155:VerifierRevoked", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "VerifierPowerToken1155");
  if (!resolved) return;
  await projectVerifierRevoked(context.db, {
    communityId: resolved.communityId,
    verifier: event.args.from,
    amount: event.args.amount,
    reasonCid: event.args.reasonCID,
    ...verifierMeta(event),
  });
});

ponder.on("VerifierElection:VerifierPowerAdjusted", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "VerifierElection");
  if (!resolved) return;
  await projectVerifierPowerAdjusted(context.db, {
    communityId: resolved.communityId,
    verifier: event.args.verifier,
    oldPower: event.args.oldPower,
    newPower: event.args.newPower,
    reasonCid: event.args.reasonCID,
    ...verifierMeta(event),
  });
});

ponder.on("VerifierElection:VerifierSetUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "VerifierElection");
  if (!resolved) return;
  await projectVerifierSetUpdated(context.db, {
    communityId: resolved.communityId,
    verifierCount: event.args.verifierCount,
    totalPower: event.args.totalPower,
    reasonCid: event.args.reasonCID,
    ...verifierMeta(event),
  });
});

ponder.on("VerifierElection:VerifiersBanned", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "VerifierElection");
  if (!resolved) return;
  await projectVerifiersBanned(context.db, {
    communityId: resolved.communityId,
    offenders: [...event.args.offenders] as string[],
    reasonCid: event.args.reasonCID,
    ...verifierMeta(event),
  });
});

ponder.on("VerifierElection:ElectionCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "VerifierElection");
  if (!resolved) return;
  await projectElectionCreated(context.db, {
    communityId: resolved.communityId,
    electionId: BigInt(event.args.electionId),
    seats: Number(event.args.seats),
    applyEnd: BigInt(event.args.applyEnd),
    voteEnd: BigInt(event.args.voteEnd),
    snapshot: BigInt(event.args.snapshot),
    metadataCid: String(event.args.metadataCID),
    ...verifierMeta(event),
  });
});

ponder.on("VerifierElection:CandidateApplied", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "VerifierElection");
  if (!resolved) return;
  await projectCandidateApplied(context.db, {
    communityId: resolved.communityId,
    electionId: BigInt(event.args.electionId),
    candidate: event.args.candidate,
    platformCid: String(event.args.platformCID),
    ...verifierMeta(event),
  });
});

ponder.on("VerifierElection:ElectionVoteCast", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "VerifierElection");
  if (!resolved) return;
  await projectElectionVoteCast(context.db, {
    communityId: resolved.communityId,
    electionId: BigInt(event.args.electionId),
    voter: event.args.voter,
    candidate: event.args.candidate,
    weight: BigInt(event.args.weight),
    ...verifierMeta(event),
  });
});

ponder.on("VerifierElection:ElectionFinalized", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "VerifierElection");
  if (!resolved) return;
  await projectElectionFinalized(context.db, {
    communityId: resolved.communityId,
    electionId: BigInt(event.args.electionId),
    winners: [...(event.args.winners as readonly string[])],
    ...verifierMeta(event),
  });
});

ponder.on("VerifierElection:VerifierUnbanned", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "VerifierElection");
  if (!resolved) return;
  await projectVerifierUnbanned(context.db, {
    communityId: resolved.communityId,
    verifier: event.args.verifier,
    reasonCid: event.args.reasonCID,
    ...verifierMeta(event),
  });
});

/** The jury an Engagements event is about, for its request. Goes before the community is resolved: a replaced module still finishes its juries. */
const juryOf = (event: any, kind: JuryKind, subjectId: unknown) => {
  const { emitterAddress: engagementsAddress, timestamp: at, txHash } = getEventMeta(event);
  return { engagementsAddress, kind, subjectId: Number(subjectId), at, txHash };
};

ponder.on("Engagements:JurorsAssigned", async ({ event, context }) => {
  await projectJuryAssigned(context.db, juryOf(event, "engagement", event.args.engagementId));
  const resolved = await resolveOrAlert(context, event, "Engagements");
  if (!resolved) return;

  const engagementId = Number(event.args.engagementId);
  const jurors = event.args.jurors as Address[];

  for (const juror of jurors) {
    await context.db
      .insert(jurorAssignments)
      .values({
        id: buildJurorAssignmentId(resolved.communityId, engagementId, juror),
        communityId: resolved.communityId,
        engagementId,
        juror,
        weight: null,
        decision: null,
        decidedAt: null,
      })
      .onConflictDoNothing();
  }
  await projectVerifierPanel(context.db, { communityId: resolved.communityId, kind: "engagement", subjectId: engagementId, jurors });
});

ponder.on("Engagements:JurorsNonParticipation", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Engagements");
  if (!resolved) return;

  const engagementId = Number(event.args.engagementId);
  const decidedAt = toDate(event.block.timestamp);
  for (const juror of event.args.jurors as Address[]) {
    await context.db
      .update(jurorAssignments, { id: buildJurorAssignmentId(resolved.communityId, engagementId, juror) })
      .set({ decision: "NO_VOTE", decidedAt });
  }
});

ponder.on("Engagements:EngagementVerified", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Engagements");
  if (!resolved) return;

  const engagementId = Number(event.args.engagementId);
  const decision = event.args.approve ? "APPROVE" : "REJECT";
  const decidedAt = toDate(event.block.timestamp);

  await context.db
    .update(jurorAssignments, { id: buildJurorAssignmentId(resolved.communityId, engagementId, event.args.verifier) })
    .set({ decision, decidedAt });
});

ponder.on("Engagements:EngagementResolved", async ({ event, context }) => {
  await projectJurySubjectResolved(context.db, juryOf(event, "engagement", event.args.engagementId));
  const resolved = await resolveOrAlert(context, event, "Engagements");
  if (!resolved) return;

  const meta = getEventMeta(event);
  await projectEngagementResolved(context.db, {
    communityId: resolved.communityId,
    engagementId: Number(event.args.engagementId),
    statusIndex: Number(event.args.status),
    finalApprovals: Number(event.args.finalApprovals),
    finalRejections: Number(event.args.finalRejections),
    resolvedAt: toDate(event.block.timestamp),
    evidence: { eventName: "EngagementResolved", txHash: meta.txHash, blockNumber: meta.blockNumber },
  });
  // A successful appeal re-emits this as Approved, which moves the first panel's matches (SHI-302).
  await scorePanel(context.db, {
    communityId: resolved.communityId,
    kind: "engagement",
    subjectId: Number(event.args.engagementId),
    final: Number(event.args.status) === 2 ? "REJECTED" : "APPROVED",
    at: toDate(event.block.timestamp),
  });
});

ponder.on("Engagements:AppealSubmitted", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Engagements");
  if (!resolved) return;

  const meta = getEventMeta(event);
  await projectAppealSubmitted(context.db, {
    communityId: resolved.communityId,
    appealId: Number(event.args.appealId),
    engagementId: Number(event.args.engagementId),
    appellant: event.args.appellant,
    reason: event.args.reason,
    submittedAt: toDate(event.block.timestamp),
    evidence: { eventName: "AppealSubmitted", txHash: meta.txHash, blockNumber: meta.blockNumber },
  });
});

// Appeal panel and votes (SHI-309). The panel draw also arrives as VerifierManager:JurorsSelected under an offset id.
ponder.on("Engagements:AppealJurorsAssigned", async ({ event, context }) => {
  await projectJuryAssigned(context.db, juryOf(event, "appeal", event.args.appealId));
  const resolved = await resolveOrAlert(context, event, "Engagements");
  if (!resolved) return;

  await projectAppealPanelDrawn(context.db, {
    communityId: resolved.communityId,
    appealId: Number(event.args.appealId),
    jurors: event.args.jurors as Address[],
    drawnAt: toDate(event.block.timestamp),
    txHash: getEventMeta(event).txHash,
  });
  await projectVerifierPanel(context.db, {
    communityId: resolved.communityId,
    kind: "appeal",
    subjectId: Number(event.args.appealId),
    jurors: event.args.jurors as Address[],
  });
});

ponder.on("Engagements:AppealVoted", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Engagements");
  if (!resolved) return;

  await projectAppealVote(context.db, {
    communityId: resolved.communityId,
    appealId: Number(event.args.appealId),
    juror: String(event.args.juror),
    approve: Boolean(event.args.approve),
    votedAt: toDate(event.block.timestamp),
    txHash: getEventMeta(event).txHash,
  });
});

ponder.on("ValuableActionSBT:TokenIssued", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ValuableActionSBT");
  if (!resolved) return;
  // The event carries its own communityId; only project tokens that agree with emitter attribution.
  if (Number(event.args.communityId) !== resolved.communityId) return;

  const meta = getEventMeta(event);
  await projectTokenIssued(context.db, {
    communityId: resolved.communityId,
    tokenId: Number(event.args.tokenId),
    kind: Number(event.args.kind),
    subject: event.args.subject,
    issuedAt: toDate(event.block.timestamp),
    txHash: meta.txHash,
    blockNumber: meta.blockNumber,
  });
});

// AppealResolved is emitted by Engagements.voteAppeal / resolveExpiredAppeal (SHI-131). A winning appeal also emits
// EngagementResolved(Approved), which updates the engagement row.
ponder.on("Engagements:AppealResolved", async ({ event, context }) => {
  await projectJurySubjectResolved(context.db, juryOf(event, "appeal", event.args.appealId));
  const resolved = await resolveOrAlert(context, event, "Engagements");
  if (!resolved) return;

  const appealId = Number(event.args.appealId);
  const { communityId } = resolved;
  const at = toDate(event.block.timestamp);
  await projectAppealResolved(context.db, { communityId, appealId, statusIndex: Number(event.args.status), resolvedAt: at });

  // `voteAppeal` reaching quorum emits AppealVoted in this same tx; without it the appeal expired.
  const appeal = await findRow(context.db, engagementAppeals, buildAppealProjectionId(communityId, appealId));
  if (appeal && appeal.lastVoteTxHash !== getEventMeta(event).txHash) {
    await recordAppealNoVotes(context.db, { communityId, appealId, at });
  }
  await scorePanel(context.db, {
    communityId,
    kind: "appeal",
    subjectId: appealId,
    final: Number(event.args.status) === 1 ? "APPROVED" : "REJECTED",
    at,
  });
});

ponder.on("ValuableActionRegistry:ValuableActionCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ValuableActionRegistry");
  if (!resolved) return;

  const actionId = Number(event.args.id);
  const id = buildValuableActionId(resolved.communityId, actionId);
  const current = asValuableActionProjection(await findRow(context.db, valuableActions, id));
  const va = event.args.valuableAction as any;
  const next = reduceValuableActionLifecycle(current, {
    kind: "created",
    communityId: resolved.communityId,
    actionId,
    titleTemplate: (va?.titleTemplate as string | undefined) ?? null,
    evidenceSpecCid: (va?.evidenceSpecCID as string | undefined) ?? null,
    metadataSchemaId: (va?.metadataSchemaId as string | undefined) ?? null,
    proposer: event.args.creator ? String(event.args.creator).toLowerCase() : null,
    blockNumber: BigInt(event.block.number),
    txHash: String(event.transaction.hash),
  });

  await upsertValuableActionProjection({
    context,
    communityId: resolved.communityId,
    actionId,
    next,
    event,
  });
});

ponder.on("ValuableActionRegistry:ValuableActionUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ValuableActionRegistry");
  if (!resolved) return;

  const actionId = Number(event.args.id);
  const id = buildValuableActionId(resolved.communityId, actionId);
  const current = asValuableActionProjection(await findRow(context.db, valuableActions, id));
  const va = event.args.valuableAction as any;
  const next = reduceValuableActionLifecycle(current, {
    kind: "updated",
    communityId: resolved.communityId,
    actionId,
    titleTemplate: (va?.titleTemplate as string | undefined) ?? null,
    evidenceSpecCid: (va?.evidenceSpecCID as string | undefined) ?? null,
    metadataSchemaId: (va?.metadataSchemaId as string | undefined) ?? null,
    blockNumber: BigInt(event.block.number),
    txHash: String(event.transaction.hash),
  });

  await upsertValuableActionProjection({
    context,
    communityId: resolved.communityId,
    actionId,
    next,
    event,
  });
});

ponder.on("ValuableActionRegistry:ValuableActionActivated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ValuableActionRegistry");
  if (!resolved) return;

  const actionId = Number(event.args.id);
  const id = buildValuableActionId(resolved.communityId, actionId);
  const current = asValuableActionProjection(await findRow(context.db, valuableActions, id));
  const next = reduceValuableActionLifecycle(current, {
    kind: "activated",
    communityId: resolved.communityId,
    actionId,
    blockNumber: BigInt(event.block.number),
    txHash: String(event.transaction.hash),
  });

  await upsertValuableActionProjection({
    context,
    communityId: resolved.communityId,
    actionId,
    next,
    event,
  });
});

ponder.on("ValuableActionRegistry:ValuableActionPendingCancelled", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ValuableActionRegistry");
  if (!resolved) return;

  const actionId = Number(event.args.id);
  const id = buildValuableActionId(resolved.communityId, actionId);
  const current = asValuableActionProjection(await findRow(context.db, valuableActions, id));
  const next = reduceValuableActionLifecycle(current, {
    kind: "cancelled",
    communityId: resolved.communityId,
    actionId,
    blockNumber: BigInt(event.block.number),
    txHash: String(event.transaction.hash),
  });

  await upsertValuableActionProjection({
    context,
    communityId: resolved.communityId,
    actionId,
    next,
    event,
  });
});

ponder.on("ValuableActionRegistry:ValuableActionPendingRejected", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ValuableActionRegistry");
  if (!resolved) return;

  const actionId = Number(event.args.id);
  const id = buildValuableActionId(resolved.communityId, actionId);
  const current = asValuableActionProjection(await findRow(context.db, valuableActions, id));
  const next = reduceValuableActionLifecycle(current, {
    kind: "rejected",
    communityId: resolved.communityId,
    actionId,
    blockNumber: BigInt(event.block.number),
    txHash: String(event.transaction.hash),
  });

  await upsertValuableActionProjection({
    context,
    communityId: resolved.communityId,
    actionId,
    next,
    event,
  });
});

ponder.on("ValuableActionRegistry:ValuableActionDeactivated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "ValuableActionRegistry");
  if (!resolved) return;

  const actionId = Number(event.args.id);
  const id = buildValuableActionId(resolved.communityId, actionId);
  const current = asValuableActionProjection(await findRow(context.db, valuableActions, id));
  const next = reduceValuableActionLifecycle(current, {
    kind: "deactivated",
    communityId: resolved.communityId,
    actionId,
    blockNumber: BigInt(event.block.number),
    txHash: String(event.transaction.hash),
  });

  await upsertValuableActionProjection({
    context,
    communityId: resolved.communityId,
    actionId,
    next,
    event,
  });
});
