import type { Address } from "viem";

import type { OfferStatus, WorkOffer } from "../../../lib/work-offers/offer";
import type { OfferFacts, OfferViewer } from "../../../lib/work-offers/rules";

export const MODULE = "0x00000000000000000000000000000000000000f1" as Address;
export const ENGAGEMENTS = "0x00000000000000000000000000000000000000e1" as Address;
export const ARBITRATOR = "0x00000000000000000000000000000000000000ab" as Address;
export const USDC = "0x00000000000000000000000000000000000000c1" as Address;
export const SAFE = "0x00000000000000000000000000000000000000d4" as Address;
export const FUNDER = "0x000000000000000000000000000000000000fa01" as Address;
export const WORKER = "0x000000000000000000000000000000000000fa02" as Address;
export const OTHER = "0x000000000000000000000000000000000000fa03" as Address;

export const NOW = 2_000_000_000;
export const DAY = 86_400;
export const TIMEOUT = 90 * DAY;

/** An offer as the contract leaves it in each status, with every deadline still ahead. */
export function offerIn(status: OfferStatus, over: Partial<WorkOffer> = {}): WorkOffer {
  const taken = !["NONE", "OPEN"].includes(status);
  const delivered = taken && status !== "TAKEN";
  const reviewed = delivered && status !== "DELIVERED";
  return {
    moduleAddress: MODULE,
    offerId: 4n,
    status,
    funder: FUNDER,
    fromTreasury: false,
    actionTypeId: 3n,
    currency: USDC,
    amount: 250_000_000n,
    deliveryPeriod: 7 * DAY,
    reviewPeriod: 5 * DAY,
    engagements: ENGAGEMENTS,
    arbitrator: ARBITRATOR,
    descriptionUri: "ipfs://desc",
    chosenWorker: null,
    worker: taken ? WORKER : null,
    deadline: taken ? NOW + DAY : null,
    engagementsBefore: taken ? 10n : null,
    engagementId: delivered ? 12n : null,
    approved: reviewed ? status !== "REJECTED" : null,
    reviewEnds: reviewed ? NOW + DAY : null,
    disputedAt: ["DISPUTED", "RULED_WORKER", "RULED_FUNDER"].includes(status) ? NOW - DAY : null,
    ...over,
  };
}

export function viewer(address: Address, over: Partial<OfferViewer> = {}): OfferViewer {
  return { address, isMember: true, heldTask: 0n, cannotTakeAgain: false, permits: {}, ...over };
}

export function facts(who: OfferViewer | null, over: Partial<OfferFacts> = {}): OfferFacts {
  return {
    now: NOW,
    paused: false,
    arbitrationTimeout: TIMEOUT,
    engagementsReplaced: false,
    chosenCannotTake: false,
    jury: { phase: "voting", until: NOW + DAY },
    viewer: who,
    ...over,
  };
}
