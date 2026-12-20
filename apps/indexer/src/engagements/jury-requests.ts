import { desc, inArray } from "@ponder/core";

import { juryRequestRefs, juryRequests } from "../../ponder.schema";
import { findRow } from "../store/find-row";
import { decodeSelectionId } from "../verifiers/selection-id";

// `db` is Ponder's context.db; typed loosely like the other projection helpers in this indexer.
type Db = any;

export type JuryRequestRow = typeof juryRequests.$inferSelect;
export type JuryKind = "engagement" | "appeal";

export const juryStatuses = ["WAITING_NUMBER", "NUMBER_RECEIVED", "ASSIGNED", "CLOSED_WITHOUT_JURY"] as const;
export type JuryStatus = (typeof juryStatuses)[number];

type Fact = "numberReceivedAt" | "assignedAt" | "resolvedAt";

/**
 * NUMBER_RECEIVED is exactly "anyone can call `finishAssignment`": with a number, the contract either assigns the jury,
 * or finds the work or the appeal resolved, or fails and keeps the number.
 */
export const deriveJuryStatus = (row: Pick<JuryRequestRow, Fact>): JuryStatus => {
  if (row.assignedAt) return "ASSIGNED";
  if (row.resolvedAt) return "CLOSED_WITHOUT_JURY";
  return row.numberReceivedAt ? "NUMBER_RECEIVED" : "WAITING_NUMBER";
};

/** Keyed by contract and not by community: a replaced Engagements still finishes its juries, and ids restart in the new one. */
export const buildJuryId = (engagementsAddress: string, kind: JuryKind, subjectId: number) =>
  `${engagementsAddress.toLowerCase()}:${kind}:${subjectId}`;
const buildRefId = (randomness: string, requestId: bigint) => `${randomness.toLowerCase()}:${requestId}`;

export async function projectJuryRequested(
  db: Db,
  input: Omit<JuryRequestRow, "id" | "status" | "assignedTxHash" | Fact>
) {
  const id = buildJuryId(input.engagementsAddress, input.appealId === null ? "engagement" : "appeal", input.appealId ?? input.engagementId);
  await db
    .insert(juryRequests)
    .values({ ...input, id, status: "WAITING_NUMBER", numberReceivedAt: null, assignedAt: null, assignedTxHash: null, resolvedAt: null })
    .onConflictDoNothing();

  // Any community can register a contract that names the request of another one, so a request can have several juries.
  const refId = buildRefId(input.randomness, input.requestId);
  const juryIds: string[] = (await findRow(db, juryRequestRefs, refId))?.juryIds ?? [];
  if (juryIds.includes(id)) return;
  const next = { juryIds: [...juryIds, id] };
  await db.insert(juryRequestRefs).values({ id: refId, ...next }).onConflictDoUpdate(next);
}

/** Writes a date once. Juries without a request (drawn before SHI-348) have no row. */
async function recordFact(db: Db, id: string, fact: Fact, at: Date, more: Partial<JuryRequestRow> = {}) {
  const row: JuryRequestRow | null = await findRow(db, juryRequests, id);
  if (!row || row[fact]) return;
  await db.update(juryRequests, { id }).set({ ...more, [fact]: at, status: deriveJuryStatus({ ...row, [fact]: at }) });
}

/** `NumberReceived` is indexed on any address: only a request some jury named counts. */
export async function projectNumberReceived(db: Db, input: { randomness: string; requestId: bigint; selectionId: bigint; at: Date }) {
  const selection = decodeSelectionId(input.selectionId);
  const ref = await findRow(db, juryRequestRefs, buildRefId(input.randomness, input.requestId));
  if (!selection || !ref) return;
  const subject = selection.kind === "appeal" ? `:appeal:${selection.appealId}` : `:engagement:${selection.engagementId}`;
  for (const id of ref.juryIds as string[]) {
    if (id.endsWith(subject)) await recordFact(db, id, "numberReceivedAt", input.at);
  }
}

type SubjectInput = { engagementsAddress: string; kind: JuryKind; subjectId: number; at: Date };

export const projectJuryAssigned = (db: Db, input: SubjectInput & { txHash: string }) =>
  recordFact(db, buildJuryId(input.engagementsAddress, input.kind, input.subjectId), "assignedAt", input.at, { assignedTxHash: input.txHash });

export const projectJurySubjectResolved = (db: Db, input: SubjectInput) =>
  recordFact(db, buildJuryId(input.engagementsAddress, input.kind, input.subjectId), "resolvedAt", input.at);

/** What the API serves of a request. */
export const toJuryRequest = ({ id: _id, engagementKey: _key, ...request }: JuryRequestRow) => request;

/** Reader of the requests of some engagements (by `engagements.id`) and of their appeals, for the API routes. */
export async function readJuryRequests(c: { db: any }, engagementKeys: string[]) {
  const rows: JuryRequestRow[] =
    engagementKeys.length === 0
      ? []
      : await c.db
          .select()
          .from(juryRequests)
          .where(inArray(juryRequests.engagementKey, engagementKeys))
          .orderBy(desc(juryRequests.requestedAtBlock));
  // The newest one: with a replaced Engagements, ids restart and the engagement row is the one of the new contract.
  return (engagementKey: string, appealId: number | null = null) => {
    const row = rows.find((r) => r.engagementKey === engagementKey && r.appealId === appealId);
    return row ? toJuryRequest(row) : null;
  };
}
