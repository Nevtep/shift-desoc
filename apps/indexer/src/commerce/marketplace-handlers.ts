import { desc, eq } from "@ponder/core";
import { ponder } from "@/generated";
import { parseAbi } from "viem";

import { investorObjectionWindows, investorObjections, marketplaceConfig, marketplaceCurrencies, marketplaceOrders } from "../../ponder.schema";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";
import { buildObjectionWindowId, isBlocked, owedCohorts, recordInvestorApprovalContract } from "../economy/investor-approval-handlers";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { findRow } from "../store/find-row";
import { summarizeOrders, type OrderStatus } from "./marketplace";

const orderKey = (communityId: number, orderId: bigint) => `${communityId}:${orderId}`;
const currencyKey = (communityId: number, currency: string) => `${communityId}:${currency.toLowerCase()}`;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

const marketplaceAbi = parseAbi([
  "function usdc() view returns (address)",
  "struct Order { uint256 orderId; uint256 offerId; address buyer; uint64 createdAt; uint8 status; uint16 refundedBps; uint64 fulfilledAt; address deliveredBy; uint64 deliverBy; uint256 amount; uint256 resourceId; address heldBy; uint32 claimWindow; uint64 startsAt; uint64 endsAt; address currency; }",
  "function getOrder(uint256 orderId) view returns (Order)",
]);

const usdcCache = new Map<string, string>();

/** The investment currency of a Marketplace: immutable, so read once per address. A failed read is retried by Ponder. */
const readInvestmentCurrency = async (context: any, marketplace: string): Promise<string> => {
  const key = `${context.network?.chainId ?? 0}:${marketplace.toLowerCase()}`;
  const hit = usdcCache.get(key);
  if (hit) return hit;
  const usdc = String(await context.client.readContract({ abi: marketplaceAbi, address: marketplace, functionName: "usdc" })).toLowerCase();
  usdcCache.set(key, usdc);
  return usdc;
};

/** Test seam: the cache is process-wide. */
export const clearInvestmentCurrencyCache = () => usdcCache.clear();

const saveConfig = async (context: any, event: any, communityId: number, patch: Record<string, string>) => {
  const marketplace = String(event.log.address).toLowerCase();
  const values = { marketplace, investmentCurrency: await readInvestmentCurrency(context, marketplace), ...patch, updatedAt: toDate(BigInt(event.block.timestamp)) };
  await context.db.insert(marketplaceConfig).values({ communityId, ...values }).onConflictDoUpdate(values);
};

ponder.on("Marketplace:OrderCreated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  const orderId = BigInt(event.args.orderId);
  const marketplace = String(event.log.address);
  // The order captures its currency from the offer in the same transaction; an empty one is the investment currency.
  const order = (await context.client.readContract({ abi: marketplaceAbi, address: marketplace, functionName: "getOrder", args: [orderId] })) as {
    currency: string;
  };
  const paidIn = String(order.currency).toLowerCase();
  const currency = paidIn === ZERO_ADDRESS ? await readInvestmentCurrency(context, marketplace) : paidIn;
  await context.db
    .insert(marketplaceOrders)
    .values({
      id: orderKey(resolved.communityId, orderId),
      communityId: resolved.communityId,
      orderId,
      offerId: BigInt(event.args.offerId),
      buyer: String(event.args.buyer).toLowerCase(),
      amount: BigInt(event.args.amount),
      currency,
      status: "escrowed",
      deliverBy: BigInt(event.args.deliverBy),
      createdAt: toDate(BigInt(event.block.timestamp)),
      txHash: String(event.transaction.hash),
    })
    .onConflictDoNothing();
});

async function setStatus(
  context: Parameters<Parameters<typeof ponder.on>[1]>[0]["context"],
  communityId: number,
  orderId: bigint,
  patch: Record<string, unknown>,
) {
  await context.db.update(marketplaceOrders, { id: orderKey(communityId, orderId) }).set(patch as never);
}

ponder.on("Marketplace:OrderFulfilled", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  await setStatus(context, resolved.communityId, BigInt(event.args.orderId), {
    status: "fulfilled",
    deliveredBy: String(event.args.deliveredBy).toLowerCase(),
    fulfilledAt: toDate(BigInt(event.args.fulfilledAt)),
  });
});

// A buyer claim holds the order until the claim closes (CommerceDisputes).
ponder.on("Marketplace:OrderHeld", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  await setStatus(context, resolved.communityId, BigInt(event.args.orderId), { status: "disputed" });
});

ponder.on("Marketplace:OrderSettled", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  await setStatus(context, resolved.communityId, BigInt(event.args.orderId), { status: "settled", settledAt: toDate(BigInt(event.block.timestamp)) });
});

