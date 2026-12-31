import type { Address } from "viem";

import { communityBasePath } from "../community-overview/routes";

/** `WorkOffers.Status`, in the contract's order. The indexer serves the same names. */
export const OFFER_STATUSES = [
  "NONE",
  "OPEN",
  "TAKEN",
  "DELIVERED",
  "REVIEW",
  "REJECTED",
  "DISPUTED",
  "RULED_WORKER",
  "RULED_FUNDER",
  "PAID",
  "REFUNDED",
] as const;

export type OfferStatus = (typeof OFFER_STATUSES)[number];

/** An offer, whether it was read from its contract or from the indexer. Times are in seconds; null = not yet. */
export type WorkOffer = {
  /** The contract that holds the offer. It can be one the community already replaced. */
  moduleAddress: Address;
  offerId: bigint;
  status: OfferStatus;
  funder: Address;
  fromTreasury: boolean;
  actionTypeId: bigint;
  currency: Address;
  amount: bigint;
  deliveryPeriod: number;
  reviewPeriod: number;
  engagements: Address;
  arbitrator: Address;
  descriptionUri: string;
  /** The only one who can take it; null = any member. */
  chosenWorker: Address | null;
  worker: Address | null;
  deadline: number | null;
  /** Only an engagement above this id can be delivered. */
  engagementsBefore: bigint | null;
  engagementId: bigint | null;
  approved: boolean | null;
  reviewEnds: number | null;
  disputedAt: number | null;
};

export type RefusalReason = "GAVE_BACK" | "MISSED_DEADLINE" | "REJECTED";

/** One row of `GET /communities/:id/work-offers` (big numbers are decimal strings). */
export type WorkOfferDto = {
  id: string;
  communityId: number;
  moduleAddress: string;
  offerId: string;
  status: string;
  funder: string;
  fromTreasury: boolean;
  actionTypeId: string;
  currency: string;
  amount: string;
  deliveryPeriod: string;
  reviewPeriod: string;
  engagementsAddress: string;
  arbitrator: string;
  descriptionUri: string;
  chosenWorker: string | null;
  worker: string | null;
  deadline: string | null;
  engagementsBefore: string | null;
  engagementId: string | null;
  juryApproved: boolean | null;
  reviewEnds: string | null;
  disputedAt: string | null;
  closedHow: string | null;
  paidTo: string | null;
  cannotTakeAgain: Array<{ account: string; reason: RefusalReason; at: string }>;
  publishedAt: string;
};

export type WorkOfferEventDto = {
  id: string;
  kind: string;
  status: string;
  by: string;
  worker: string | null;
  deadline: string | null;
  engagementId: string | null;
  approved: boolean | null;
  disputeId: string | null;
  ruling: string | null;
  forWorker: boolean | null;
  closedHow: string | null;
  paidTo: string | null;
  amount: string | null;
  uri: string | null;
  txHash: string;
  at: string;
};

type ChainOffer = {
  terms: {
    funder: Address;
    fromTreasury: boolean;
    actionTypeId: bigint;
    currency: Address;
    amount: bigint;
    deliveryPeriod: number;
    reviewPeriod: number;
    engagements: Address;
    arbitrator: Address;
    descriptionURI: string;
  };
  status: number;
  chosenWorker: Address;
  worker: Address;
  deadline: bigint;
  engagementsBefore: bigint;
  engagementId: bigint;
  approved: boolean;
  reviewEnds: bigint;
  disputedAt: bigint;
};

const addressOrNull = (value: string | null): Address | null => (value && !/^0x0{40}$/.test(value) ? (value as Address) : null);
const timeOrNull = (value: bigint | string | null): number | null => (value && BigInt(value) > 0n ? Number(value) : null);

/** `WorkOffers.getOffer(offerId)` as viem returns it; null when the offer does not exist. */
export function parseChainOffer(moduleAddress: Address, offerId: bigint, raw: unknown): WorkOffer | null {
  const offer = raw as ChainOffer | null | undefined;
  const status = OFFER_STATUSES[Number(offer?.status)];
  if (!offer?.terms || !status || status === "NONE") return null;
  const { terms } = offer;
  const worker = addressOrNull(offer.worker);
  const reviewEnds = timeOrNull(offer.reviewEnds);
  return {
    moduleAddress,
    offerId,
    status,
    funder: terms.funder,
    fromTreasury: terms.fromTreasury,
    actionTypeId: BigInt(terms.actionTypeId),
    currency: terms.currency,
    amount: BigInt(terms.amount),
    deliveryPeriod: Number(terms.deliveryPeriod),
    reviewPeriod: Number(terms.reviewPeriod),
    engagements: terms.engagements,
    arbitrator: terms.arbitrator,
    descriptionUri: terms.descriptionURI,
    chosenWorker: addressOrNull(offer.chosenWorker),
    worker,
    deadline: timeOrNull(offer.deadline),
    engagementsBefore: worker ? BigInt(offer.engagementsBefore) : null,
    engagementId: offer.engagementId > 0n ? offer.engagementId : null,
    approved: reviewEnds ? offer.approved : null,
    reviewEnds,
    disputedAt: timeOrNull(offer.disputedAt),
  };
}

/** An indexer row in the same shape; null when its status is not one this version knows. */
export function parseOfferDto(dto: WorkOfferDto): WorkOffer | null {
  const status = OFFER_STATUSES.find((known) => known === dto.status);
  if (!status) return null;
  return {
    moduleAddress: dto.moduleAddress as Address,
    offerId: BigInt(dto.offerId),
    status,
    funder: dto.funder as Address,
    fromTreasury: dto.fromTreasury,
    actionTypeId: BigInt(dto.actionTypeId),
    currency: dto.currency as Address,
    amount: BigInt(dto.amount),
    deliveryPeriod: Number(dto.deliveryPeriod),
    reviewPeriod: Number(dto.reviewPeriod),
    engagements: dto.engagementsAddress as Address,
    arbitrator: dto.arbitrator as Address,
    descriptionUri: dto.descriptionUri,
    chosenWorker: addressOrNull(dto.chosenWorker),
    worker: addressOrNull(dto.worker),
    deadline: timeOrNull(dto.deadline),
    engagementsBefore: dto.engagementsBefore === null ? null : BigInt(dto.engagementsBefore),
    engagementId: dto.engagementId === null ? null : BigInt(dto.engagementId),
    approved: dto.juryApproved,
    reviewEnds: timeOrNull(dto.reviewEnds),
    disputedAt: timeOrNull(dto.disputedAt),
  };
}

export const workOffersPath = (communityId: number): string => `${communityBasePath(communityId)}/coordination/work-offers`;

/** The module is part of the address: offers of a module the community replaced still have to be finished. */
export const offerPath = (communityId: number, moduleAddress: string, offerId: bigint | string): string =>
  `${workOffersPath(communityId)}/${moduleAddress}/${offerId}`;

export const sameAddress = (a?: string | null, b?: string | null): boolean => Boolean(a && b && a.toLowerCase() === b.toLowerCase());
