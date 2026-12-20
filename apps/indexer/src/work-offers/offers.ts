import { isAddress, zeroAddress } from "viem";

// Same order as the enums of contracts/modules/WorkOffers.sol
export const offerStatuses = [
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
export type OfferStatus = (typeof offerStatuses)[number];

const closings = ["ACCEPTED", "SILENCE", "RULING", "ARBITRATOR_SILENT", "CANCELLED"] as const;
export type Closing = (typeof closings)[number];
export const closingLabel = (how: number): Closing | "UNKNOWN" => closings[how] ?? "UNKNOWN";

/** Whether the closing paid the worker. `OfferClosed` does not say it: it follows from what was decided before. */
export const closedForWorker = (how: Closing | "UNKNOWN", offer: { status: string; juryApproved: boolean | null }): boolean =>
  how === "ACCEPTED" ||
  how === "SILENCE" ||
  (how === "RULING" && offer.status === "RULED_WORKER") ||
  (how === "ARBITRATOR_SILENT" && offer.juryApproved === true);

// `moduleAddress` belongs to one community, so it is enough to tell the offers of every community apart
export const buildOfferId = (moduleAddress: string, offerId: bigint) => `${moduleAddress.toLowerCase()}:${offerId}`;
export const buildOfferDisputeId = (moduleAddress: string, arbitrator: string, disputeId: bigint) =>
  `${moduleAddress.toLowerCase()}:${arbitrator.toLowerCase()}:${disputeId}`;

/** Who the contract's `cannotTakeAgain` refuses for an offer, and why. Choosing them again clears it. */
export type Refusal = { account: string; reason: "GAVE_BACK" | "MISSED_DEADLINE" | "REJECTED"; at: string };
export const parseRefusals = (json: string) => JSON.parse(json) as Refusal[];
export const withoutRefusal = (json: string, account: string) =>
  JSON.stringify(parseRefusals(json).filter((refusal) => refusal.account !== account));
export const withRefusal = (json: string, refusal: Refusal) =>
  JSON.stringify([...parseRefusals(withoutRefusal(json, refusal.account)), refusal]);

export const addressOrNull = (value: unknown) => {
  const address = String(value).toLowerCase();
  return address === zeroAddress ? null : address;
};

/** Postgres refuses the null character, and whoever writes the text must not be able to stop the indexer with it. */
export const storableText = (value: unknown) => String(value).replaceAll("\u0000", "");

/** Lowercase address from a path or query value, or null when it is not one. */
export const parseAddress = (raw: string | undefined) =>
  raw !== undefined && isAddress(raw, { strict: false }) ? raw.toLowerCase() : null;

export const parseOfferId = (raw: string | undefined) => (raw !== undefined && /^\d{1,78}$/.test(raw) ? BigInt(raw) : null);

export type OfferFilters = { status?: OfferStatus; funder?: string; worker?: string };

/** Query validation of the offer list. Blank filters are ignored; a malformed one is an error, never an empty page. */
export const parseOfferFilters = (
  query: Record<keyof OfferFilters, string | undefined>
): { ok: true; filters: OfferFilters } | { ok: false; error: string } => {
  const filters: OfferFilters = {};
  if (query.status) {
    const status = offerStatuses.find((known) => known !== "NONE" && known === query.status!.toUpperCase());
    if (!status) return { ok: false, error: "invalid status" };
    filters.status = status;
  }
  for (const key of ["funder", "worker"] as const) {
    if (!query[key]) continue;
    const address = parseAddress(query[key]);
    if (!address) return { ok: false, error: `invalid ${key} address` };
    filters[key] = address;
  }
  return { ok: true, filters };
};
