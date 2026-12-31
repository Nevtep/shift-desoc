import { verifierEvents, verifiers } from "../../ponder.schema";

// `db` is Ponder's context.db; typed loosely like the other projection helpers in this indexer.
type Db = any;

export type VerifierStatus = "ACTIVE" | "BANNED" | "NOT_ELIGIBLE";

export type VerifierEventKind = "GRANTED" | "REVOKED" | "POWER_ADJUSTED" | "SET_UPDATED" | "BANNED" | "UNBANNED" | "ADDED" | "REMOVED";

export type EventMeta = {
  txHash: string;
  logIndex: number;
  blockNumber: bigint;
  occurredAt: Date;
};

export const buildVerifierId = (communityId: number, verifier: string) => `${communityId}:${verifier.toLowerCase()}`;
export const buildVerifierEventId = (txHash: string, logIndex: number) => `${txHash.toLowerCase()}:${logIndex}`;

export function deriveVerifierStatus(row: { power: bigint; isBanned: boolean }): VerifierStatus {
  if (row.isBanned) return "BANNED";
  return row.power > 0n ? "ACTIVE" : "NOT_ELIGIBLE";
}

const evidence = (name: string, meta: EventMeta) => ({
  lastEventName: name,
  lastEventTxHash: meta.txHash,
  lastEventBlock: meta.blockNumber,
  updatedAt: meta.occurredAt,
});

async function recordEvent(
  db: Db,
  input: {
    communityId: number;
    verifier: string | null;
    kind: VerifierEventKind;
    amount?: bigint | null;
    oldPower?: bigint | null;
    newPower?: bigint | null;
    verifierCount?: bigint | null;
    totalPower?: bigint | null;
    reasonCid?: string | null;
  } & EventMeta & { suffix?: number }
) {
  const logIndex = input.logIndex;
  // Ban events can name several offenders in one log; the kind+verifier keeps their ids distinct.
  const baseId = buildVerifierEventId(input.txHash, logIndex);
  const id = input.verifier && (input.kind === "BANNED") ? `${baseId}:${input.verifier.toLowerCase()}` : baseId;
  await db
    .insert(verifierEvents)
    .values({
      id,
      communityId: input.communityId,
      verifier: input.verifier ? input.verifier.toLowerCase() : null,
      kind: input.kind,
      amount: input.amount ?? null,
      oldPower: input.oldPower ?? null,
      newPower: input.newPower ?? null,
      verifierCount: input.verifierCount ?? null,
      totalPower: input.totalPower ?? null,
      reasonCid: input.reasonCid ?? null,
      txHash: input.txHash,
      logIndex,
      blockNumber: input.blockNumber,
      occurredAt: input.occurredAt,
    })
    .onConflictDoNothing();
}

export type PowerChangeInput = EventMeta & {
  communityId: number;
  verifier: string;
  amount: bigint;
  reasonCid: string;
};

export async function projectVerifierGranted(db: Db, input: PowerChangeInput) {
  await db
    .insert(verifiers)
    .values({
      id: buildVerifierId(input.communityId, input.verifier),
      communityId: input.communityId,
      verifier: input.verifier.toLowerCase(),
      power: input.amount,
      isBanned: false,
      banReasonCid: null,
      ...evidence("VerifierGranted", input),
    })
    .onConflictDoUpdate((row: { power: bigint }) => ({
      power: row.power + input.amount,
      ...evidence("VerifierGranted", input),
    }));
  await recordEvent(db, { ...input, kind: "GRANTED" });
}

export async function projectVerifierRevoked(db: Db, input: PowerChangeInput) {
  await db
    .insert(verifiers)
    .values({
      id: buildVerifierId(input.communityId, input.verifier),
      communityId: input.communityId,
      verifier: input.verifier.toLowerCase(),
      power: 0n,
      isBanned: false,
      banReasonCid: null,
      ...evidence("VerifierRevoked", input),
    })
    .onConflictDoUpdate((row: { power: bigint }) => ({
      power: row.power > input.amount ? row.power - input.amount : 0n,
      ...evidence("VerifierRevoked", input),
    }));
  await recordEvent(db, { ...input, kind: "REVOKED" });
}

export async function projectVerifierPowerAdjusted(
  db: Db,
  input: EventMeta & { communityId: number; verifier: string; oldPower: bigint; newPower: bigint; reasonCid: string }
) {
  await recordEvent(db, { ...input, kind: "POWER_ADJUSTED" });
}

export async function projectVerifierSetUpdated(
  db: Db,
  input: EventMeta & { communityId: number; verifierCount: bigint; totalPower: bigint; reasonCid: string }
) {
  await recordEvent(db, { ...input, verifier: null, kind: "SET_UPDATED" });
}

export async function projectVerifiersBanned(
  db: Db,
  input: EventMeta & { communityId: number; offenders: string[]; reasonCid: string }
) {
  for (const offender of input.offenders) {
    await db
      .insert(verifiers)
      .values({
        id: buildVerifierId(input.communityId, offender),
        communityId: input.communityId,
        verifier: offender.toLowerCase(),
        power: 0n,
        isBanned: true,
        banReasonCid: input.reasonCid,
        ...evidence("VerifiersBanned", input),
      })
      .onConflictDoUpdate({ isBanned: true, banReasonCid: input.reasonCid, ...evidence("VerifiersBanned", input) });
    await recordEvent(db, {
      ...input,
      verifier: offender,
      kind: "BANNED",
    });
  }
}

export async function projectVerifierUnbanned(
  db: Db,
  input: EventMeta & { communityId: number; verifier: string; reasonCid: string }
) {
  await db
    .insert(verifiers)
    .values({
      id: buildVerifierId(input.communityId, input.verifier),
      communityId: input.communityId,
      verifier: input.verifier.toLowerCase(),
      power: 0n,
      isBanned: false,
      banReasonCid: null,
      ...evidence("VerifierUnbanned", input),
    })
    .onConflictDoUpdate({ isBanned: false, banReasonCid: null, ...evidence("VerifierUnbanned", input) });
  await recordEvent(db, { ...input, kind: "UNBANNED" });
}

/**
 * Incremental roster changes (SHI-298): `addVerifier`/`removeVerifier` mint or burn the power token in the same tx, so
 * the balance is already projected from VerifierGranted/VerifierRevoked. These rows only add the roster audit trail.
 */
export async function projectVerifierAdded(db: Db, input: EventMeta & { communityId: number; verifier: string; power: bigint; reasonCid: string }) {
  await recordEvent(db, { ...input, kind: "ADDED", amount: input.power });
}

export async function projectVerifierRemoved(db: Db, input: EventMeta & { communityId: number; verifier: string; powerBurned: bigint; reasonCid: string }) {
  await recordEvent(db, { ...input, kind: "REMOVED", amount: input.powerBurned });
}
