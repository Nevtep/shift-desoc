/**
 * What an eth_getLogs failure means (SHI-359), read from its HTTP status and JSON-RPC code. Words are read only where a
 * code means two things, and only in the node's own message: never the URL, which viem puts in its error message.
 *
 * - `limit`: the node refuses that much (a range, a count or a size). Ask for less; the only failure that may skip a block.
 * - `transient`: the node is down, slow, behind or rate limiting.
 * - `server`: the node failed on it (500, 502, 504, -32603).
 * - `unknown`: nothing says which.
 *
 * Only `limit` changes what is asked. The others are asked again and then stop the indexer (src/discovery/catch-up.ts):
 * an event is never skipped for a failure that may pass.
 */
export type GetLogsFailure = "transient" | "limit" | "server" | "unknown";

type Facts = { statuses: number[]; codes: number[]; names: string[]; texts: string[]; systemCodes: string[] };

const factsOf = (error: unknown): Facts => {
  const facts: Facts = { statuses: [], codes: [], names: [], texts: [], systemCodes: [] };
  for (let cause: any = error, depth = 0; cause && depth < 10; cause = cause.cause, depth++) {
    if (typeof cause.status === "number") facts.statuses.push(cause.status);
    if (typeof cause.code === "number") facts.codes.push(cause.code);
    if (typeof cause.code === "string") facts.systemCodes.push(cause.code);
    if (typeof cause.name === "string") facts.names.push(cause.name);
    // viem's own message holds the URL and the request: its `details` is what the node said
    const viem = typeof cause.shortMessage === "string";
    const text = typeof cause.details === "string" ? cause.details : viem ? "" : String(cause.message ?? "");
    if (text) facts.texts.push(text);
  }
  return facts;
};

const RATE = /\brate\b|\btoo many requests\b|\brequest limit\b/i;
const TOO_MUCH = /\bmore than \d+ results\b|\bresponse size\b|\btoo many results\b|\brange\b/i;

export const classifyGetLogsError = (error: unknown): GetLogsFailure => {
  const { statuses, codes, names, texts, systemCodes } = factsOf(error);
  const said = texts.join(" | ");
  const code = (value: number) => codes.includes(value);
  const status = (...values: number[]) => statuses.some((one) => values.includes(one));

  if (/\bMax range: \d+/.test(said)) return "limit"; // src/rpc/get-logs-range-limit.ts, before the node
  // A node behind the block, before any reading of size or range: a lagging node is never taken for a limit
  if (/\bbeyond\b|\bhead\b|\b(block|header)\b.*\bnot found\b|\bunknown block\b/i.test(said)) return "transient";
  if (status(429) || code(429) || code(-32007) || code(-32001) || code(-32002)) return "transient";
  if (code(-32005)) return RATE.test(said) ? "transient" : "limit"; // Infura: rate limit or too many results
  if (status(413) || code(-32602) || code(-32614)) return "limit";
  if (code(-32000) && TOO_MUCH.test(said)) return "limit"; // geth: "query returned more than 10000 results"
  if (status(500, 502, 504) || code(-32603)) return "server";
  if (status(503) || names.includes("TimeoutError")) return "transient";
  if (systemCodes.some((one) => /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|UND_ERR_\w+)$/.test(one))) return "transient";
  if (names.includes("HttpRequestError") && statuses.length === 0) return "transient"; // no answer at all
  return "unknown";
};
