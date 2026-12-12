import { and, desc, eq } from "@ponder/core";
import { readDb } from "../db/read";
import { ponder } from "@/generated";

import { delegateVotes, voteDelegations } from "../../ponder.schema";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { parseCommunityId, parsePage, serialize, toDate } from "../economy/api-utils";
import { buildDelegationId, reduceDelegateVotes, reduceDelegation, type DelegateVotesState, type DelegationState } from "./delegation";

const meta = (event: any) => ({ blockNumber: BigInt(event.block.number), txHash: String(event.transaction.hash) });

ponder.on("MembershipTokenERC20Votes:DelegateChanged", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "MembershipTokenERC20Votes");
  if (!resolved) return;
  const id = buildDelegationId(resolved.communityId, String(event.args.delegator));
  const rows = await readDb(context.db).select().from(voteDelegations).where(eq(voteDelegations.id, id)).limit(1);
  const current: DelegationState | null = rows[0]
    ? { communityId: rows[0].communityId, delegator: rows[0].delegator, delegatee: rows[0].delegatee, updatedAtBlock: rows[0].updatedAtBlock, lastEventTxHash: rows[0].lastEventTxHash }
    : null;
  const state = reduceDelegation(current, {
    communityId: resolved.communityId,
    delegator: String(event.args.delegator),
    delegatee: String(event.args.toDelegate),
    ...meta(event),
  });
  const values = { delegatee: state.delegatee, updatedAtBlock: state.updatedAtBlock, lastEventTxHash: state.lastEventTxHash, updatedAt: toDate(BigInt(event.block.timestamp)) };
  await context.db
    .insert(voteDelegations)
    .values({ id, communityId: state.communityId, delegator: state.delegator, ...values })
    .onConflictDoUpdate(values);
});

ponder.on("MembershipTokenERC20Votes:DelegateVotesChanged", async ({ event, context }) => {
  const resolved = await resolveOrAlert(context, event, "MembershipTokenERC20Votes");
  if (!resolved) return;
  const id = buildDelegationId(resolved.communityId, String(event.args.delegate));
  const rows = await readDb(context.db).select().from(delegateVotes).where(eq(delegateVotes.id, id)).limit(1);
  const current: DelegateVotesState | null = rows[0]
    ? { communityId: rows[0].communityId, delegate: rows[0].delegate, votes: rows[0].votes, updatedAtBlock: rows[0].updatedAtBlock, lastEventTxHash: rows[0].lastEventTxHash }
    : null;
  const state = reduceDelegateVotes(current, {
    communityId: resolved.communityId,
    delegate: String(event.args.delegate),
    previousVotes: event.args.previousVotes as bigint,
    newVotes: event.args.newVotes as bigint,
    ...meta(event),
  });
  const values = { votes: state.votes, updatedAtBlock: state.updatedAtBlock, lastEventTxHash: state.lastEventTxHash, updatedAt: toDate(BigInt(event.block.timestamp)) };
  await context.db
    .insert(delegateVotes)
    .values({ id, communityId: state.communityId, delegate: state.delegate, ...values })
    .onConflictDoUpdate(values);
});

ponder.get("/communities/:communityId/delegations", async (c) => {
  const communityId = parseCommunityId(c.req.param("communityId"));
  if (!communityId) return c.json({ error: "invalid community id" }, 400);
  const account = c.req.query("account")?.toLowerCase();
  const { limit, offset } = parsePage(c.req.query("limit"), c.req.query("offset"));
  const delegationConds = [eq(voteDelegations.communityId, communityId)];
  if (account) delegationConds.push(eq(voteDelegations.delegator, account));
  const delegations = await c.db
    .select()
    .from(voteDelegations)
    .where(and(...delegationConds))
    .orderBy(desc(voteDelegations.updatedAtBlock))
    .limit(limit)
    .offset(offset);
  const voteConds = [eq(delegateVotes.communityId, communityId)];
  if (account) voteConds.push(eq(delegateVotes.delegate, account));
  const votes = await c.db
    .select()
    .from(delegateVotes)
    .where(and(...voteConds))
    .orderBy(desc(delegateVotes.votes))
    .limit(limit)
    .offset(offset);
  return c.json(serialize({ communityId, delegations, votes, nextOffset: offset + delegations.length }));
});
