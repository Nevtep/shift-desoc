import { and, desc, eq } from "@ponder/core";
import { ponder } from "@/generated";
import { BaseError, parseAbi } from "viem";

import { workOfferDisputes, workOfferEvents, workOffers } from "../../ponder.schema";
import { communitiesOfModule } from "../discovery/module-communities";
import { moduleKeys } from "../discovery/module-keys";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";
import { findRow } from "../store/find-row";
import {
  addressOrNull,
  buildOfferDisputeId,
  buildOfferId,
  closedForWorker,
  closingLabel,
  parseAddress,
  parseOfferFilters,
  parseOfferId,
  parseRefusals,
  storableText,
  withoutRefusal,
  withRefusal,
  type Refusal,
} from "./offers";

// Work offers (SHI-337). `status` is what the events say: a passed deadline emits nothing, so the timestamps are served
// and the reader decides what is possible now. The community is settled when an offer is published; every later event
// finds its offer by the module that emitted it, so a replaced module still finishes its offers.

const offersAbi = parseAbi([
  "struct Terms { address funder; bool fromTreasury; uint256 actionTypeId; address currency; uint256 amount; uint32 deliveryPeriod; uint32 reviewPeriod; address engagements; address arbitrator; bytes arbitratorExtraData; string descriptionURI; }",
  "struct Offer { Terms terms; uint8 status; address chosenWorker; address worker; uint64 deadline; uint256 engagementsBefore; uint256 engagementId; bool approved; uint64 reviewEnds; uint64 disputedAt; uint256 disputeId; }",
  "function getOffer(uint256 offerId) view returns (Offer)",
  "function communityId() view returns (uint256)",
]);

type OfferRow = typeof workOffers.$inferSelect;
type EventRow = typeof workOfferEvents.$inferInsert;

const at = (event: any) => toDate(BigInt(event.block.timestamp));
const emitterOf = (event: any) => String(event.log.address).toLowerCase();
const historyId = (event: any) => `${event.transaction.hash}:${event.log.logIndex}`;

/**
 * Reads the module at the event's block. Null when the contract itself refuses to answer (any address can be registered
 * as a module, and it must not stop the indexer); a node failure is thrown, so Ponder retries.
 */
const readModule = async (context: any, address: string, functionName: "getOffer" | "communityId", args: readonly bigint[] = []) => {
  try {
    return await context.client.readContract({ abi: offersAbi, address, functionName, args });
  } catch (error) {
    const answered = ["ContractFunctionRevertedError", "ContractFunctionZeroDataError"];
    if (error instanceof BaseError && error.walk((cause) => answered.includes((cause as Error).name))) return null;
    throw error;
  }
};

/**
 * The community of a module that publishes an offer. Any community admin can register any address, so when several did,
 * the contract says which one it serves; if it does not answer, the first to register it.
 */
const communityOfPublisher = async (context: any, event: any): Promise<number | null> => {
  const candidates = await communitiesOfModule(context.db, emitterOf(event), BigInt(event.block.number), moduleKeys.WORK_OFFERS);
  if (candidates.length === 0) await resolveOrAlert(context, event, "WorkOffers"); // leaves the alert
  if (candidates.length <= 1) return candidates[0] ?? null;
  const own = await readModule(context, emitterOf(event), "communityId");
  return own === null ? candidates[0]! : (candidates.find((communityId) => BigInt(communityId) === own) ?? null);
};

const recordHistory = (context: any, event: any, offer: Pick<OfferRow, "id" | "communityId" | "moduleAddress" | "offerId">, entry: Pick<EventRow, "kind" | "status" | "by"> & Partial<EventRow>) =>
  context.db
    .insert(workOfferEvents)
    .values({
      ...entry,
      id: historyId(event),
      offerKey: offer.id,
      communityId: offer.communityId,
      moduleAddress: offer.moduleAddress,
      offerId: offer.offerId,
      txHash: String(event.transaction.hash),
      blockNumber: BigInt(event.block.number),
      logIndex: Number(event.log.logIndex),
      at: at(event),
    })
    .onConflictDoNothing();

