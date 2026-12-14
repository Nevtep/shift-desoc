import { treasuryInflows } from "../../ponder.schema";
import { toDate } from "./api-utils";

/**
 * Money that reached the community treasury. Called from the handler of whichever event explains the inflow
 * (Ponder allows one handler per event, so the cause's own handler fans out here).
 */
export const recordTreasuryInflow = async (
  context: any,
  event: any,
  communityId: number,
  kind: string,
  token: string | null,
  amount: bigint,
  from: string | null,
  to: string
) => {
  const id = `${String(event.transaction.hash).toLowerCase()}:${token?.toLowerCase() ?? "native"}:${to.toLowerCase()}`;
  const values = {
    communityId,
    kind,
    token: token ? token.toLowerCase() : null,
    amount,
    from: from ? from.toLowerCase() : null,
    to: to.toLowerCase(),
    txHash: String(event.transaction.hash),
    blockNumber: BigInt(event.block.number),
    at: toDate(BigInt(event.block.timestamp)),
  };
  // A generic token transfer is the weakest label: a specific cause (revenue share) logged in the same tx replaces it.
  if (kind === "token_transfer") await context.db.insert(treasuryInflows).values({ id, ...values }).onConflictDoNothing();
  else await context.db.insert(treasuryInflows).values({ id, ...values }).onConflictDoUpdate({ kind });
};
