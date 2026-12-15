/** `Engagements.APPEAL_SELECTION_BASE`: VerifierManager stores appeal panels under this offset + appealId. */
export const APPEAL_SELECTION_BASE = 1n << 128n;

// Engagement and appeal ids are Postgres `integer` columns.
const MAX_ID = 2_147_483_647n;

export type SelectionRef = { kind: "engagement"; engagementId: number } | { kind: "appeal"; appealId: number };

/** What a VerifierManager selection id refers to; null when no column can hold it (never rounded, never throws). */
export function decodeSelectionId(selectionId: bigint): SelectionRef | null {
  const isAppeal = selectionId >= APPEAL_SELECTION_BASE;
  const id = isAppeal ? selectionId - APPEAL_SELECTION_BASE : selectionId;
  if (id > MAX_ID) return null;
  return isAppeal ? { kind: "appeal", appealId: Number(id) } : { kind: "engagement", engagementId: Number(id) };
}
