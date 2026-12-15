export type DisputeStatus = "open" | "awaiting_ruling" | "resolved" | "cancelled";
export type DisputeOutcome = "none" | "refund_buyer" | "pay_seller" | "policy";

export type DisputeDto = {
  id: string;
  disputeId: string;
  disputeType: "marketplace_order" | "housing_reservation" | "unknown";
  relatedId: string;
  buyer: string;
  seller: string;
  amount: string;
  status: DisputeStatus;
  outcome: DisputeOutcome;
};

export type DisputesResponse = {
  communityId: number;
  summary: { open: number; resolved: number; cancelled: number; refunded: number; paid: number; awaitingRuling?: number; policy?: number };
  disputes: DisputeDto[];
};

/** CommerceDisputes.DisputeOutcome: 1 REFUND_BUYER, 2 PAY_SELLER. */
export function parseOutcome(value: string): 1 | 2 | null {
  if (value === "refund_buyer") return 1;
  if (value === "pay_seller") return 2;
  return null;
}

/**
 * CommerceDisputes.submitEvidence: buyer or seller of the dispute, while it is still OPEN on-chain
 * (the indexer reports that as "open" or "awaiting_ruling"). Anyone else reverts NotParty.
 */
export function canSubmitEvidence(input: { status: DisputeStatus; buyer: string; seller: string; account: string | undefined }): boolean {
  if (input.status !== "open" && input.status !== "awaiting_ruling") return false;
  const me = input.account?.toLowerCase();
  return Boolean(me) && (me === input.buyer.toLowerCase() || me === input.seller.toLowerCase());
}

export type DisputeEvidenceDto = { id: string; party: string | null; uri: string; txHash: string; at: string };

/** Link target of an evidence URI; null for anything that is not http(s) or ipfs. */
export function evidenceHref(uri: string): string | null {
  if (/^https?:\/\//i.test(uri)) return uri;
  const ipfs = /^ipfs:\/\/(.+)$/i.exec(uri);
  if (!ipfs) return null;
  const gateway = (process.env.NEXT_PUBLIC_IPFS_GATEWAY ?? "https://gateway.pinata.cloud/ipfs").replace(/\/$/, "");
  return `${gateway}/${ipfs[1]}`;
}
