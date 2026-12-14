import { desc, eq } from "@ponder/core";
import { ponder } from "@/generated";

import { housingReservations, housingUnits } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";
import { nextReservationStatus, summarizeHousing, type ReservationStatus } from "./housing";

const key = (communityId: number, id: bigint) => `${communityId}:${id}`;

ponder.on("HousingManager:UnitCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "HousingManager");
  if (!resolved) return;
  const unitId = BigInt(event.args.unitId);
  await context.db
    .insert(housingUnits)
    .values({
      id: key(resolved.communityId, unitId),
      communityId: resolved.communityId,
      unitId,
      owner: String(event.args.owner).toLowerCase(),
      basePrice: BigInt(event.args.basePrice),
      active: true,
      stakedBacking: 0n,
      updatedAt: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
});

ponder.on("HousingManager:UnitUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "HousingManager");
  if (!resolved) return;
  const price = BigInt(event.args.basePrice);
  await context.db.update(housingUnits, { id: key(resolved.communityId, BigInt(event.args.unitId)) }).set({
    active: Boolean(event.args.active),
    ...(price > 0n ? { basePrice: price } : {}),
    updatedAt: toDate(BigInt(event.block.timestamp)),
  });
});

ponder.on("HousingManager:UnitStaked", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "HousingManager");
  if (!resolved) return;
  await context.db.update(housingUnits, { id: key(resolved.communityId, BigInt(event.args.unitId)) }).set({
    stakedBacking: BigInt(event.args.totalStaked),
    updatedAt: toDate(BigInt(event.block.timestamp)),
  });
});

ponder.on("HousingManager:UnitUnstaked", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "HousingManager");
  if (!resolved) return;
  await context.db.update(housingUnits, { id: key(resolved.communityId, BigInt(event.args.unitId)) }).set({
    stakedBacking: BigInt(event.args.totalStaked),
    updatedAt: toDate(BigInt(event.block.timestamp)),
  });
});

ponder.on("HousingManager:ReservationCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "HousingManager");
  if (!resolved) return;
  const reservationId = BigInt(event.args.reservationId);
  await context.db
    .insert(housingReservations)
    .values({
      id: key(resolved.communityId, reservationId),
      communityId: resolved.communityId,
      reservationId,
      unitId: BigInt(event.args.unitId),
      orderId: BigInt(event.args.orderId),
      guest: String(event.args.guest).toLowerCase(),
      checkInDate: BigInt(event.args.checkInDate),
      checkOutDate: BigInt(event.args.checkOutDate),
      status: "pending",
      updatedAt: toDate(BigInt(event.block.timestamp)),
    })
    .onConflictDoNothing();
});

type ReservationDb = {
  update: (table: typeof housingReservations, key: { id: string }) => { set: (values: { status: ReservationStatus; updatedAt: Date }) => Promise<unknown> };
};

async function setReservationStatus(context: { db: unknown }, communityId: number, reservationId: bigint, status: ReservationStatus, timestamp: bigint) {
  await (context.db as ReservationDb).update(housingReservations, { id: key(communityId, reservationId) }).set({ status, updatedAt: toDate(timestamp) });
}

ponder.on("HousingManager:CheckedIn", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "HousingManager");
  if (resolved) await setReservationStatus(context, resolved.communityId, BigInt(event.args.reservationId), "checked_in", BigInt(event.block.timestamp));
});
ponder.on("HousingManager:CheckedOut", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "HousingManager");
  if (resolved) await setReservationStatus(context, resolved.communityId, BigInt(event.args.reservationId), "checked_out", BigInt(event.block.timestamp));
});
ponder.on("HousingManager:ReservationCancelled", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "HousingManager");
  if (resolved) await setReservationStatus(context, resolved.communityId, BigInt(event.args.reservationId), "cancelled", BigInt(event.block.timestamp));
});
ponder.on("HousingManager:ReservationRefunded", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "HousingManager");
  if (!resolved) return;
  const reservationId = BigInt(event.args.reservationId);
  // A cancellation emits ReservationCancelled and then ReservationRefunded: keep the cancelled state.
  const current = await context.db.find(housingReservations, { id: key(resolved.communityId, reservationId) });
  const status = nextReservationStatus(current?.status as ReservationStatus | undefined, "refunded");
  await setReservationStatus(context, resolved.communityId, reservationId, status, BigInt(event.block.timestamp));
});

ponder.get("/communities/:communityId/housing", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const guest = c.req.query("guest")?.toLowerCase();
  const [units, allReservations] = await Promise.all([
    c.db.select().from(housingUnits).where(eq(housingUnits.communityId, communityId)).orderBy(desc(housingUnits.unitId)),
    c.db.select().from(housingReservations).where(eq(housingReservations.communityId, communityId)).orderBy(desc(housingReservations.reservationId)),
  ]);
  const reservations = guest ? allReservations.filter((r) => r.guest === guest) : allReservations;
  const summary = summarizeHousing(units, allReservations.map((r) => ({ status: r.status as ReservationStatus })));
  return c.json(serialize({ communityId, summary, units, reservations: reservations.slice(offset, offset + limit) }));
});
