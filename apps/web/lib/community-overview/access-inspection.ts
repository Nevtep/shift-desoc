import type { Address } from "viem";

import { accessMatrixRows, accessRoleId } from "../deploy/access-matrix";
import { ZERO_ADDRESS } from "./constants";
import type { CommunityModules } from "../../hooks/useCommunityModules";

export type AccessCheckRole = "ADMIN" | number;

export type AccessWiringCheck = {
  targetKey: string;
  signature: string;
  role: AccessCheckRole;
};

// Derived from the canonical registry (apps/web/lib/deploy/access-matrix.json, SHI-233); same list the
// verify-access-wiring.mjs script and the deploy wizard use.
export const ACCESS_WIRING_CHECKS: AccessWiringCheck[] = accessMatrixRows().map((row) => ({
  targetKey: row.targetKey,
  signature: row.signature,
  role: row.role === "ADMIN" ? "ADMIN" : Number(accessRoleId(row.role))
}));

/** The fixed modules plus the extension modules that have matrix rows (read with `readExtensionModule`). */
export type InspectedModules = CommunityModules & { workOffers?: Address };

// Script target keys that differ from CommunityModules keys.
const MODULE_KEY_BY_TARGET: Record<string, keyof CommunityModules> = { engagements: "engagementsManager" };

export function moduleKeyForTarget(targetKey: string): keyof InspectedModules {
  return MODULE_KEY_BY_TARGET[targetKey] ?? (targetKey as keyof InspectedModules);
}

export type AccessSignal = "pass" | "fail" | "unavailable";

/** Raw on-chain reads; null means the read failed or was not performed (fail closed). */
export type AccessReadResults = {
  adminRole: bigint | null;
  /** index in ACCESS_WIRING_CHECKS -> role bound to the selector */
  functionRoles: Record<number, bigint | null>;
  /** role id (decimal string) -> whether the timelock holds it */
  timelockHasRole: Record<string, boolean | null>;
  /** wallet the ADMIN-holder read was made for (null when none was connected) */
  connectedWallet?: Address | null;
  /** whether connectedWallet holds ADMIN; null when the read failed or was not performed */
  connectedWalletHasAdmin?: boolean | null;
  /** community creator (former staging admin) the ADMIN read was made for (null when it could not be read) */
  formerAdmin?: Address | null;
  /** whether formerAdmin holds ADMIN; null when the creator is unknown or the read failed */
  formerAdminHasAdmin?: boolean | null;
  /** BootstrapCoordinator address the ADMIN read was made for (null when no address source is configured) */
  bootstrapCoordinator?: Address | null;
  /** whether bootstrapCoordinator holds ADMIN; null when the read failed or was not performed */
  bootstrapHasAdmin?: boolean | null;
};

export type AccessHolderState = "holds_admin" | "no_admin" | "unavailable" | "not_checked" | "address_only";

export type AccessHolder = {
  key: "accessManager" | "timelock" | "connectedWallet" | "bootstrapCoordinator";
  label: string;
  address: Address | null;
  state: AccessHolderState;
};

export type AccessInspectionRow = {
  targetKey: string;
  target: Address | null;
  signature: string;
  expectedRole: string | null;
  actualRole: string | null;
  status: AccessSignal;
};

export type OverviewAuthorityMode = "admin_managed" | "governance_managed" | "unavailable";

export type AccessInspection = {
  /** Same ADMIN-holder probe as the deploy wizard verification: timelock holds ADMIN => governance_managed. */
  authorityMode: OverviewAuthorityMode;
  overall: AccessSignal;
  timelockAdmin: AccessSignal;
  rows: AccessInspectionRow[];
  /** Informational ADMIN-holder visibility (analogue of verify-handoff-admin-role.ts); never affects `overall`. */
  holders: AccessHolder[];
};

function rollUp(signals: AccessSignal[]): AccessSignal {
  if (signals.includes("fail")) return "fail";
  if (signals.length === 0 || signals.includes("unavailable")) return "unavailable";
  return "pass";
}