ponder.on("Marketplace:OrderRefunded", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  await setStatus(context, resolved.communityId, BigInt(event.args.orderId), { status: "refunded", settledAt: toDate(BigInt(event.block.timestamp)) });
});

ponder.on("Marketplace:OrderCancelled", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  await setStatus(context, resolved.communityId, BigInt(event.args.orderId), {
    status: "cancelled",
    refundAmount: BigInt(event.args.refundAmount),
    routedAmount: BigInt(event.args.routedAmount),
    settledAt: toDate(BigInt(event.block.timestamp)),
  });
});

// --- currencies (SHI-331) --------------------------------------------------------------

const setCurrency = async (event: any, context: any, status: "pending" | "accepted" | "removed" | "rejected", extra: Record<string, unknown> = {}) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  const currency = String(event.args.currency).toLowerCase();
  const values = { status, ...extra, updatedAt: toDate(BigInt(event.block.timestamp)) };
  await context.db
    .insert(marketplaceCurrencies)
    .values({ id: currencyKey(resolved.communityId, currency), communityId: resolved.communityId, currency, ...values })
    .onConflictDoUpdate(values);
};

// With investors owed the currency waits for their objection window (opened just before, in the same transaction).
ponder.on("Marketplace:CurrencyProposed", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  const key = String(event.args.objectionKey).toLowerCase();
  const window = await findRow(context.db, investorObjectionWindows, buildObjectionWindowId(resolved.communityId, key));
  await setCurrency(event, context, "pending", { objectionKey: key, objectionEndsAt: window?.endsAt ?? null });
});
ponder.on("Marketplace:CurrencyAccepted", ({ event, context }) => setCurrency(event, context, "accepted"));
ponder.on("Marketplace:CurrencyRemoved", ({ event, context }) => setCurrency(event, context, "removed"));
ponder.on("Marketplace:CurrencyRejected", ({ event, context }) => setCurrency(event, context, "rejected"));

ponder.on("Marketplace:RevenueRouterUpdated", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  await saveConfig(context, event, resolved.communityId, { revenueRouter: String(event.args.newRouter).toLowerCase() });
});

ponder.on("Marketplace:InvestorApprovalSet", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "Marketplace");
  if (!resolved) return;
  const address = String(event.args.investorApproval).toLowerCase();
  if (!(await recordInvestorApprovalContract(context, resolved.communityId, address))) return;
  await saveConfig(context, event, resolved.communityId, { investorApproval: address });
});

/**
 * Accepted currencies: the investment currency is always accepted and is the only one cohorts earn from. A pending
 * currency shows its objection window and whether a majority of any owed cohort objected (`blocked`).
 */
ponder.get("/communities/:communityId/marketplace/currencies", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const [config, rows, objections, owed] = await Promise.all([
    c.db.select().from(marketplaceConfig).where(eq(marketplaceConfig.communityId, communityId)).limit(1),
    c.db.select().from(marketplaceCurrencies).where(eq(marketplaceCurrencies.communityId, communityId)),
    c.db.select().from(investorObjections).where(eq(investorObjections.communityId, communityId)),
    owedCohorts(c.db, communityId),
  ]);
  const currencies = rows.map((row) => ({
    ...row,
    blocked: row.status === "pending" && row.objectionKey ? isBlocked(owed, objections.filter((o) => o.key === row.objectionKey)) : false,
  }));
  return c.json(
    serialize({
      communityId,
      investmentCurrency: config[0]?.investmentCurrency ?? null,
      accepted: [config[0]?.investmentCurrency, ...rows.filter((r) => r.status === "accepted").map((r) => r.currency)].filter(Boolean),
      currencies,
    })
  );
});

ponder.get("/communities/:communityId/marketplace/orders", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const account = c.req.query("account")?.toLowerCase();
  const all = await c.db.select().from(marketplaceOrders).where(eq(marketplaceOrders.communityId, communityId)).orderBy(desc(marketplaceOrders.createdAt));
  const mine = account ? all.filter((o) => o.buyer === account) : all;
  const summary = summarizeOrders(all.map((o) => ({ status: o.status as OrderStatus, amount: o.amount, refundAmount: o.refundAmount, routedAmount: o.routedAmount })));
  // Refundable orders are old by nature, so they are listed whole and not only when they fall in the page
  const now = BigInt(Math.floor(Date.now() / 1000));
  const overdue = mine.filter((o) => o.status === "escrowed" && o.deliverBy !== null && o.deliverBy > 0n && o.deliverBy < now);
  return c.json(serialize({ communityId, summary, orders: mine.slice(offset, offset + limit), overdue }));
});
