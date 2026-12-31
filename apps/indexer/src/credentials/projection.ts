import { nextApplicationStatus } from "../lifecycle/applications";
import { decodeAbiParameters, hexToString, type Hex } from "viem";

import { credentialApplications, credentialCourses, credentials } from "../../ponder.schema";

// `db` is Ponder's context.db; typed loosely like the other projection helpers in this indexer.
type Db = any;

export type CredentialMeta = { txHash: string; blockNumber: bigint; occurredAt: Date };

export const buildCredentialId = (communityId: number, tokenId: bigint) => `${communityId}:${tokenId}`;
export const buildCredentialApplicationId = (communityId: number, appId: bigint) => `${communityId}:${appId}`;
export const buildCourseKey = (communityId: number, courseId: string) => `${communityId}:${courseId.toLowerCase()}`;

/** `revokeCredential` stores abi.encode(courseId, reason) as the event metadata. */
export function decodeRevocationReason(metadata: string): string | null {
  try {
    const [, reason] = decodeAbiParameters([{ type: "bytes32" }, { type: "bytes" }], metadata as Hex);
    const text = hexToString(reason as Hex).replace(/\0+$/g, "");
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

export async function projectCourseDefined(
  db: Db,
  input: { communityId: number; courseId: string; verifier: string; active: boolean } & CredentialMeta
) {
  const values = {
    verifier: input.verifier.toLowerCase(),
    active: input.active,
    updatedAtBlock: input.blockNumber,
    lastEventTxHash: input.txHash,
    updatedAt: input.occurredAt,
  };
  await db
    .insert(credentialCourses)
    .values({ id: buildCourseKey(input.communityId, input.courseId), communityId: input.communityId, courseId: input.courseId.toLowerCase(), ...values })
    .onConflictDoUpdate(values);
}

export async function projectCourseActivation(
  db: Db,
  input: { communityId: number; courseId: string; active: boolean } & CredentialMeta
) {
  const id = buildCourseKey(input.communityId, input.courseId);
  const existing = await db.find(credentialCourses, { id });
  if (!existing) return;
  await db
    .update(credentialCourses, { id })
    .set({ active: input.active, updatedAtBlock: input.blockNumber, lastEventTxHash: input.txHash, updatedAt: input.occurredAt });
}

export async function projectCredentialApplied(
  db: Db,
  input: { communityId: number; appId: bigint; applicant: string; courseId: string } & CredentialMeta
) {
  // onConflictDoNothing: a replay must not reset an application that was already approved.
  await db
    .insert(credentialApplications)
    .values({
      id: buildCredentialApplicationId(input.communityId, input.appId),
      communityId: input.communityId,
      appId: input.appId,
      applicant: input.applicant.toLowerCase(),
      courseId: input.courseId.toLowerCase(),
      status: "pending",
      tokenId: null,
      appliedAt: input.occurredAt,
      updatedAtBlock: input.blockNumber,
      lastEventTxHash: input.txHash,
    })
    .onConflictDoNothing();
}

export async function projectCredentialIssued(
  db: Db,
  input: { communityId: number; tokenId: bigint; appId: bigint; holder: string; courseId: string } & CredentialMeta
) {
  const applicationKey = buildCredentialApplicationId(input.communityId, input.appId);
  const application = await db.find(credentialApplications, { id: applicationKey });
  if (application && application.status === "pending") {
    await db
      .update(credentialApplications, { id: applicationKey })
      .set({ status: "approved", tokenId: input.tokenId, updatedAtBlock: input.blockNumber, lastEventTxHash: input.txHash });
  }
  // A replay never resurrects a credential that was already revoked.
  await db
    .insert(credentials)
    .values({
      id: buildCredentialId(input.communityId, input.tokenId),
      communityId: input.communityId,
      tokenId: input.tokenId,
      appId: input.appId,
      courseId: input.courseId.toLowerCase(),
      holder: input.holder.toLowerCase(),
      status: "issued",
      issuedAt: input.occurredAt,
      issuedTxHash: input.txHash,
      issuedBlock: input.blockNumber,
      revokedAt: null,
      revokedTxHash: null,
      revocationReason: null,
      updatedAtBlock: input.blockNumber,
    })
    .onConflictDoNothing();
}

export async function projectCredentialRevoked(
  db: Db,
  input: { communityId: number; tokenId: bigint; metadata: string } & CredentialMeta
) {
  const id = buildCredentialId(input.communityId, input.tokenId);
  const existing = await db.find(credentials, { id });
  if (!existing) return;
  await db.update(credentials, { id }).set({
    status: "revoked",
    revokedAt: input.occurredAt,
    revokedTxHash: input.txHash,
    revocationReason: decodeRevocationReason(input.metadata),
    updatedAtBlock: input.blockNumber,
  });
}

export async function projectCredentialApplicationClosed(
  db: Db,
  input: { communityId: number; appId: bigint; outcome: "rejected" | "withdrawn" } & CredentialMeta
) {
  const id = buildCredentialApplicationId(input.communityId, input.appId);
  const existing = await db.find(credentialApplications, { id });
  if (!existing) return;
  await db.update(credentialApplications, { id }).set({
    status: nextApplicationStatus(existing.status, input.outcome),
    updatedAtBlock: input.blockNumber,
    lastEventTxHash: input.txHash,
  });
}

/** `setCourseVerifier` (SHI-282): the course keeps its row, only the verifier changes. */
export async function projectCourseVerifierUpdated(
  db: Db,
  input: { communityId: number; courseId: string; newVerifier: string } & CredentialMeta
) {
  const id = buildCourseKey(input.communityId, input.courseId);
  const existing = await db.find(credentialCourses, { id });
  if (!existing) return;
  await db
    .update(credentialCourses, { id })
    .set({ verifier: input.newVerifier.toLowerCase(), updatedAtBlock: input.blockNumber, lastEventTxHash: input.txHash, updatedAt: input.occurredAt });
}