type Change = {
  set?: Partial<OfferRow>;
  entry: Pick<EventRow, "kind" | "by"> & Partial<EventRow>;
};

/** Applies an event to its offer and to the history, once: an event already in the history changes nothing. */
const project = async (context: any, event: any, offerId: unknown, change: (offer: OfferRow) => Change | Promise<Change>) => {
  const id = buildOfferId(emitterOf(event), BigInt(offerId as bigint));
  const offer: OfferRow | null = await findRow(context.db, workOffers, id);
  if (!offer || (await findRow(context.db, workOfferEvents, historyId(event)))) return;
  const { set = {}, entry } = await change(offer);
  await context.db.update(workOffers, { id }).set({ ...set, updatedAtBlock: BigInt(event.block.number), updatedAt: at(event) });
  await recordHistory(context, event, offer, { worker: offer.worker, status: set.status ?? offer.status, ...entry });
};

ponder.on("WorkOffers:OfferPublished", async ({ event, context }) => {
  const communityId = await communityOfPublisher(context, event);
  if (!communityId) return;
  const moduleAddress = emitterOf(event);
  const offerId = BigInt(event.args.offerId);
  const { terms } = event.args;
  const offer = { id: buildOfferId(moduleAddress, offerId), communityId, moduleAddress, offerId };
  const funder = String(terms.funder).toLowerCase();
  await context.db
    .insert(workOffers)
    .values({
      ...offer,
      status: "OPEN",
      funder,
      fromTreasury: Boolean(terms.fromTreasury),
      actionTypeId: BigInt(terms.actionTypeId),
      currency: String(terms.currency).toLowerCase(),
      amount: BigInt(terms.amount),
      deliveryPeriod: BigInt(terms.deliveryPeriod),
      reviewPeriod: BigInt(terms.reviewPeriod),
      engagementsAddress: String(terms.engagements).toLowerCase(),
      arbitrator: String(terms.arbitrator).toLowerCase(),
      arbitratorExtraData: String(terms.arbitratorExtraData),
      descriptionUri: storableText(terms.descriptionURI),
      chosenWorker: addressOrNull(event.args.chosenWorker),
      worker: null,
      deadline: null,
      engagementsBefore: null,
      engagementId: null,
      juryApproved: null,
      reviewEnds: null,
      disputeId: null,
      disputedBy: null,
      disputedAt: null,
      ruling: null,
      ruledForWorker: null,
      closedHow: null,
      closedBy: null,
      paidTo: null,
      paidAmount: null,
      closedTxHash: null,
      closedAt: null,
      cannotTakeAgain: "[]",
      publishedTxHash: String(event.transaction.hash),
      publishedAtBlock: BigInt(event.block.number),
      publishedAt: at(event),
      updatedAtBlock: BigInt(event.block.number),
      updatedAt: at(event),
    })
    .onConflictDoNothing();
  await recordHistory(context, event, offer, {
    kind: "published",
    status: "OPEN",
    by: funder,
    worker: null,
    amount: BigInt(terms.amount),
    uri: storableText(terms.descriptionURI),
  });
});

ponder.on("WorkOffers:WorkerChosen", ({ event, context }) =>
  project(context, event, event.args.offerId, (offer) => {
    const worker = addressOrNull(event.args.worker);
    return {
      set: { chosenWorker: worker, cannotTakeAgain: worker ? withoutRefusal(offer.cannotTakeAgain, worker) : offer.cannotTakeAgain },
      entry: { kind: "worker_chosen", by: String(event.args.by).toLowerCase(), worker },
    };
  })
);

