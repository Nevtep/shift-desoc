import { treasuryInflows, treasurySafe } from "../../ponder.schema";
import { toDate } from "./api-utils";

export type InflowInput = {
  communityId: number;
  kind: "investor_entry" | "tranche_release" | "revenue_share" | "token_transfer" | "native";
  token: string | null;
  amount: bigint;
  from: string | null;
  /** Where the money went. Recorded only when it is the community's Safe. */
  to: string;
};

/**
 * Money that reached the community Safe. Called from the handler of whichever event explains the inflow (Ponder allows
 * one handler per event, so each cause's own handler fans out here). The row id is the movement (tx, token, recipient,
 * amount): the plain token transfer and the protocol event that explains it are the same money, so the specific kind
 * replaces the generic one and nothing is counted twice, while two different amounts in one transaction stay two rows.
 */
export const recordTreasuryInflow = async (context: any, event: any, input: InflowInput) => {
  if (input.amount <= 0n) return;
  const safe = await context.db.find(treasurySafe, { communityId: input.communityId });
  const to = input.to.toLowerCase();
  if (!safe?.safe || safe.safe !== to) return;
  const token = input.token ? input.token.toLowerCase() : null;
  const values = {
    communityId: input.communityId,
    kind: input.kind,
    token,
    amount: input.amount,
    from: input.from ? input.from.toLowerCase() : null,
    to,
    txHash: String(event.transaction.hash),
    blockNumber: BigInt(event.block.number),
    logIndex: Number(event.log.logIndex),
    at: toDate(BigInt(event.block.timestamp)),
  };
  const id = `${values.txHash.toLowerCase()}:${token ?? "native"}:${to}:${input.amount}`;
  const row = context.db.insert(treasuryInflows).values({ id, ...values });
  // A generic token transfer is the weakest label: a specific cause logged for the same movement replaces it.
  if (input.kind === "token_transfer") await row.onConflictDoNothing();
  else await row.onConflictDoUpdate({ kind: input.kind });
};
