import { ACCESS_WIRING_CHECKS, type AccessInspection, type AccessReadResults } from "./access-inspection";

export type HandoffCheckState = "pass" | "fail" | "unknown";
export type HandoffCheckKind = "positive" | "negative";
export type HandoffStatus = "complete" | "failed" | "not_performed" | "unknown";

export type HandoffCheck = {
  key: "timelockAdmin" | "restrictedSelectors" | "formerAdmin" | "bootstrapCoordinator";
  kind: HandoffCheckKind;
  label: string;
  state: HandoffCheckState;
  detail: string | null;
};

export type HandoffVerification = {
  status: HandoffStatus;
  checks: HandoffCheck[];
};

const fromSignal = (signal: "pass" | "fail" | "unavailable"): HandoffCheckState => (signal === "unavailable" ? "unknown" : signal);

/** Negative check: the holder must NOT hold ADMIN. A failed or missing read is unknown, never a pass. */
function negative(holdsAdmin: boolean | null): HandoffCheckState {
  return holdsAdmin === null ? "unknown" : holdsAdmin ? "fail" : "pass";
}

/**
 * Handoff evidence derived from the same chain-only reads as the access inspection, mirroring
 * scripts/verify-handoff-admin-role.ts: the timelock must hold ADMIN while the former staging admin
 * (the community creator from CommunityRegistered, never the connected wallet) and the bootstrap coordinator must not. Any unreadable probe is "unknown".
 */
export function evaluateHandoffVerification(inspection: AccessInspection, reads: AccessReadResults | null): HandoffVerification {
  const adminRows = inspection.rows.filter((_, index) => ACCESS_WIRING_CHECKS[index]?.role === "ADMIN");
  const restricted: HandoffCheckState = adminRows.some((r) => r.status === "fail")
    ? "fail"
    : adminRows.length > 0 && adminRows.every((r) => r.status === "pass")
      ? "pass"
      : "unknown";
  const restrictedProblems = adminRows.filter((r) => r.status !== "pass").length;

  const formerAdminAddress = reads?.formerAdmin ?? null;
  const formerAdminHolds = formerAdminAddress ? (reads?.formerAdminHasAdmin ?? null) : null;

  const bootstrapAddress = reads?.bootstrapCoordinator ?? null;
  const bootstrapHolds = bootstrapAddress ? (reads?.bootstrapHasAdmin ?? null) : null;

  const checks: HandoffCheck[] = [
    {
      key: "timelockAdmin",
      kind: "positive",
      label: "Timelock holds ADMIN",
      state: fromSignal(inspection.timelockAdmin),
      detail: inspection.holders.find((h) => h.key === "timelock")?.address ?? null
    },
    {
      key: "restrictedSelectors",
      kind: "positive",
      label: "Restricted ADMIN selectors are bound to ADMIN and held by the timelock",
      state: restricted,
      detail: `${adminRows.length - restrictedProblems}/${adminRows.length} verified`
    },
    {
      key: "formerAdmin",
      kind: "negative",
      label: "Former staging admin (community creator) does not hold ADMIN",
      state: negative(formerAdminHolds),
      detail: formerAdminAddress
    },
    {
      key: "bootstrapCoordinator",
      kind: "negative",
      label: "Bootstrap coordinator does not hold ADMIN",
      state: negative(bootstrapHolds),
      detail: bootstrapAddress
    }
  ];

  let status: HandoffStatus;
  if (inspection.authorityMode === "unavailable") status = "unknown";
  else if (inspection.authorityMode === "admin_managed") status = "not_performed";
  else if (checks.some((c) => c.state === "fail")) status = "failed";
  else if (checks.some((c) => c.state === "unknown")) status = "unknown";
  else status = "complete";

  return { status, checks };
}