ponder.on("WorkOffers:OfferTaken", ({ event, context }) =>
  project(context, event, event.args.offerId, async (offer) => {
    const worker = String(event.args.worker).toLowerCase();
    const deadline = BigInt(event.args.deadline);
    // Only an engagement above this id can be delivered, and no event carries it. The read sees the end of the block:
    // if the task changed hands in it, the number belongs to someone else.
    const onchain = await readModule(context, offer.moduleAddress, "getOffer", [offer.offerId]);
    const engagementsBefore = onchain && String(onchain.worker).toLowerCase() === worker ? BigInt(onchain.engagementsBefore) : null;
    return { set: { status: "TAKEN", worker, deadline, engagementsBefore }, entry: { kind: "taken", by: worker, worker, deadline } };
  })
);

/** Open again. What the contract clears is cleared here too; the history keeps it. */
const reopened = (offer: OfferRow, event: any, reason: Refusal["reason"]): Partial<OfferRow> => ({
  status: "OPEN",
  worker: null,
  deadline: null,
  engagementsBefore: null,
  engagementId: null,
  juryApproved: null,
  reviewEnds: null,
  cannotTakeAgain: withRefusal(offer.cannotTakeAgain, {
    account: String(event.args.worker).toLowerCase(),
    reason,
    at: at(event).toISOString(),
  }),
});

ponder.on("WorkOffers:OfferGivenBack", ({ event, context }) =>
  project(context, event, event.args.offerId, (offer) => ({
    set: reopened(offer, event, "GAVE_BACK"),
    entry: { kind: "given_back", by: String(event.args.worker).toLowerCase() },
  }))
);

ponder.on("WorkOffers:OfferReopened", ({ event, context }) =>
  project(context, event, event.args.offerId, (offer) => ({
    set: reopened(offer, event, offer.status === "REJECTED" ? "REJECTED" : "MISSED_DEADLINE"),
    entry: { kind: "reopened", by: String(event.args.by).toLowerCase() },
  }))
);

ponder.on("WorkOffers:OfferDelivered", ({ event, context }) =>
  project(context, event, event.args.offerId, () => {
    const engagementId = BigInt(event.args.engagementId);
    return {
      set: { status: "DELIVERED", engagementId },
      entry: { kind: "delivered", by: String(event.args.worker).toLowerCase(), engagementId },
    };
  })
);

ponder.on("WorkOffers:ReviewStarted", ({ event, context }) =>
  project(context, event, event.args.offerId, (offer) => {
    const approved = Boolean(event.args.approved);
    const reviewEnds = BigInt(event.args.reviewEnds);
    return {
      set: { status: approved ? "REVIEW" : "REJECTED", juryApproved: approved, reviewEnds },
      entry: { kind: "review_started", by: String(event.args.by).toLowerCase(), approved, deadline: reviewEnds, engagementId: offer.engagementId },
    };
  })
);

ponder.on("WorkOffers:OfferDisputed", ({ event, context }) =>
  project(context, event, event.args.offerId, async (offer) => {
    const disputeId = BigInt(event.args.disputeId);
    const by = String(event.args.by).toLowerCase();
    await context.db
      .insert(workOfferDisputes)
      .values({ id: buildOfferDisputeId(offer.moduleAddress, offer.arbitrator, disputeId), offerId: offer.offerId })
      .onConflictDoNothing();
    return {
      set: { status: "DISPUTED", disputeId, disputedBy: by, disputedAt: BigInt(event.block.timestamp) },
      entry: { kind: "disputed", by, disputeId },
    };
  })
);

ponder.on("WorkOffers:Evidence", ({ event, context }) =>
  project(context, event, event.args._evidenceGroupID, (offer) => ({
    entry: { kind: "evidence", by: String(event.args._party).toLowerCase(), disputeId: offer.disputeId, uri: storableText(event.args._evidence) },
  }))
);

// The arbitrator's raw answer (0 = refused to rule) names only the dispute; `OfferRuled` follows with its effect.
ponder.on("WorkOffers:Ruling", async ({ event, context }) => {
  const dispute = await findRow(
    context.db,
    workOfferDisputes,
    buildOfferDisputeId(emitterOf(event), String(event.args._arbitrator), BigInt(event.args._disputeID))
  );
  if (!dispute) return;
  await context.db.update(workOffers, { id: buildOfferId(emitterOf(event), dispute.offerId) }).set({ ruling: BigInt(event.args._ruling) });
});