/**
 * Derives the authority mode from the timelock ADMIN read only (assumption: a timelock without ADMIN is
 * Admin-managed; the browser cannot enumerate other ADMIN holders). Unreadable stays "unavailable".
 */
export function deriveAuthorityMode(timelockAdmin: AccessSignal): OverviewAuthorityMode {
  if (timelockAdmin === "pass") return "governance_managed";
  if (timelockAdmin === "fail") return "admin_managed";
  return "unavailable";
}

export function evaluateAccessInspection(
  modules: InspectedModules | null,
  reads: AccessReadResults | null,
  connectedWallet: Address | null = null
): AccessInspection {
  const adminRole = reads?.adminRole ?? null;
  const adminKey = adminRole === null ? null : adminRole.toString();
  const adminHeld = adminKey === null ? null : (reads?.timelockHasRole[adminKey] ?? null);
  const timelockAdmin: AccessSignal = adminHeld === null || modules?.timelock?.toLowerCase() === ZERO_ADDRESS ? "unavailable" : adminHeld ? "pass" : "fail";

  const rows = ACCESS_WIRING_CHECKS.map((check, index): AccessInspectionRow => {
    const rawTarget = (modules?.[moduleKeyForTarget(check.targetKey)] as Address | undefined) ?? null;
    // AccessManager reports role 0 (= ADMIN) for unconfigured targets, so a zeroed module must never pass.
    const target = rawTarget && rawTarget.toLowerCase() !== ZERO_ADDRESS ? rawTarget : null;
    const expected = check.role === "ADMIN" ? adminRole : BigInt(check.role);
    const actual = reads?.functionRoles[index] ?? null;
    const base = {
      targetKey: check.targetKey,
      target,
      signature: check.signature,
      expectedRole: expected === null ? null : expected.toString(),
      actualRole: actual === null ? null : actual.toString()
    };
    if (!target || !modules?.accessManager || expected === null || actual === null) {
      return { ...base, status: "unavailable" };
    }
    if (actual !== expected) return { ...base, status: "fail" };
    if (check.role === "ADMIN") {
      // Same rule as verify-access-wiring.mjs: ADMIN-gated selectors also require the timelock to hold ADMIN.
      if (adminHeld === null) return { ...base, status: "unavailable" };
      return { ...base, status: adminHeld ? "pass" : "fail" };
    }
    return { ...base, status: "pass" };
  });

  const rawTimelock = (modules?.timelock as Address | undefined) ?? null;
  const rawManager = (modules?.accessManager as Address | undefined) ?? null;
  const nonZero = (a: Address | null) => (a && a.toLowerCase() !== ZERO_ADDRESS ? a : null);

  let walletState: AccessHolderState = "not_checked";
  if (connectedWallet) {
    // Reads made for a different wallet (or none) must never be shown for the current one.
    const fresh = reads?.connectedWallet?.toLowerCase() === connectedWallet.toLowerCase();
    const held = fresh ? (reads?.connectedWalletHasAdmin ?? null) : null;
    walletState = held === null ? "unavailable" : held ? "holds_admin" : "no_admin";
  }

  const holders: AccessHolder[] = [
    { key: "accessManager", label: "AccessManager", address: nonZero(rawManager), state: "address_only" },
    {
      key: "timelock",
      label: "Timelock",
      address: nonZero(rawTimelock),
      state: timelockAdmin === "pass" ? "holds_admin" : timelockAdmin === "fail" ? "no_admin" : "unavailable"
    },
    // The browser has no deployer/staging-admin address source other than the connected wallet.
    { key: "connectedWallet", label: "Connected wallet (staging admin / deployer if connected)", address: connectedWallet, state: walletState },
    // No browser-available source for the BootstrapCoordinator address: explicitly not checked.
    { key: "bootstrapCoordinator", label: "Bootstrap coordinator", address: null, state: "not_checked" }
  ];

  return {
    authorityMode: deriveAuthorityMode(timelockAdmin),
    overall: rollUp([timelockAdmin, ...rows.map((r) => r.status)]),
    timelockAdmin,
    rows,
    holders
  };
}
