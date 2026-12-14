"use client";

import { useMemo } from "react";

import { useApiQuery } from "./useApiQuery";
import { mapEngagementReadiness } from "./useEngagementReadiness";
import { CREDENTIAL_MANAGER_ABI } from "./useMembers";
import type { ModuleAdminConfig } from "./useModuleAdmin";
import type { CourseDto, CredentialDto } from "../lib/credentials/credentials";

const valid = (communityId: number) => Number.isFinite(communityId) && communityId > 0;

export const CREDENTIAL_ADMIN_CONFIG: ModuleAdminConfig<"grantCredential" | "revokeCredential" | "defineCourse" | "setCourseActive"> = {
  moduleKey: "credentialManager",
  targetId: "credentialManager",
  abi: CREDENTIAL_MANAGER_ABI,
  functions: ["grantCredential", "revokeCredential", "defineCourse", "setCourseActive"],
  invalidate: ["credentials", "credential-courses", "credentials-readiness"]
};

export function useCredentials(communityId: number) {
  return useApiQuery<{ items: CredentialDto[] }>(["credentials", communityId], `/communities/${communityId}/credentials?limit=200`, {
    staleTime: 15_000,
    retry: false,
    enabled: valid(communityId)
  });
}

export function useCredentialCourses(communityId: number) {
  return useApiQuery<{ items: CourseDto[] }>(
    ["credential-courses", communityId],
    `/communities/${communityId}/credential-courses`,
    { staleTime: 15_000, retry: false, enabled: valid(communityId) }
  );
}

export function useCredentialsReadiness(communityId: number) {
  const enabled = valid(communityId);
  const query = useApiQuery<Record<string, string | null>>(
    ["credentials-readiness", communityId],
    `/communities/${communityId}/credentials/readiness`,
    { staleTime: 15_000, retry: false, refetchInterval: 30_000, enabled }
  );
  const readiness = useMemo(
    () => (query.isError ? mapEngagementReadiness(null) : mapEngagementReadiness(query.data)),
    [query.data, query.isError]
  );
  return { ...query, readiness, enabled };
}

export type CredentialApplicationDto = { id: string; appId: string; applicant: string; courseId: string; status: "pending" | "approved" | "rejected" | "withdrawn" };

export function useCredentialApplications(communityId: number) {
  return useApiQuery<{ items: CredentialApplicationDto[] }>(
    ["credential-applications", communityId],
    `/communities/${communityId}/credential-applications?limit=200`,
    { staleTime: 15_000, retry: false, enabled: valid(communityId) }
  );
}
