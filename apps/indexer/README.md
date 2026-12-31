# Shift Indexer

Ponder-based indexer for Shift contracts writing to Postgres and exposing GraphQL APIs.

## Persistence Across Restarts

- Use a persistent Postgres volume/database (`DATABASE_URL`) and do not wipe it between runs.
- Start only one indexer process at a time; multiple concurrent starts can race on metadata and cause setup failures.
- If port `42069` is already occupied, Ponder may bind another port and your web app can end up querying a stale instance.

## PONDER_START_BLOCK Behavior

- If `COMMUNITY_REGISTRY_START_BLOCK` is unchanged, the indexer resumes from the latest finalized checkpoint.
- If `COMMUNITY_REGISTRY_START_BLOCK` changes, startup clears Ponder app/status metadata and re-initializes indexing from the new block.
- This is handled by `scripts/prepare-start.js`, executed before `ponder start` and `ponder dev`.

## Required Discovery Environment

- `COMMUNITY_REGISTRY_ADDRESS`: on-chain CommunityRegistry address used as discovery root.
- `COMMUNITY_REGISTRY_START_BLOCK`: replay/backfill start block for registry lifecycle events. Use the deploy block of the
  registry. An earlier block only costs time: the catch-up of a new module never looks further back than this block, and below
  the registry every module counts as without code (`src/rpc/empty-answers.ts` refuses empty answers there).
- `INDEXER_CATCH_UP_MAX_BLOCKS` (default 1,296,000, three days of Base at a block every 0.2 s): the catch-up reads a contract only when it got its
  code at most this many blocks before its registration. Otherwise it reads nothing, the contract counts from its
  registration, and an `unmapped_emitter_alerts` row (`catch-up skipped: ...`) says so. Logs are not counted: a stranger
  who fills the past of a module with events must not erase it.
- `INDEXER_CATCH_UP_MAX_REQUESTS` (default 5,000): the most RPC requests one catch-up makes (`eth_getLogs` and
  `eth_getBlockByNumber`, retries included). Past it, what was read is kept, and an alert names the contract and the last
  block it reached. 5,000 covers the whole block limit at `PONDER_RPC_MAX_BLOCK_RANGE` 450 (2,880 ranges) and about
  2,000 blocks with logs: about 6 minutes at 15 requests a second.
- `INDEXER_CATCH_UP_RETRIES` (default 5) and `INDEXER_CATCH_UP_RETRY_MS` (default 1,000): how many times a request of
  the catch-up that the node fails is asked again, waiting 1 s, then twice as long each time (at most 30 s), before the
  indexer stops and reads the registration again at its next start.
- `PONDER_NETWORK`: a network name of `config/networks.json`. Unset, it is `base_sepolia`; an unknown name stops the start. Each indexer reads one network, so give each network its own database.
- The RPC variable of that network, also named in `config/networks.json` (`RPC_BASE_SEPOLIA`, `RPC_ARBITRUM_SEPOLIA`...). Without it, the public endpoint is used. The start stops when the RPC answers for another chain, or does not answer.

Startup fails fast when the required discovery env vars are missing/invalid.

## RPC Requirements And Tuning

The indexer needs an RPC that serves `eth_getLogs` over historical ranges, and that covers one request for each new
block: Ponder fetches them all, and Base makes a block every 0.2 s, so that is 432,000 requests a day, plus `eth_getLogs`.

A plan that charges by credits is expensive for this, because every block costs credits even when it has no event of
Shift. Staging used 39.9 million Infura credits in 24 hours (measured on 2026-11-23), against the 15 million a day of the
Developer plan. It now uses a provider that charges for each response and accepts 500 blocks per `eth_getLogs`. With
that limit, set:

```bash
PONDER_RPC_MAX_BLOCK_RANGE=450
PONDER_HISTORICAL_MIN_BLOCK_RANGE=449
PONDER_MAX_REQUESTS_PER_SECOND=50
```

