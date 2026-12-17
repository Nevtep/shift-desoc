import { and, desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { engagementVerificationEvents } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";

export type VerificationEventKind = "credit_claimed" | "action_set" | "finalized" | "fraud_outcome" | "reward_skipped" | "revocation_effects";

type Parts = {
  engagementId?: bigint;
  account?: string;
  actionId?: bigint;
  tokenId?: bigint;
  amount?: bigint;
  flag?: boolean;
  status?: number;
  detail?: unknown;
};

const record = async (context: any, event: any, kind: VerificationEventKind, parts: Parts) => {
  const resolved = await resolveOrAlert(context, event, "Engagements");
  if (!resolved) return;
  await context.db
    .insert(engagementVerificationEvents)
    .values({
      id: `${event.transaction.hash}:${event.log.logIndex}`,
      communityId: resolved.communityId,
      kind,
      engagementId: parts.engagementId ?? null,
      account: parts.account ? parts.account.toLowerCase() : null,
      actionId: parts.actionId ?? null,
      tokenId: parts.tokenId ?? null,
      amount: parts.amount ?? null,
      flag: parts.flag ?? null,
      status: parts.status ?? null,
      detail: parts.detail === undefined ? null : JSON.stringify(parts.detail),
      txHash: String(event.transaction.hash),
      at: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
};

// A juror's verification credit SBT (SHI-297): verifying is a paid valuable action defined by governance.
ponder.on("Engagements:VerificationCreditClaimed", ({ event, context }) =>
  record(context, event, "credit_claimed", {
    engagementId: BigInt(event.args.engagementId),
    account: String(event.args.juror),
    actionId: BigInt(event.args.actionId),
    tokenId: BigInt(event.args.sbtTokenId),
  })
);

ponder.on("Engagements:VerificationActionSet", ({ event, context }) =>
  record(context, event, "action_set", {
    actionId: BigInt(event.args.newActionId),
    detail: { oldActionId: String(event.args.oldActionId) },
  })
);

ponder.on("Engagements:VerificationFinalized", ({ event, context }) =>
  record(context, event, "finalized", { engagementId: BigInt(event.args.engagementId), status: Number(event.args.finalStatus) })
);

// Outcome of a fraud report (SHI-298): `success` says whether the offenders were sanctioned.
ponder.on("Engagements:FraudReportOutcome", ({ event, context }) =>
  record(context, event, "fraud_outcome", {
    engagementId: BigInt(event.args.engagementId),
    flag: Boolean(event.args.success),
    detail: {
      offenders: (event.args.offenders as readonly string[]).map((o) => o.toLowerCase()),
      evidenceCid: String(event.args.evidenceCID),
    },
  })
);

ponder.on("Engagements:MembershipRewardSkipped", ({ event, context }) =>
  record(context, event, "reward_skipped", {
    engagementId: BigInt(event.args.engagementId),
    account: String(event.args.participant),
    amount: BigInt(event.args.amount),
  })
);

// The exact SBT a revocation closes (SHI-325): several can be minted in one transaction, so the tx does not identify it.
ponder.on("Engagements:EngagementRevocationEffects", ({ event, context }) =>
  record(context, event, "revocation_effects", {
    engagementId: BigInt(event.args.engagementId),
    account: String(event.args.participant),
    tokenId: BigInt(event.args.sbtTokenId),
    amount: BigInt(event.args.membershipRewardIssued),
    flag: Boolean(event.args.sbtClosed),
  })
);

ponder.get("/communities/:communityId/verification-events", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const kind = c.req.query("kind");
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const where = kind
    ? and(eq(engagementVerificationEvents.communityId, communityId), eq(engagementVerificationEvents.kind, kind))
    : eq(engagementVerificationEvents.communityId, communityId);
  const rows = await c.db.select().from(engagementVerificationEvents).where(where).orderBy(desc(engagementVerificationEvents.at)).limit(limit).offset(offset);
  return c.json(serialize({ communityId, items: rows, nextOffset: offset + rows.length }));
});
