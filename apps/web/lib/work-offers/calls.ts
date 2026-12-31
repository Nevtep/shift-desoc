import { encodeFunctionData, erc20Abi, zeroAddress, type Abi, type Address, type Hex } from "viem";

import workOffersArtifact from "../../abis/WorkOffers.json" assert { type: "json" };

export const WORK_OFFERS_ABI = workOffersArtifact.abi as Abi;

/** An action with what the person chose. `token`: the position they act with, 0 for their own offer or as the authority. */
export type OfferActionInput =
  | { action: "take" | "giveBack" | "startReview" | "settle" | "reopen" }
  | { action: "deliver"; engagementId: bigint }
  | { action: "accept" | "cancel"; token: bigint }
  | { action: "object" | "submitEvidence"; uri: string; token: bigint }
  | { action: "disputeRejection"; uri: string }
  | { action: "chooseWorker"; worker: Address | null; token: bigint };

export type OfferCall = {
  functionName: OfferActionInput["action"];
  args: readonly unknown[];
  /** Payable calls: the view that quotes the arbitrator's fee, read right before sending. */
  valueFrom?: string;
  valueFromArgs?: readonly unknown[];
};

export function offerCall(offerId: bigint, input: OfferActionInput): OfferCall {
  const call = (...args: unknown[]): OfferCall => ({ functionName: input.action, args: [offerId, ...args] });
  const fee = { valueFrom: "arbitrationCost", valueFromArgs: [offerId] };
  switch (input.action) {
    case "deliver":
      return call(input.engagementId);
    case "accept":
    case "cancel":
      return call(input.token);
    case "object":
      return { ...call(input.uri, input.token), ...fee };
    case "disputeRejection":
      return { ...call(input.uri), ...fee };
    case "submitEvidence":
      return call(input.uri, input.token);
    case "chooseWorker":
      return call(input.worker ?? zeroAddress, input.token);
    default:
      return call();
  }
}

export type PublishTerms = {
  actionTypeId: bigint;
  currency: Address;
  amount: bigint;
  deliveryDays: number;
  /** null = any member can take it. */
  chosenWorker: Address | null;
  descriptionUri: string;
};

const DAY = 86_400;
/** Limits of `WorkOffers.publish`, in days. */
export const DELIVERY_DAYS = { min: 1, max: 365 } as const;

export const approveArgs = (moduleAddress: Address, amount: bigint) => [moduleAddress, amount] as const;

export const publishArgs = (terms: PublishTerms) =>
  [terms.actionTypeId, terms.currency, terms.amount, terms.deliveryDays * DAY, terms.chosenWorker ?? zeroAddress, terms.descriptionUri] as const;

/** What the treasury Safe executes to publish: it approves the module for the amount and then publishes. */
export function treasuryPublishCalls(moduleAddress: Address, terms: PublishTerms): [approve: { to: Address; data: Hex }, publish: { to: Address; data: Hex }] {
  return [
    { to: terms.currency, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: approveArgs(moduleAddress, terms.amount) }) },
    { to: moduleAddress, data: encodeFunctionData({ abi: WORK_OFFERS_ABI, functionName: "publish", args: publishArgs(terms) }) },
  ];
}