Ponder 0.7 first requests a whole historical interval in one `eth_getLogs` and only re-chunks when it
recognises the provider's range error. `src/rpc/get-logs-range-limit.ts` rejects oversized ranges
locally with a `Max range: N` error Ponder understands, so a months-long catchup is split into
`N`-block requests instead of crashing.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PONDER_RPC_MAX_BLOCK_RANGE` | `10000` | Max blocks per `eth_getLogs`. Keep it below the limit of the provider. |
| `PONDER_MAX_REQUESTS_PER_SECOND` | `15` | Ponder's RPC request rate cap. Size it to the provider plan. |
| `PONDER_POLLING_INTERVAL_MS` | `4000` | Realtime head polling interval. Between two polls Ponder fetches every block it missed, so a longer interval does not save requests for blocks. |
| `PONDER_HISTORICAL_MIN_BLOCK_RANGE` | `PONDER_RPC_MAX_BLOCK_RANGE - 1` | Floor for Ponder's historical step size, applied by `patches/@ponder__core@0.7.17.patch`. Ponder targets ~1s per step with a 25-block floor; with a ~1s-latency RPC that pins steps at 25 blocks (hundreds of hours for a months-long gap). |

## Replay And Backfill

1. Set `COMMUNITY_REGISTRY_START_BLOCK` to the desired replay boundary.
2. Run `pnpm --filter @shift/indexer run dev` (or `start`).
3. `scripts/prepare-start.js` clears Ponder app/status metadata when the start block changed.
4. Verify mappings and unmapped telemetry with:
	- `GET /api/discovery/health`

## Values That Postgres Refuses

A contract can emit values that Postgres does not store, and one failed write stops the indexer for every community.
Handlers import `ponder` from `src/ponder.ts`, never from `@/generated`. It does this for every handler:

- Removes the null character from the texts of the event, of `readContract` answers and of what the handler writes.
- Stores the closest value when an amount or a date does not fit its column, and logs a warning. Dates end in 9999.
- Skips the event when an id does not fit (see below): the closest id is another item. An integer column holds an id unless
  `src/store/ids.ts` lists it as an amount; `test/unit/ids.test.ts` asks to decide about a new one.

`test/integration/unstorable-values.test.ts` sends such events to Ponder's own stores over an in-memory Postgres.

## Events That Cannot Be Applied

Any community admin can register any contract, and its events can say anything. `src/ponder.ts` runs every handler so that:

- An event writes all its rows or none. Ponder 0.7 has no transaction for one event, so `src/store/event-rows.ts` holds its
  rows in memory until the handler ends well. Handlers read with SQL only tables that the same event has not written.
- A wrong event is skipped: it changes a row that does not exist, names an id above 2,147,483,647, gives a required column no value, throws
  `InconsistentEvent`, or its contract refuses a read.
- An event whose lists do not match, such as `MultiChoiceOptionsCommitted`, is wrong too.
- Any other failure (the node, a rate limit, the database, a mistake in a handler) stops the indexer, which reads the event
  again when it restarts. `src/rpc/contract-refusal.ts` tells a refusal from a failure of the node.
- A read that the contract ends (a revert, out of gas) is not asked again: `src/rpc/final-contract-answers.ts` gives it a
  code that neither viem nor Ponder retries, so a module that burns all its gas costs one request, not about a minute
  (SHI-361). A rate limit, a timeout, a node that is behind and a 5xx are asked again as before, and are never a refusal.

Each skip logs the error `[indexer] event skipped: it cannot be applied` with the event, contract, transaction, log index,
block and reason. Set an alert on that text. A skip of one of Shift's own contracts is not
expected: suspect a mistake in the indexer, fix it and reindex.

An empty answer of the node (`0x`) says little: a contract without that function gives it, and so does a node that is behind.
`src/rpc/empty-answers.ts` checks it below Ponder's cache, which keeps every answer for ever:

- No result at all is a failure of the node.
- From a contract with code, the call is made again and the second answer counts.
- From an address without code, it is believed only if the node has that block, asked by its hash, and gives the code of the
  registry there. So a module that destroyed itself does not stop the indexer.

It cannot tell a module that destroyed itself from a node that has the block and the registry but lost the code of that module,
nor a contract without the function from a node that fails twice in the same way. The node must accept a block hash in `eth_getCode` and
`eth_call` (EIP-1898). Empty answers kept by versions before this check are still believed. Delete them before a
reindex: `delete from ponder_sync."rpcRequestResults" where result = '0x'`.

Ponder looks for the events of every module in every registered contract. Two modules can have the same event, such as
`InvestorApprovalSet`, so its handlers receive it from both. `resolveOrAlert` ignores it in the handlers of the other
module without a message. Any other event from a contract that has another role leaves an unmapped-emitter alert.

Ponder asks for the logs of the modules in groups of 50 addresses. A contract registered twice, as every ParamController
shared by two communities, could be in two groups, and its repeated logs stopped the sync. The patch of Ponder
(`patches/@ponder__core@0.7.17.patch`) asks for each address once. It needs `pnpm install` after a pull.

Known gaps:

- A draft with options has empty actions: `DraftCreated` carries only the hash of the options, and `getDraft` does not give
  them. They arrive in `multiChoiceBundles` of the proposal when the draft is escalated.
- The registration of a governor whose `token()` reverts, of the timelock or of a module without `communityId()` (older
  deployments) proves nothing: every community that registers it keeps it (`proof` `kept`), from its registration on (no
  catch-up), and an event goes to the community it names, else to the first registration.
- `unmapped_emitter_alerts` can differ between a reindex and live indexing: a reindex reports the early events it ignores.
- `INDEXER_CATCH_UP_MAX_REQUESTS` counts requests, not logs: a proven contract with very many logs can hold its
  registration event for a long time, bounded by that number (about 6 minutes at the default and 15 requests a second).
- A stranger who calls the public functions of a community's module in many blocks before its registration can use up
  that number: the rest of that community's events from before the registration are then not read, and the alert says
  where the catch-up stopped.
- A catch-up the node keeps failing (down, behind, rate limiting, server errors, failures nothing explains) stops the
  indexer at every start, with `[indexer] catch-up stuck` in the log naming the contract, the blocks and the kind of
  failure. Change the RPC (`RPC_BASE_SEPOLIA`...) to go on. It is a visible stall on purpose: skipping would make live
  indexing and a reindex differ without anyone knowing.

### Who a contract belongs to (SHI-359)

Any community admin can register any contract, so a registration counts only when the contract proves that it is of that
community, read at the block of the registration (`src/discovery/module-proof.ts`):

- `communityId()` (25 modules): the registration counts if it names the same community, and is ignored if it names
  another one. ParamController is shared by every community and always counts.
- ShiftGovernor: the membership token of its `token()` says the community.
- ShiftAccessManager: state that only its admin can write. It restricts a function of a module in the registry record of
  the community to a role (`getTargetFunctionRole` is not ADMIN; the functions are `WIRED_FUNCTIONS`, from the access
  matrix), and that module says the community and names it as `authority()`. A decoy module of another community cannot
  get that. The deploy wires the roles after the registration, so the registration waits as `pending:` and is checked
  again at every later registration of the community and at every `TargetFunctionRoleUpdated` of the AccessManager; it
  counts from the event that proves it.
- Safe: its guard is a TreasuryPolicyGuard of the community whose `safe()` is that Safe. Until it has its guard (the
  wizard registers the Safe first) the registration waits as `pending:` and is checked again at the Safe's
  `ChangedGuard` and at the `GuardSet` of the community's TreasuryAdapter, so a stranger who registers it first gets
  nothing.
- InvestorApproval and JuryRandomness are not registry modules: they count only when a module of the community announces
  them, and those modules prove their community.
- A read that the contract refuses is its answer; any other failure stops the indexer, which reads the event again.
- A contract that proved its community (`proof` `proven` in `emitter_mapping_windows`) is never taken by another one: a
  registration of it by another community is ignored. One that proves nothing gives no right over it (the ParamController
  is shared). A registration that is ignored, refused or pending still ends the previous
  contract of that role, as the registry says.

Events of a contract before its registration are never believed. When a contract that proved its community (not one
that is only kept) counts for the first time, in any community and role, its logs from a block before it got its code
up to the registration are read and given to the handlers of that role,
each at its own block (`src/discovery/catch-up.ts`). Live indexing never receives them and a reindex ignores them, so
both give the same rows. That first block is not the exact one: the code is looked for 1,000 blocks before the
registration, then 4,000, 16,000 and so on, down to `COMMUNITY_REGISTRY_START_BLOCK`, and at most 16,000
blocks before the creation are read. The registrations of one block are
read together, so a new community does not hold the events of the others (SHI-449). A contract that counted before is never read again: its logs were indexed then. The ParamController
is read once, at its first registration; the Safe is left out (its registration reads its state). `eth_getLogs` is asked
in ranges below `PONDER_RPC_MAX_BLOCK_RANGE`, one range at a time: each range is read, given to the handlers and dropped
before the next, with one `eth_getBlockByNumber` per block with logs of that range. A failure is read from its HTTP
status and JSON-RPC code (`src/rpc/get-logs-errors.ts`), never from the URL:

- Refused as too much (`Max range: N`, -32005 too many results, -32602, -32614, -32000 "more than N results", HTTP 413):
  the range is split in half down to one block. A block still refused is skipped: the only thing ever skipped.
- Anything else: rate limited, behind or down (HTTP 429 and 503, -32005 with a rate meaning, -32001, -32002, -32007,
  a -32000 about the head or a block not found, read before any size or range, timeouts, no answer), a failure of the
  node (HTTP 500, 502, 504, -32603) or one nothing explains. It is asked again `INDEXER_CATCH_UP_RETRIES` times, then the
  indexer stops with `[indexer] catch-up stuck` and reads the event again at its next start. Never skipped, never split.

Skipped blocks, and a stop at `INDEXER_CATCH_UP_MAX_REQUESTS`, leave one alert (`catch-up incomplete: ...`) naming the
contract. A stop of the indexer in the middle of a catch-up does not resume where it was: at the next start Ponder takes
its tables back to its last checkpoint, which is before the registration, so the catch-up is read again from its start.
Its cost is bounded by `INDEXER_CATCH_UP_MAX_REQUESTS`.

## Compatibility Checks

- ABI/event compatibility: `pnpm --filter @shift/indexer run check:events`
- Schema/query compatibility smoke: `pnpm --filter @shift/indexer run check:compat`

## Reorg/Replay Resilience Note

The local test harness validates replay idempotency invariants (stable attribution and no duplicate rows) using log-derived deterministic IDs.
Full chain reorg simulation is not currently available in this local harness.
