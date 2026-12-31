"use client";

import { useApiQuery } from "./useApiQuery";
import type { DisputeEvidenceDto } from "../lib/commerce/disputes";

/** Indexer maximum page size. */
export const EVIDENCE_PAGE_SIZE = 200;

/** `evidence` is null while loading and on failure: never a fabricated empty list. */
export function useDisputeEvidence(communityId: number, disputeId: string) {
  const q = useApiQuery<{ evidence: DisputeEvidenceDto[] }>(
    ["dispute-evidence", communityId, disputeId],
    `/communities/${communityId}/disputes/${disputeId}/evidence?limit=${EVIDENCE_PAGE_SIZE}`,
    { staleTime: 10_000, retry: false, enabled: communityId > 0 }
  );
  return { evidence: q.data?.evidence ?? null, isLoading: q.isLoading, isError: q.isError };
}
