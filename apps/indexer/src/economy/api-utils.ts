export const toDate = (timestamp: bigint) => new Date(Number(timestamp) * 1000);

export const parseCommunityId = (raw: string | undefined): number | null => {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

/** A safe integer from a query string value, or the fallback for blank, fractional, non-finite or unsafe input. */
const safeIntegerOr = (raw: string | undefined, fallback: number): number => {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : fallback;
};

export const parsePage = (limitRaw: string | undefined, offsetRaw: string | undefined) => {
  const limit = Math.min(Math.max(safeIntegerOr(limitRaw, 50), 1), 200);
  const offset = Math.max(safeIntegerOr(offsetRaw, 0), 0);
  return { limit, offset };
};

/** BigInt-safe JSON: bigint columns are serialized as decimal strings. */
export const serialize = <T>(row: T): T =>
  JSON.parse(JSON.stringify(row, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