ponder.on("WorkOffers:OfferRuled", ({ event, context }) =>
  project(context, event, event.args.offerId, (offer) => {
    const forWorker = Boolean(event.args.forWorker);
    return {
      set: { status: forWorker ? "RULED_WORKER" : "RULED_FUNDER", ruledForWorker: forWorker },
      entry: { kind: "ruled", by: offer.arbitrator, disputeId: BigInt(event.args.disputeId), ruling: offer.ruling, forWorker },
    };
  })
);

ponder.on("WorkOffers:OfferClosed", ({ event, context }) =>
  project(context, event, event.args.offerId, (offer) => {
    const closedHow = closingLabel(Number(event.args.how));
    const closedBy = String(event.args.by).toLowerCase();
    const paidTo = String(event.args.to).toLowerCase();
    const paidAmount = BigInt(event.args.amount);
    const forWorker = closedForWorker(closedHow, offer);
    return {
      set: {
        status: forWorker ? "PAID" : "REFUNDED",
        closedHow,
        closedBy,
        paidTo,
        paidAmount,
        closedTxHash: String(event.transaction.hash),
        closedAt: at(event),
      },
      entry: { kind: "closed", by: closedBy, closedHow, forWorker, paidTo, amount: paidAmount },
    };
  })
);

const toResponse = (offer: OfferRow) => ({ ...offer, cannotTakeAgain: parseRefusals(offer.cannotTakeAgain) });

ponder.get("/communities/:communityId/work-offers", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const parsed = parseOfferFilters({ status: c.req.query("status"), funder: c.req.query("funder"), worker: c.req.query("worker") });
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const { status, funder, worker } = parsed.filters;
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const conditions = [eq(workOffers.communityId, communityId)];
  if (status) conditions.push(eq(workOffers.status, status));
  if (funder) conditions.push(eq(workOffers.funder, funder));
  if (worker) conditions.push(eq(workOffers.worker, worker));
  const rows = await c.db
    .select()
    .from(workOffers)
    .where(and(...conditions))
    .orderBy(desc(workOffers.publishedAtBlock), desc(workOffers.offerId), desc(workOffers.id))
    .limit(limit)
    .offset(offset);
  return c.json(serialize({ communityId, offers: rows.map(toResponse) }));
});

// `limit` and `offset` page the history.
ponder.get("/communities/:communityId/work-offers/:moduleAddress/:offerId", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const moduleAddress = parseAddress(c.req.param("moduleAddress"));
  if (!moduleAddress) return c.json({ error: "invalid module address" }, 400);
  const offerId = parseOfferId(c.req.param("offerId"));
  if (offerId === null) return c.json({ error: "invalid offer id" }, 400);
  const id = buildOfferId(moduleAddress, offerId);
  const [offer] = await c.db
    .select()
    .from(workOffers)
    .where(and(eq(workOffers.id, id), eq(workOffers.communityId, communityId)))
    .limit(1);
  if (!offer) return c.json({ error: "not found" }, 404);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const history = await c.db
    .select()
    .from(workOfferEvents)
    .where(eq(workOfferEvents.offerKey, id))
    .orderBy(desc(workOfferEvents.blockNumber), desc(workOfferEvents.logIndex))
    .limit(limit)
    .offset(offset);
  return c.json(serialize({ communityId, offer: toResponse(offer), history }));
});

// One at most per module: a person can still hold a task of a replaced module next to one of the current module.
ponder.get("/communities/:communityId/work-tasks/:account", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const account = parseAddress(c.req.param("account"));
  if (!account) return c.json({ error: "invalid account address" }, 400);
  const rows = await c.db
    .select()
    .from(workOffers)
    .where(and(eq(workOffers.communityId, communityId), eq(workOffers.worker, account), eq(workOffers.status, "TAKEN")))
    .orderBy(desc(workOffers.publishedAtBlock));
  return c.json(serialize({ communityId, account, tasks: rows.map(toResponse) }));
});
