"use client";

import type { Abi } from "viem";

import verifierManagerArtifact from "../abis/VerifierManager.json" assert { type: "json" };
import { useApiQuery } from "./useApiQuery";
import type { ModuleAdminConfig } from "./useModuleAdmin";
import type { FraudReportDto, JurorDto, JurySelectionDto } from "../lib/fraud/fraud";

const valid = (communityId: number) => Number.isFinite(communityId) && communityId > 0;

export const FRAUD_ADMIN_CONFIG: ModuleAdminConfig<"reportFraud"> = {
  moduleKey: "verifierManager",
  targetId: "verifierManager",
  abi: verifierManagerArtifact.abi as Abi,
  functions: ["reportFraud"],
  invalidate: ["engagement-jury", "fraud-reports"]
};

export function useEngagementJury(communityId: number, engagementId: number, options: { enabled?: boolean; refetchInterval?: number } = {}) {
  const { enabled = true, refetchInterval } = options;
  return useApiQuery<{ selection: JurySelectionDto | null; jurors: JurorDto[]; juryRequest?: unknown }>(
    ["engagement-jury", communityId, engagementId],
    `/communities/${communityId}/engagements/${engagementId}/jury`,
    { staleTime: 15_000, retry: false, refetchInterval, enabled: enabled && valid(communityId) && Number.isInteger(engagementId) && engagementId >= 0 }
  );
}

export function useFraudReports(communityId: number, engagementId?: number) {
  const qs = engagementId === undefined ? "" : `?engagementId=${engagementId}`;
  return useApiQuery<{ items: FraudReportDto[] }>(
    ["fraud-reports", communityId, engagementId ?? "all"],
    `/communities/${communityId}/fraud-reports${qs}`,
    { staleTime: 15_000, retry: false, enabled: valid(communityId) }
  );
}
