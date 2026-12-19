import { formatUnits } from "viem";

/** IStoreCatalog.StockType order: the index is the on-chain enum value. */
export const STOCK_TYPES = ["counted", "unlimited", "provider"] as const;
export type StockTypeName = (typeof STOCK_TYPES)[number];

export type StoreOfferDto = {
  id: string;
  offerId: string;
  /** Position role (bytes32) that delivers the offer. */
  deliveryRole: string;
  stockType: number;
  provider: string;
  productId: string;
  /** ProjectFactory project the sales count for ("0" = none). */
  projectId: string;
  /** Price currency; the zero address is the investment currency. */
  currency: string;
  active: boolean;
  basePrice: string | null;
  stock: string | null;
  createdAtBlock: string;
};

export type StoreOffersResponse = { communityId: number; offers: StoreOfferDto[] };

export type OrderStatus = "escrowed" | "fulfilled" | "disputed" | "settled" | "refunded" | "cancelled";

export type StoreOrderDto = {
  id: string;
  orderId: string;
  offerId: string;
  buyer: string;
  amount: string;
  /** Currency the buyer paid in. */
  currency: string | null;
  status: OrderStatus;
  deliverBy: string | null;
  deliveredBy: string | null;
  refundAmount: string | null;
  routedAmount: string | null;
  createdAt: string;
  fulfilledAt: string | null;
  settledAt: string | null;
};

export type StoreOrdersResponse = {
  communityId: number;
  summary: {
    counts: Record<OrderStatus, number>;
    settledVolume: string;
    refundedVolume: string;
    openEscrow: string;
  };
  orders: StoreOrderDto[];
  /** Every undelivered order past its delivery deadline, whatever the page. */
  overdue: StoreOrderDto[];
};

export type ClaimStatus = "open" | "offered" | "at_jury" | "closed";

export type ClaimDto = {
  id: string;
  orderId: string;
  buyer: string;
  amount: string;
  evidenceUri: string;
  status: ClaimStatus;
  offer: string | null;
  representative: string | null;
  answerBy: string | null;
  /** ClaimEnd: 0 accepted, 1 offer accepted, 2 community silent, 3 buyer silent, 4 jury. */
  closedHow: number | null;
  closedRefund: string | null;
  openedAt: string;
  updatedAt: string;
};

export type ClaimsResponse = { communityId: number; claims: ClaimDto[] };

export type SanctionDto = {
  id: string;
  positionTokenId: string;
  suspended: boolean;
  by: string | null;
  reason: string | null;
  updatedAt: string;
};

export type SbtRequirementDto = {
  id: string;
  target: string;
  selector: string;
  kind: number;
  requirementId: string;
  updatedAt: string;
};

export type SbtRequirementsResponse = { communityId: number; requirements: SbtRequirementDto[] };

export type SanctionsResponse = { communityId: number; sanctions: SanctionDto[] };

export const ZERO_ROLE = `0x${"0".repeat(64)}`;

export function stockTypeName(value: number): StockTypeName {
  return STOCK_TYPES[value] ?? "counted";
}

/** Price in the store's stablecoin with its own on-chain decimals; raw base units when the decimals are unknown. */
export function formatPrice(price: string | bigint | null | undefined, decimals: number | null): string {
  if (price === null || price === undefined) return "—";
  const value = typeof price === "bigint" ? price : BigInt(price);
  return decimals === null ? value.toString() : formatUnits(value, decimals);
}

/** Stock shown to buyers: units for counted offers, text for the others. */
export function describeStock(offer: Pick<StoreOfferDto, "stockType" | "stock">): { kind: StockTypeName; units: bigint | null } {
  const kind = stockTypeName(offer.stockType);
  return { kind, units: kind === "counted" && offer.stock !== null ? BigInt(offer.stock) : null };
}

/** An offer can be bought when it is active and (for counted stock) at least one unit is left. */
export function isPurchasable(offer: StoreOfferDto): boolean {
  if (!offer.active || offer.basePrice === null || BigInt(offer.basePrice) === 0n) return false;
  const stock = describeStock(offer);
  return stock.kind !== "counted" || (stock.units !== null && stock.units > 0n);
}

/**
 * Anyone may cancel an undelivered order once `deliverBy` has passed, and the buyer is refunded in full
 * (0 = the stock provider owns cancellation).
 * `now` is in seconds.
 */
export function canCancelUndelivered(order: Pick<StoreOrderDto, "status" | "deliverBy">, now: number): boolean {
  if (order.status !== "escrowed" || order.deliverBy === null) return false;
  const deliverBy = BigInt(order.deliverBy);
  return deliverBy > 0n && BigInt(now) > deliverBy;
}

/** A buyer can open a claim on a delivered order that is not held, settled or closed. */
export function canOpenClaim(order: Pick<StoreOrderDto, "status">): boolean {
  return order.status === "fulfilled";
}

export const CLAIM_END_LABELS = ["accepted", "offerAccepted", "communitySilent", "buyerSilent", "jury"] as const;

export function claimEndLabel(how: number | null): (typeof CLAIM_END_LABELS)[number] | null {
  return how === null ? null : CLAIM_END_LABELS[how] ?? null;
}

/** Splits a comma/space separated list of 4-byte selectors; throws a readable Error on a malformed one. */
export function parseSelectors(raw: string): `0x${string}`[] {
  const items = raw.split(/[\s,]+/).filter(Boolean);
  if (items.length === 0) throw new Error("at least one selector is required");
  return items.map((item) => {
    if (!/^0x[0-9a-fA-F]{8}$/.test(item)) throw new Error(`invalid selector: ${item}`);
    return item as `0x${string}`;
  });
}
