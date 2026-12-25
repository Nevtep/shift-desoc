export type DeployErrorKey =
  | "gasLimit"
  | "userRejected"
  | "insufficientFunds"
  | "nonce"
  | "chainMismatch"
  | "otherAccount"
  | "communityIdTaken"
  | "chainEvents"
  | "generic";

/** `account`: the one to select, for `otherAccount`. */
export type DescribedDeployError = { key: DeployErrorKey; detail: string; account?: string };

const MAX_DETAIL = 500;

/** Collect the message of the error and its cause chain (bounded). */
function collectMessages(error: unknown): string {
  if (typeof error === "string") return error;
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current; depth += 1) {
    if (typeof current === "string") {
      parts.push(current);
      break;
    }
    const e = current as { shortMessage?: unknown; details?: unknown; message?: unknown; cause?: unknown };
    for (const field of [e.shortMessage, e.details, e.message]) {
      if (typeof field === "string" && field) parts.push(field);
    }
    current = e.cause;
  }
  return parts.join(" | ");
}

/** Drop the call dump (arguments, bytecode, docs) and cap the length: only the reason stays. */
function sanitize(raw: string): string {
  const cut = raw.split(/\s(?:Contract Call:|Request Arguments:|Docs:|Version:)/)[0];
  return cut.replace(/0x[0-9a-fA-F]{66,}/g, "0x…").slice(0, MAX_DETAIL).trim();
}

export function describeDeployError(error: unknown): DescribedDeployError {
  const raw = collectMessages(error);
  const text = raw.toLowerCase();
  const detail = sanitize(raw);
  const account = /(?:not using the account|no está usando la cuenta) (0x[0-9a-fA-F]{40})/.exec(raw)?.[1];
  if (account) return { key: "otherAccount", detail, account };
  let key: DeployErrorKey = "generic";
  if (/eth_getlogs/.test(text)) key = "chainEvents";
  else if (/gas limit too high|exceeds (?:the )?(?:transaction )?gas cap|gas limit exceeds|exceeds max transaction gas/.test(text)) key = "gasLimit";
  else if (/user rejected|user denied|rejected the request|request rejected/.test(text)) key = "userRejected";
  else if (/community id mismatch/.test(text)) key = "communityIdTaken";
  else if (/insufficient funds/.test(text)) key = "insufficientFunds";
  else if (/nonce too low|replacement transaction underpriced|nonce has already been used/.test(text)) key = "nonce";
  else if (/does not match the target chain|chain mismatch|wrong network|another network|otra red/.test(text)) key = "chainMismatch";
  return { key, detail: key === "generic" ? detail.replace(/\(.*$/s, "").trim() : detail };
}
