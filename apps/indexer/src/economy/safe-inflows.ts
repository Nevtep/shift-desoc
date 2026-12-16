import { emitterMappingActive, treasuryInflows, treasurySafe } from "../../ponder.schema";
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
 * one handler per event, so each cause's own handler fans out here). One row per movement: a protocol event relabels the
 * plain transfer it explains (matched on tx, token, recipient and amount), so nothing is counted twice, while equal
 * movements in one transaction take numbered rows. Each log is recognised on replay.
 */
export const recordTreasuryInflow = async (context: any, event: any, input: InflowInput) => {
  if (input.amount <= 0n) return;
  const safe = await context.db.find(treasurySafe, { communityId: input.communityId });
  const to = input.to.toLowerCase();
  if (!safe?.safe || safe.safe !== to) return;
  // The custody row keeps a retired Safe when the new treasuryVault is not a Safe: only the active mapping counts.
  const active = await context.db.find(emitterMappingActive, { emitterAddress: to });
  if (active?.moduleKey !== "TREASURY_VAULT" || active.communityId !== input.communityId) return;
  const token = input.token ? input.token.toLowerCase() : null;
  const logIndex = Number(event.log.logIndex);
  const isTransfer = input.kind === "token_transfer";
  const values = {
    communityId: input.communityId,
    kind: input.kind,
    token,
    amount: input.amount,
    from: input.from ? input.from.toLowerCase() : null,
    to,
    txHash: String(event.transaction.hash),
    blockNumber: BigInt(event.block.number),
    logIndex,
    causeLogIndex: isTransfer ? null : logIndex,
    at: toDate(BigInt(event.block.timestamp)),
  };
  const baseId = `${values.txHash.toLowerCase()}:${token ?? "native"}:${to}:${input.amount}`;
  // The nearest preceding unexplained transfer from the same sender: the one a cause log explains.
  let unexplained: { id: string; logIndex: number } | null = null;
  for (let n = 0; ; n += 1) {
    const id = n === 0 ? baseId : `${baseId}:${n}`;
    const row = await context.db.find(treasuryInflows, { id });
    if (!row) {
      if (unexplained) {
        await context.db.update(treasuryInflows, { id: unexplained.id }).set({ kind: input.kind, causeLogIndex: logIndex });
      } else {
        await context.db.insert(treasuryInflows).values({ id, ...values });
      }
      return;
    }
    const sameSender = row.from === values.from;
    if (isTransfer) {
      if (row.logIndex === logIndex) return;
      // A cause recorded first (its own log is all the row has) takes this transfer.
      if (sameSender && row.causeLogIndex === row.logIndex && row.token !== null) {
        await context.db.update(treasuryInflows, { id }).set({ logIndex });
        return;
      }
    } else {
      if (row.causeLogIndex === logIndex) return;
      const precedes = sameSender && row.causeLogIndex == null && row.logIndex < logIndex;
      if (precedes && (!unexplained || row.logIndex > unexplained.logIndex)) unexplained = { id, logIndex: row.logIndex };
    }
  }
};
