import profileJson from "./allowlists/timelock-v1.json" assert { type: "json" };
import profileMetaJson from "./allowlists/timelock-v1.meta.json" assert { type: "json" };

export type AllowlistTargetId =
  | "commerceDisputes"
  | "valuableActionRegistry"
  | "engagements"
  | "verifierElection"
  | "verifierManager"
  | "verifierPowerToken"
  | "membershipToken"
  | "valuableActionSBT"
  | "communityToken"
  | "revenueRouter"
  | "treasuryAdapter"
  | "marketplace"
  | "storeCatalog"
  | "sbtPermissions"
  | "positionSanctions"
  | "workOffers"
  | "housingManager"
  | "paramController"
  | "draftsManager"
  | "cohortRegistry"
  | "investmentCohortManager"
  | "positionManager"
  | "credentialManager"
  | "communityRegistry"
  | "projectFactory"
  | "accessManager"
  | "treasuryVault"
  | "treasuryPolicyGuard";

export type AllowlistTargetEntry = {
  targetId: AllowlistTargetId;
  contractName: string;
  signatures: string[];
};

export type TimelockAllowlistProfile = {
  profileId: "timelock-v1";
  source: {
    wiringFile: string;
    selectionRule: string;
    generatedAt: string;
    generatorVersion: string;
  };
  targets: AllowlistTargetEntry[];
};

export type TimelockAllowlistMeta = {
  profileId: string;
  generatedAt: string;
  targetCount: number;
  signatureCount: number;
  ignoredNonAdminAssignments: number;
  skippedTargets: string[];
  overloadNames: Record<string, string[]>;
  abiValidationFailures: string[];
};

const PROFILES = [profileJson as TimelockAllowlistProfile] as const;
const PROFILE_META = profileMetaJson as TimelockAllowlistMeta;
const CANONICAL_PROFILE_ID = "timelock-v1" as const;

function assertSortedUnique(list: string[], label: string) {
  for (let i = 0; i < list.length; i += 1) {
    if (!list[i]) {
      throw new Error(`Invalid allowlist ${label}: empty signature at index ${i}`);
    }
    if (i === 0) continue;
    if (list[i - 1] === list[i]) {
      throw new Error(`Invalid allowlist ${label}: duplicate signature ${list[i]}`);
    }
    if (list[i - 1] > list[i]) {
      throw new Error(`Invalid allowlist ${label}: signatures must be sorted`);
    }
  }
}

function validateProfile(profile: TimelockAllowlistProfile): TimelockAllowlistProfile {
  if (profile.profileId !== CANONICAL_PROFILE_ID) {
    throw new Error(`Unexpected allowlist profile id: ${profile.profileId}`);
  }

  const seenTargets = new Set<string>();
  for (let i = 0; i < profile.targets.length; i += 1) {
    const target = profile.targets[i];
    if (!target.targetId || !target.contractName) {
      throw new Error(`Invalid allowlist target entry at index ${i}`);
    }
    if (seenTargets.has(target.targetId)) {
      throw new Error(`Duplicate allowlist target: ${target.targetId}`);
    }
    seenTargets.add(target.targetId);
    assertSortedUnique(target.signatures, target.targetId);
  }

  const targetCount = profile.targets.length;
  const signatureCount = profile.targets.reduce((acc, target) => acc + target.signatures.length, 0);
  if (PROFILE_META.targetCount !== targetCount) {
    throw new Error(
      `Allowlist metadata targetCount mismatch: expected ${targetCount}, got ${PROFILE_META.targetCount}`
    );
  }
  if (PROFILE_META.signatureCount !== signatureCount) {
    throw new Error(
      `Allowlist metadata signatureCount mismatch: expected ${signatureCount}, got ${PROFILE_META.signatureCount}`
    );
  }
  if (PROFILE_META.abiValidationFailures.length > 0) {
    throw new Error(`Allowlist metadata reports ABI validation failures`);
  }

  return profile;
}

const CANONICAL_PROFILE = validateProfile(PROFILES[0]);

if (PROFILES.length !== 1) {
  throw new Error(`Expected exactly one canonical allowlist profile, found ${PROFILES.length}`);
}

export function listAllowlistProfiles(): readonly TimelockAllowlistProfile[] {
  return PROFILES;
}

export function getCanonicalAllowlistProfile(): TimelockAllowlistProfile {
  return CANONICAL_PROFILE;
}

export function getCanonicalAllowlistMeta(): TimelockAllowlistMeta {
  return PROFILE_META;
}

/**
 * Targets the generated profile cannot carry because they are not wired through the deploy executor's
 * ADMIN_ROLE selector table (the Safe, the policy guard and the AccessManager).
 * They are static, sorted and covered by tests; the generated JSON stays the single source for everything else.
 */
const SUPPLEMENTAL_SIGNATURES: Partial<Record<AllowlistTargetId, readonly string[]>> = {
  // An optional add-on (SHI-330), never wired by the deploy flow: AccessManager default ADMIN_ROLE.
  communityToken: ["setAmount(uint256,uint208)"],
  accessManager: ["grantRole(uint64,address,uint32)", "revokeRole(uint64,address)"],
  // Window-limit drafts call setUint256 (the generated profile only carries the typed setters).
  paramController: ["setUint256(uint256,bytes32,uint256)"],
  // ProjectFactory writes are restricted (AccessManager default ADMIN_ROLE, not wired by the deploy flow), so the generated
  // profile does not carry them; the timelock can call them once it holds the admin role. setAuthority is excluded on purpose.
  projectFactory: [
    "create(string,address,uint256,string[],uint8)",
    "setProjectStatus(uint256,uint8)",
    "updateProject(uint256,string,address,uint256,string[])"
  ],
  // Offer management is `sbtPermitted`, not wired by the deploy flow: besides position holders only the AccessManager
  // default ADMIN_ROLE (the timelock in governance-managed mode) can call it (SHI-335).
  storeCatalog: [
    "addStock(uint256,uint256,uint256)",
    "createOffer((uint8,address,uint256,uint256,uint256,uint256,address,bytes32,string),uint256)",
    "removeStock(uint256,uint256,uint256)",
    "updateOffer(uint256,bool,uint256,uint256)"
  ],
  treasuryPolicyGuard: ["announceAdminOp(bytes32)", "cancelAdminOp(bytes32)", "unpause()"],
  treasuryVault: ["execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)"]
};

export function getAllowlistedSignatures(targetId: AllowlistTargetId): string[] {
  const target = CANONICAL_PROFILE.targets.find((entry) => entry.targetId === targetId);
  const merged = new Set([...(target?.signatures ?? []), ...(SUPPLEMENTAL_SIGNATURES[targetId] ?? [])]);
  return [...merged].sort();
}

export function getAllowlistedSignatureSet(targetId: AllowlistTargetId): Set<string> {
  return new Set(getAllowlistedSignatures(targetId));
}

export function isAllowlistedSignature(targetId: AllowlistTargetId, signature: string): boolean {
  return getAllowlistedSignatureSet(targetId).has(signature);
}
