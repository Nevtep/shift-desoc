import type { getEngagementsUiI18n } from "../i18n-engagements-ui";

type AdminCopy = ReturnType<typeof getEngagementsUiI18n>["valuableActions"]["admin"];

type ViemLikeError = {
  message?: string;
  shortMessage?: string;
  cause?: { message?: string; data?: { errorName?: string } };
};

/**
 * Maps a `proposeValuableAction` failure to member-facing copy.
 * `NotAuthorized` means the wallet lacks the member credential (SBT), not governance tokens.
 */
export function describeProposeFailure(error: unknown, t: AdminCopy, fallback: (error: unknown) => string): string {
  const e = (error ?? {}) as ViemLikeError;
  const combined = `${e.message ?? ""} ${e.shortMessage ?? ""} ${e.cause?.message ?? ""}`;
  if (e.cause?.data?.errorName === "NotAuthorized" || /NotAuthorized/.test(combined)) return t.notMember;
  if (/Pending cap reached/.test(combined)) return t.capReached;
  return fallback(error);
}
