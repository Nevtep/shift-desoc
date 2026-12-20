# SHI-349 Deploy Shift on another EVM network with configuration only

Linear: SHI-349 (Improvement, Shift Protocol). Branch `imp/SHI-349/any-evm-network`, cut from SHI-352. Tests: `pnpm hh:test`, `pnpm --filter @shift/web test:unit`, `pnpm --filter @shift/indexer run test:unit`, `test:integration`, `check:events`, `check:compat`.
Objective: move a new deployment to another EVM network, Arbitrum first, by changing environment variables. Base Sepolia stays the default, and the final network is not decided.

Marks: **[issue]** scope or acceptance criterion of the issue; **[comment]** from its comment about time windows; **[design]** chosen here to make it work.

## Problem and evidence

Checked at `9422d96d`.

- No contract names a network, and none uses `block.number`. No contract changes.
- Manager: `apps/web/lib/chains/registry.ts` is its own list. `packages/shared/src/wagmi.ts`, `apps/web/lib/contracts.ts`, `lib/treasury/safe-wallet-link.ts` and two texts in `lib/i18n.ts` name Base Sepolia or keep another list.
- Indexer: `ponder.config.ts` accepts `base` and `base_sepolia`. `src/index.ts` (twice), `src/positions/position-handlers.ts`, `src/membership/member-handlers.ts` and `scripts/prepare-start.js` repeat the RPC choice, and all of them fall back to Base Sepolia for any other name.
- Scripts: `hardhat.config.ts` lists the networks. `community-deploy-lib.ts`, `factory-deploy.ts` and `bump-nonce.ts` each have the Base Sepolia fee caps. Networks without caps are not limited.
- `apps/web/lib/deploy/jury-vrf.json` has the Chainlink settings by network, and `packages/contracts/src/networks.ts` has one more list, with Base Sepolia as the fallback.
- The proposal allowlist is called `base-sepolia-v1`, although it lists function signatures.

## Specs

### One list

- S1 [issue] One list of networks is shared by scripts, indexer and Manager: id, name, explorer, RPC variable, currency, Safe prefix, randomness provider, fee caps and whether it is a production network. [design] It is `config/networks.json`, next to `config/safe-deployments.json`: all three import JSON without a build step. What it replaces is deleted.
- S2 [issue] The list has Arbitrum One and Arbitrum Sepolia. Base Sepolia stays the default.
- S3 [issue] Scripts, indexer and Manager read that list. An unknown network fails with a clear error and never falls back to Base.
- S4 [issue] Production networks keep the protections they have today: they are never reachable unless enabled explicitly. In the scripts, the deploy keeps refusing them.
- S5 [issue] A check fails when a network id, address or explorer is written anywhere else, like the one the Manager already has.
- S6 [design] The proposal allowlist profile has a name that does not mention a network.

### Same behaviour on Base Sepolia

- S7 [issue] With Base Sepolia selected, or with the environment variables that exist today, everything behaves as before. No variable is renamed.

### Deploy on another network

- S8 [issue] Moving a new deployment from Base Sepolia to Arbitrum Sepolia needs environment variables only, no code change.
- S9 [issue] The deploy scripts, the indexer and the Manager start with Arbitrum Sepolia selected in a local test, without sending transactions.
- S10 [issue] An unknown or disabled network is refused in all three.
- S11 [design] Each network where the scripts can send has its own fee caps, with the reason. The scripts refuse to send where there are none.
- S12 [design] A contract that the deploy needs and the network does not have stops it before the first transaction, with a message that names it.
- S13 [design] Every gas constant of the scripts, the wizard and the jury draw is checked against how Arbitrum counts gas.

### Time windows

- S14 [comment] The windows of `useMyDeployedCommunities.ts` and `useDeployResume.ts` are expressed in time, or start at the block of the deployment. The role history of the Manager (`role-history.ts`, `steady-client.ts`, the handoff page) moved to SHI-348 (L4).
  - [coordinator, L9] The Manager says that the data of the indexer is late after 200 seconds (`apps/indexer/src/engagements/readiness.ts`), and the list of delayed operations covers about 4.6 days (`apps/web/lib/access-delay/operations.ts`), as they did with blocks of 2 s.
- S15 [comment] The scripts read the role history in fewer or parallel requests, with a small limit.
- S16 [comment] A deployment paused for a few days can still be resumed.

### Guide

- S17 [issue] A guide in English and Spanish: how to deploy on a new network. It says that nobody has deployed on Arbitrum.

### After the first verification (L11)

- S18 [verifier 1] Every script that sends transactions refuses production networks, with the guard of the deploy scripts. The benchmark pays at most the fee caps of the list.
- S19 [verifier 2] The searches of events of the Manager adapt to what the node accepts. When that is not reasonable, a message names the variable for a better RPC, and the guide says which limit the RPC needs.
- S20 [verifier 3] The order of `NEXT_PUBLIC_CHAIN_IDS` never applies the contract addresses to a production network.
- S21 [verifier 4] The check against hardcoded networks also covers `84532n`, hexadecimal and underscore ids, and imports of `viem/chains`.
- S22 [verifier 5] The indexer stops at start when its RPC is of another network. A node that does not answer is not taken for a wrong network.
- S23 [verifier 6, 7] The public RPC of Ethereum answers, and the guide is right about `HARDHAT_NETWORK` and the gas of the missing Safe contract.
- S24 [verifier 8] No write of the Manager reaches a network other than the one it was read and simulated on.
- S25 [coordinator] A malformed RPC address stops the Manager only when its network is enabled.
- S26 [coordinator, L12] The scripts read the whole role history with nodes that serve 500 or 200 blocks per query: parts of the size the node accepts, a few at a time, from the block of the deployment, with progress and the advice of another RPC above about 10 minutes. No block is left out, and an incomplete history never passes. One reader for scripts and Manager.

### After the second verification (L14)

- S27 [coordinator 1, 4] The role history counts as complete only with the first grants of both constructors. When the node keeps no old state, the reason says so.
- S28 [coordinator 2, 3] FINALIZE reads the new grants again right before the deployer gives its powers up. After the handoff, an unread history only warns in the page; before it, it blocks.
- S29 [coordinator 5] The start of the indexer asks a node that does not answer a few times. A wrong network stops it at once.
- S30 [coordinator 6] `scripts/legacy/working-e2e-test.ts` refuses production networks.
- S31 [coordinator 7, 8] The README sizes the RPC plan with blocks of 0.2 s, and the test of a long read is far from its time limit.

### Last round (L15)

- S32 [coordinator 1] The handoff of the scripts and the steps of the "Move to governance" page read the new grants again right before each irreversible step, and stop if another wallet got a power of the timelock or a role of the jury draw. An interrupted handoff can still finish.
- S33 [coordinator 3] Every script of `scripts/legacy` that can send refuses production networks. None is deleted or repaired.
- S34 [coordinator 4] The FINALIZE tests do not wait for real seconds.
- S35 [coordinator, correction] The README of the indexer says what the RPC plan has to cover, with the measured use of Infura and the values for a limit of 500 blocks.

### After the verification of `f5316dd1` (L16)

- S36 [coordinator 1] Every transaction of a script stays within both fee limits of its network, whatever the node suggests and also without a fee history. With a base fee above the limit, the script stops before it sends and says why.
- S37 [coordinator 2, 3] FINALIZE reads the new grants before the Safe handoff and `transferCommunityAdmin` too. Without ADMIN_ROLE it follows the rule of the page: it stops while the wallet can still revoke the grant.
- S38 [coordinator 4] When the wallet can no longer revoke a grant, the message asks for a proposal and gives no `cast send`.
- S39 [coordinator 5] The page shows the warnings of its final verification, and then does not say that every check passes.
- S40 [coordinator 6] A busy node on the creation receipt is named as such.

### A deploy that stopped (L17)

- S41 [coordinator, blocker] After a stop at any transaction of the stack, the same command run again deploys a community that VERIFY accepts in both modes. A Safe with a guard is never reused or changed. The wizard follows the same rule.
- S42 [coordinator, fees 1] Once something was sent, a base fee above the limit makes the script wait, with a message and a time limit. Then it says how many transactions were sent and that the same command continues.
- S43 [coordinator, fees 2] A send that the node refuses for its fee is tried again with the new base fee, never twice for the same step.
- S44 [coordinator, fees 3, 4] A transaction that is not mined is named, with what to do. `bump-nonce.ts` works up to the limits of the network.
- S45 [coordinator, fees 5] The message about a jury role asks for a proposal when the deployer cannot revoke it.

### After the review of Copilot (L18)

- S46 [coordinator 1] Reads, simulations and writes go to the network of the contract addresses, whatever the wallet does and whatever the order of `NEXT_PUBLIC_CHAIN_IDS`. A request for another network is refused. A wallet on another enabled network sends nothing.
- S47 [coordinator 2] The manual lookup of a delayed operation asks the network about that operation only.
- S48 [coordinator 3] The "not mined" message says when `bump-nonce.ts` cannot replace the transaction.

## Non-goals

- Choosing the final network, or deploying on Arbitrum.
- One community living on several networks at once. That means sending votes, balances and credentials between networks, with a bridge to trust. It is a separate product decision.
- Serving several networks from one indexer. Community ids start at 1 on every network and most tables are keyed by that id alone, so communities would mix. Until then, each network has its own indexer.

## Tasks

- [x] T1 (`14cc026a`; S1-S5, S11, S12, S15) the list and the scripts: `config/networks.json`, `hardhat.config.ts`, `scripts/hardhat/**`, fee caps (S11), checks before the first transaction (S12).
- [x] T2 (`1c0331ab`; S1-S3, S5, S7, S9, S10) indexer.
- [x] T3 (`07baa6fd`; S1-S7, S9, S10, S12) Manager and `packages/**`.
- [x] T4 (`1ee594c4`; S14, S16) time windows of the Manager.
- [x] T4b (`0e69272f`; S14) the two windows of L9.
- [x] T5 (`d1053a10`; S8, S13, S17) gas check and guides.
- [x] T6 all suites and the rehearsal.
- [x] T7 (S18 `484147f5`; S21, S23 `f44042b2`; S19 `9b7f24df`; S20, S25 `f83834bd`; S24 `db3ea939`; S22 `a25fd38b`) findings of the verifier.
- [x] T8 (merge `7e043ab6`; S19 `1213dfe6`; S26 `ef86235c`) merge of SHI-348, and one reader of events.
- [x] T9 (S27, S31 `708d4f13`; S28 `28f948cd`, `e2bdb011`; S29 `382b4f0b`; S30 `12e577bf`; S31 `f60c280f`) last fixes after the second verification.
- [x] T10 (merge `9bca9a7c`; S32 `fa2aba8f`, `828ff08c`; S33 `89b355c2`; S34 `426338e5`; S35 `16c785d7`) last round.
- [x] T11 (S36 `03c26454`, `e9be9a6b`; S40 `d5bb4754`; S37-S39 `14cf3eec`; merge `b4338881`) after the verification of `f5316dd1`.
- [x] T12 (S41 `a3ad475c`; S45 `c7e20195`; S42-S44 `2af46098`; guides `e967ed11`; merge `dea00648`) a deploy that stopped.
- [x] T13 (S47 `0a87ef68`; S48 `535e8072`; S46 `57eab022`) after the review of Copilot.

## Checks

The commands of the header, `tsc --noEmit` in `apps/web` (21 known errors), and `pnpm deploy:rehearse`.

## Open questions

None blocks the work. The conservative option was taken in each.

- Who publishes Safe's TokenCallbackHandler on Arbitrum Sepolia, and when. Until then no community can be deployed there (L3).
- The scripts `deploy:ethereum` and `deploy:ethereum-sepolia` of `package.json` name networks that Hardhat never had, so they do not work. Delete them? They were not touched.
- Base Sepolia without fee variables still uses the fees the node suggests, with no limit, as before. Arbitrum always has its limit.

## Log

- L1 (2026-12-20, owner, quoted from the issue): make Shift independent of the network, "easy to deploy on Arbitrum instead of Base, then on any other EVM network, and possibly multichain later". Testing continues on Base Sepolia.
- L2 (2026-12-20): facts of Arbitrum, read from official sources and confirmed with read-only calls to the public nodes.

| | Arbitrum One | Arbitrum Sepolia | Source |
| --- | --- | --- | --- |
| Chain id | 42161 | 421614 | https://docs.arbitrum.io/for-devs/dev-tools-and-resources/chain-info |
| Public RPC | `https://arb1.arbitrum.io/rpc` | `https://sepolia-rollup.arbitrum.io/rpc` | same page |
| Explorer | `https://arbiscan.io` | `https://sepolia.arbiscan.io` | same page |
| USDC | `0xaf88d065e77c8cC2239327C5EDb3A432268e5831` | `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d` | https://developers.circle.com/stablecoins/usdc-contract-addresses |
| Safe prefix | `arb1` | none: Safe{Wallet} does not serve it | https://safe-config.safe.global/api/v1/chains/42161/ (421614 is not found) |
| Safe v1.5.0 | the four contracts, with the expected code | SafeL2, factory and CompatibilityFallbackHandler with the expected code; **TokenCallbackHandler has no code** | https://github.com/safe-global/safe-deployments (lists 42161, not 421614) |

- L3 (2026-12-20): the treasury Safe uses TokenCallbackHandler, so no community can be deployed on Arbitrum Sepolia until that contract exists there. The address is the same on every network, because it comes from Safe's deterministic factory, which does exist there (`0x914d7Fec6aaC8cd542e72Bca78B30650d45643d7`). The list of Safe contracts records the canonical addresses and code hashes, and the deploy stops before its first transaction while the code is missing (S12). Once somebody publishes it, no code has to change.
- L4 (2026-12-20): the coordinator moved the reading of the role history in the Manager to SHI-348. Here it is not edited.
- L5 (2026-12-20): T1 to T4, decisions.
  - The record of a community now has the block where its deploy started. Before it had the last one, so a search from it missed the first events.
  - The cost a script reports is the difference in the balance of the deployer. Before, it read every receipt of every block in between, which with short blocks means thousands of requests.
  - `factory-deploy.ts` offers a tip of 0.02 gwei on Base Sepolia, the limit of the list, instead of 0.1.
  - The public node of Ethereum Sepolia changed, because `rpc.sepolia.org` no longer answers.
  - The Manager measures the block time on the chain. Resuming a deployment looks 12 days back, what 500,000 blocks meant at 2 s; at 0.2 s they were 28 hours. The fallback list of own communities looks 12 hours back.
  - The addresses in the variables of the Manager belong to the first network of `NEXT_PUBLIC_CHAIN_IDS`; the others are refused, as before with Base Sepolia.
- L6 (2026-12-20): gas constants (S13). Arbitrum charges the publication on Ethereum as extra gas, and `eth_estimateGas` includes it (https://docs.arbitrum.io/how-arbitrum-works/gas-fees). Read from its ArbGasInfo contract: minimum base fee 0.02 gwei, at most 32,000,000 gas per transaction, and about 0.9 gas (One) and 2.9 gas (Sepolia) per byte of calldata. The sequencer takes transactions up to 95,000 bytes (https://docs.arbitrum.io/launch-arbitrum-chain/chain-config/sequencer/sequencer-config-reference).

| Constant | On Arbitrum | How it is known |
| --- | --- | --- |
| `MAX_TX_GAS` 16,777,216 (wizard) | Changed: read from the list, 32,000,000 | ArbGasInfo. The largest transaction of the wizard uses 13,242,556 plus at most about 180,000 for its data |
| Size of the largest factory call, 61,193 bytes of init code | Holds | Below 95,000 |
| Fixed gas when an estimate fails: 900,000, 1,500,000, 3,000,000 | Holds | Those calls carry little data: a few thousand gas more |
| Preflight, 2 gwei | Holds | 100 times the minimum base fee |
| Jury callback, up to 2,500,000 | Holds | The callback sends no calldata of its own: the data is charged to the Chainlink transaction |
| Margin of the draw payment, 2 times | Holds | The wrapper quotes the price on the same network |
| 100 confirmations | Holds | About 29 s (SHI-348) |
| Whole deploy, 95,319,578 gas | About 0.0095 ETH at 0.1 gwei | Rehearsal, plus the publication gas |

  Not measured: a real transaction of Shift on Arbitrum.
- L7 (2026-12-20): RED before each change. T1: the module was missing, then 5 of 10 tests failed (strict mode refused `arbitrum_sepolia`, Hardhat did not know it, the role history made 1 request). T2: the module was missing. T3: 5 failures, among them `unknown chain id "421614"` and 18 lines with ids, addresses or explorers outside `config/`; the allowlist rename failed 4. T4: with blocks of 0.2 and 0.287 s the paused deployment was not found, and with 2 and 12 s it was.
- L8 (2026-12-20): the Manager answered 200 and named Arbitrum Sepolia with `next dev` and `NEXT_PUBLIC_CHAIN_IDS=421614`; `ponder codegen` started with `PONDER_NETWORK=arbitrum_sepolia`; `deploy-shared-infra` ran with `--network arbitrum_sepolia` against a local node and stopped on the missing Safe contract with nothing sent.
- L9 (2026-12-20, coordinator): "Include the two windows you left out, since the same block time change broke them and the issue asks for windows in time", and the guide must say first that Arbitrum Sepolia cannot receive a deployment until TokenCallbackHandler is published, how to publish it, that the scripts of Shift do not do it, and the status of Arbitrum One. `deploy:ethereum` and `deploy:ethereum-sepolia` stay until the owner decides.
  - Readiness compares the times of the indexed block (Ponder's `/status` has it) and of the newest one. `blockLag` is still a number of blocks.
  - Delayed operations: one request for the three events instead of three. The whole window first; if the node refuses, parts of 10,000 blocks, 10 at once, the newest first, so what was read stays when an older part fails. At 0.2 s that is 200 requests at most. `steady-client.ts` does not fit: it repeats contract reads, not event queries, and it is being changed in SHI-348.
  - RED: an operation of 4.5 days ago was found with blocks of 2 s but not of 0.2 or 0.287 s; 8 readiness tests failed.
- L10 (2026-12-20): read from the public nodes. Arbitrum One has the four Safe contracts with the expected code hashes; Arbitrum Sepolia has three. The singleton factory has the same code on both. A read of the publishing call on Arbitrum Sepolia returned `0x54e86d004d71a8D2112ec75FaCE57D730b0433F3` with 605,930 gas, and on a local node it left the expected code hash. The README of the factory says that its repository is being deprecated in favour of the EIP-7997 factory and will stop accepting new networks; this does not affect networks that already have it.
- L11 (2026-12-20, coordinator, verbatim): "The independent verifier passed SHI-349 at 83cdfbf9 with no blockers. Please close its findings on the same branch:
  1. benchmark-community-gas.ts and bump-nonce.ts can send on Arbitrum One with an explicit --network. Refuse production networks in every script that sends, with the same guard as the deploy scripts, and apply the fee caps of the list to the benchmark (it has 5 / 1 gwei hardcoded). If bump-nonce on Base is used on purpose somewhere, report it; do not add a bypass.
  2. sepolia.base.org now limits eth_getLogs to 200 blocks, so the Manager's windows fail with the default node (resume without a browser session, the fallback list of communities, delayed operations). Adapt the size of the parts to what the node accepts where it is reasonable, show a clear message that names the variable for a better RPC where it is not, and document for the Manager which limit the RPC needs.
  3. Contract addresses from the environment apply to the first id of NEXT_PUBLIC_CHAIN_IDS. With `8453,84532`, the order shown in .env.example, they would apply to Base. Before, every chain except Base Sepolia was refused. Make it impossible to apply them to a production network by the order of a list, keep today's Base Sepolia setup working, and correct the example.
  4. The check against hardcoded networks misses `84532n` and `viem/chains` imports. Cover those two, and hex and underscore ids if it is cheap. Not more.
  5. The indexer does not compare PONDER_NETWORK with the chain id of its RPC, so it can report healthy while reading another network. Stop at start with a clear error; a node that does not answer must not be taken for a wrong network.
  6. eth.merkle.io, the public RPC of Ethereum in the list, is dead. Replace it with one that answers.
  7. The guide says Hardhat reads HARDHAT_NETWORK before .env, but a value in .env does take effect. Correct it. The gas estimate of the missing Safe contract is about 621,000.
  8. useWriteSurface simulates on the Manager's network but does not pass the chain id to the wallet. With the wallet on another network the transaction could go there. Check every write of the Manager for this, and make the wallet refuse or switch instead of sending to another network. If it turns out to be large, stop and tell me its size.

  Also: RPC_SEPOLIA or RPC_ETHEREUM malformed should stop the Manager only when that network is enabled."
  - 1: ten scripts accepted `--network arbitrum_one`, not two: also the community and cohort command lines, the backfill, the handoff and the role wiring. Nothing uses `bump-nonce` on Base: the documents only run it on Base Sepolia.
  - 3: test networks go first whatever the order. Two production networks without a test network are refused, and one alone still works.
  - 6: `https://ethereum-rpc.publicnode.com` answers chain id 1.
  - 7: the guides now say about 621,000, the figure of the verifier. The read of L10 gave 605,930.
  - 8: 22 files wrote through wagmi without a chain id, the handoff and the delayed operations apart. One hook, `hooks/useWriteContract.ts`, now names the network, and a test refuses any other import. The contracts the wizard deploys through the wallet client were already safe: there is no client on a network that is not enabled, and viem compares its chain before it sends.
  - RED: ten scripts accepted Arbitrum One; `84532n` was not found; 7 tests of the searches; 4 of the list and the RPC variables; the fake wallet on chain 1 received the transaction; the indexer started on the wrong chain, and 4 kinds of silent node gave another error.
- L12 (2026-12-20, coordinator, verbatim): "SHI-348 is now complete at 506e65f90f2acb49bb2d51daa699dfd980fe691d (pending its last review). When your current step is committed, run `git merge imp/SHI-348/jury-randomness` in shi-349-networks and solve the conflicts: the Chainlink settings come from your list, everything else of jury-randomness.ts and the new role history reader stays as in SHI-348.

  Then ROLE_HISTORY_CHUNK_BLOCKS in the scripts: the handoff now stops when the history cannot be read, and the owner's RPC accepts only 500 blocks per query (the public Base Sepolia node, 200). Adapt the size to what the node accepts, read several parts at a time with a small limit, start at the block of the deployment, show progress, and advise another RPC when it would take more than about 10 minutes, with the same rules as the web reader (apps/web/lib/deploy, see its tests). Share the logic if scripts and web can really import the same file without a build step; do not force it. Every block must be covered: no gaps at the borders of the parts. Never pass with an incomplete history.

  Also reuse that reader for the other windows of the Manager if it replaces code you wrote; delete what it replaces."
  - Hardhat imports `role-history.ts` without a build step, so the copy of the scripts is gone. `script-client.ts` makes the viem client, because only the Manager depends on viem.
  - The jury roles and the powers of the timelock are checked against one read. With two, the first could have a gap and the second not, and the handoff would go on.
  - The block of the record counts only when the AccessManager had no code there: records written before SHI-349 have the block where the deploy ended. The reader then looks for the block itself, which needs a node that keeps old state. Without it, the handoff refuses.
  - `role-history.ts` changed in one point: its loop is exported, with a limit of minutes for the searches of the Manager. A search gives up after 40 measured parts, not for one slow answer.
  - RED: with 10,000, 500 and 200 blocks per query the handoff refused without naming the wallet, or did not start at the deployment, and nothing showed the progress (6 tests). Live: the public node of Base Sepolia refused 1,000 blocks, served 200 and kept state 5,000,000 blocks back.
- L13 (2026-12-20): checks on the merged code. Scripts 130 passed, Manager 2808, indexer 290 unit and 135 integration, `check:events` and `check:compat` pass, 21 known type errors in `apps/web`, and the rehearsal ends governance-managed with 95,472,140 gas. Not tried: a handoff against a real network.
- L14 (2026-12-20): request of the coordinator, verbatim: "The verifier passed 4864aca9 with no blockers. Last small fixes on imp/SHI-349/any-evm-network, test first:

  1. role-history.ts accepts any ADMIN_ROLE grant and any timelock DEFAULT_ADMIN grant as proof that the beginning was read. Reproduced: a node that drops the blocks up to another wallet's PROPOSER grant, plus two later admin grants, lets the handoff finish. Require the real first ones: DEFAULT_ADMIN granted to the timelock itself, which its constructor does, and the AccessManager's initial admin. Check what each deploy path really emits (scripts, wizard, factory-deploy), so that no correct community is refused.
  2. FINALIZE does not see a grant made after its history read started. Read the new blocks once more right before giving up ADMIN.
  3. After a finished handoff the page's final check fails, instead of warning, when the node refuses the history (lib/governance-handoff/chain.ts:192 always passes beforeHandoff: true). Before the handoff it must still block.
  4. A node that answers "no code" for old blocks gives the reason "left out the first grants". Say that the node keeps no old state.
  5. The indexer's chain id check at start exits at the first failed request. Retry a few times with a pause, within what a Railway restart tolerates; a wrong network still stops at once.
  6. scripts/legacy/working-e2e-test.ts still sends on production networks: add the same guard.
  7. apps/indexer/README.md sizes the RPC plan with 2-second blocks. Correct it: 432,000 blocks a day at 80 credits are about 34.5 million Infura credits a day before any eth_getLogs, above the 15 million of the Developer plan (https://docs.infura.io/get-started/pricing/). First check in Ponder 0.7's code whether it really asks for every block while it follows the chain, and whether a setting or another way to read (for example fewer requests for blocks without events) would lower it. Report what you find with file and line; do not change how the indexer works without telling me.
  8. The web test "says from the start that a read will be too long" is close to its 5 s limit: make it deterministic.

  Leave the rest of the verifier's notes. Same limits and checks, log entry in the document, brief report."
  - Every deploy path creates the AccessManager in its own transaction (scripts, `factory-deploy.ts`, wizard), and its constructor grants ADMIN_ROLE. So the oldest ADMIN_ROLE grant must be in the transaction whose receipt names the AccessManager as its new contract. That needs neither the address of the first admin, which the page does not know, nor old state. A node without that receipt gives its own reason.
  - FINALIZE reads the new blocks twice: before the deployer gives up the admin role of the timelock, and before it gives up ADMIN_ROLE. After the first one it could no longer revoke a timelock role.
  - Not changed, same window in two other places: `handoffCommunityToGovernance` of the scripts and the steps of the "Move to governance" page read the grants once, before their first transaction.
  - The start script asks five times, with pauses of 1, 2, 4 and 8 seconds and 10 seconds per try: at most about 65 seconds per question, and two questions. Railway waits 300 seconds by default (https://docs.railway.com/deployments/healthchecks#healthcheck-timeout).
  - Other scripts of `scripts/legacy` also run on a production network without the guard (`deploy-complete.ts`, `execute-proposal.ts`, `vote-on-proposal.ts`, `submit-claim.ts`, `verify-claim.ts` and others). Only the one that was named changed.
  - Ponder 0.7.17 asks for every block while it follows the chain, with its transactions (`sync-realtime/index.ts:711-728`, `utils/rpc.ts:22-40`), because it links each block to its parent (`:755`). No setting avoids it. A longer polling interval only groups the requests. It already skips `eth_getLogs` by the bloom filter (`:477-483`), except for blocks with an empty one. The indexer was not changed.
  - RED: the later admin grants gave no gap (in one query and in parts), the reason did not mention the old state, and a missing receipt was not noticed (5 tests); FINALIZE revoked ADMIN_ROLE with the new holder in place (1); the final check failed (1); one request only (6); the legacy script went on to estimate its transaction on `arbitrum_one` (1).
  - Checks: scripts 130 passed, Manager 2815, indexer 293 unit and 135 integration, `check:events` and `check:compat` pass, 21 known type errors in `apps/web`, and the rehearsal ends governance-managed with 95,472,140 gas.
- L15 (2026-12-20): request of the coordinator, verbatim: "Good work. Last round on imp/SHI-349/any-evm-network, so that one final commit gets verified:

  1. Close the gap of fix 2 in the two other places: handoffCommunityToGovernance in the scripts and the steps of the "Move to governance" page. Read the new grants again right before each irreversible step, test first. An interrupted handoff must still be able to finish.
  2. Merge fix/SHI-352/treasury-withdrawal (55e2ef36, which contains SHI-351 at 2160ad10 and the final SHI-348, already in ia/develop). Solve the conflicts without losing either side.
  3. Legacy scripts that can send and have no guard: add the same guard, only that one line in each. Do not delete or repair them.
  4. The seven FINALIZE tests near their 5 s limit: use fake timers or a shorter wait injected by the test. If that is not simple, give them an explicit limit.

  In the README, state clearly that the 53 million credits a day are an estimate from a sample of 300 blocks.

  Do not change how the indexer reads the chain. Run all the checks on the merged code, log entry in the document, brief report."

  Correction, verbatim: "Correction for apps/indexer/README.md, which my request got wrong. Project notes from 2026-11-23 say staging moved from Infura to Dwellir that day, because following every block exceeded Infura's Developer plan: 39.9 million credits in 24 hours, measured on the dashboard, against 15 million. Dwellir charges per response and its plan accepts 500 blocks per eth_getLogs, so staging runs with PONDER_RPC_MAX_BLOCK_RANGE=450, PONDER_HISTORICAL_MIN_BLOCK_RANGE=449 and PONDER_MAX_REQUESTS_PER_SECOND=50.

  Rewrite that section: what the indexer needs (one request for each block, 432,000 a day on Base, plus eth_getLogs), why a plan that charges by credits is expensive, the measured Infura figure in place of the estimate of 53 million, and the values to use with a limit of 500 blocks. Say that staging uses a provider that charges per response; do not say that it runs on Infura. Keep it short. No keys or addresses of the provider.

  The rest of the round stays the same."
  - Irreversible steps. Scripts: the Safe, the registry admin, the admin role of the timelock, ADMIN_ROLE. Page: the same, also when it only removes the wallet from the registry. Each one reads again and stops before it sends.
  - While the wallet holds ADMIN_ROLE, a role of the jury draw or an unread history stops it too (the scripts still accept `ALLOW_UNREAD_ROLE_HISTORY`). Without ADMIN_ROLE, only another holder of a timelock role stops it, and only while the wallet can still revoke that role. The rest would keep an interrupted handoff from finishing and would protect nothing.
  - FINALIZE and the page share one file for this, `lib/deploy/handoff-guard.ts`, taken out of FINALIZE.
  - The merge had no conflicts and no changes: that commit's content was already here. It is now an ancestor.
  - Legacy: 22 scripts. Besides the line, each needs its import. Two that the first list left out also send: `hardhat/complete-community-setup.ts` and `hardhat/deploy.ts`. `work-verification-e2e.ts` does not compile, so its guard is checked in the source; the others run against a fake production node.
  - RED: 4 tests of the page (no step stopped); in the scripts, the handoff finished with the new holder in place after the first transaction, and gave the Safe away; 21 legacy scripts went past the point of the guard on `arbitrum_one`. The two tests of the unread history and of the run without ADMIN_ROLE were written after the code, and fail when the new read is taken out.
  - The FINALIZE tests took about 4.8 s each; the two files with them now take under 1 s in total.
  - Checks: scripts 134 passed, Manager 2820, indexer 293 unit and 135 integration, `check:events` and `check:compat` pass, 21 known type errors in `apps/web`, and the rehearsal ends governance-managed with 95,472,140 gas. Not tried: a handoff against a real network.
- L16 (2026-12-20): request of the coordinator, verbatim: "f5316dd1 passed the independent verifier with no blockers. Close these on imp/SHI-349/any-evm-network, test first, and nothing else:

  1. Fees (the important one; the owner is strict about gas): the limits of the list are not applied to the tip that the node suggests. Two fork runs paid 0.0735 ETH instead of 0.00003, because anvil suggested 1 gwei and the limit is 0.02. Every transaction of every deploy, wiring, handoff and other sending script must respect both limits of its network, whatever the node suggests and also when the fork block has no fee history. If the base fee is above the limit, stop with a clear message before sending. Keep the variables that let the owner raise a limit on purpose. Check by reading the receipts, not only the settings, and report whether the wizard can be affected too (there the wallet chooses the fee).
  2. FINALIZE: read the new grants before the Safe handoff and transferCommunityAdmin too, as the page and the scripts do.
  3. FINALIZE after a page handoff interrupted between revokeWalletAdmin and renounceTimelockAdmin: stillHandsPowerOver looks only at ADMIN_ROLE. Use the same rule as the page: stop while the wallet can still revoke the grant.
  4. Grant while the wallet signs the timelock renounce: do not suggest a cast send that the wallet can no longer run; say that a proposal must revoke it.
  5. verifyGovernanceHandoff returns only failures, so the panel says "every check passes" when the history could not be read. Show the warning.
  6. A busy node on the creation receipt: correct the message.

  An interrupted handoff must still be able to finish in every case. All the checks on the result, log entry in the document, brief report."

  Addition, verbatim: "One addition to your round: when your current step is committed, merge fix/SHI-352/treasury-withdrawal again, now at da56cefd8a690eafff5af7cdaca0d0c711dc89a6. It has a small fix after Copilot: FINALIZE (factory-step-executor.ts), VERIFY (onchain.ts) and the scripts (community-deploy-lib.ts) now need callAllowed true and tokenAllowed false for the two treasury calls. Keep both sides if it conflicts with your guard changes. Mocks that answer true to every unknown read need tokenAllowed false. Run your final checks after the merge."
  - Fees: the limit sits in the Hardhat provider (`fee-limits.ts`), so a script cannot forget it. The tip is the one of the node up to the limit. A `gasPrice` is refused, because it pays all of it as a tip.
  - The variables choose a value up to the limit; they never could go above it. Raising a limit itself is done in `config/networks.json`. Not changed.
  - The wizard and the page send without fees: the wallet chooses them, and the app puts no limit. Only the jury draw sets them, from the price of the node (`lib/engagements/jury-draw.ts`). Not changed.
  - One rule for the page and FINALIZE, `readHandover` in `handoff-guard.ts`: with ADMIN_ROLE everything stops it; with only the admin role of the timelock, another holder of a timelock role; with neither, nothing. In the last two cases the roles of the jury draw do not stop FINALIZE either: the wallet cannot solve them, and VERIFY names them.
  - The merge had no conflicts. No mock of this branch needed a change.
  - RED: the receipts showed tips of 1 gwei, and transactions at 1.005 gwei without a fee history (2 tests); FINALIZE moved the registry admin with the new holder in place, and finished after the interrupted handoff (2); `cast send` where the wallet could not run it (2); no warnings from the final check (1); the old text about the receipt (1). The test of the panel and the read before the Safe were written with the code; both fail when their change is taken out.
  - Checks after the merge: scripts 138 passed, Manager 2825, indexer 293 unit and 135 integration, `check:events` and `check:compat` pass, 21 known type errors in `apps/web`, and the rehearsal ends governance-managed with 95,472,140 gas. The receipts come from a local chain with the id of Base Sepolia behind a node that suggests 1 gwei. Not tried: a fork with anvil, or a real network.
- L17 (2026-12-20): request of the coordinator, verbatim: "The verifier found one blocker at b1fbb68c on imp/SHI-349/any-evm-network. The branch head is now b34a2573: I added a commit with the redeploy gas figures and a test for work offers; continue from it.

  **Blocker.** If deploy-community-stack.ts stops between the installation of the guard on the Safe and registerCommunity, no rerun can continue: "Treasury Safe ... already has guard ... installed by an interrupted earlier run. Resume that run from its deployment record". That record does not exist, because it is written at the end. SHIFT_FORCE_REDEPLOY_SHARED_INFRA=1 does not help: the new registry starts at community 1 and gives the same Safe. Reproduced on a fork of Base Sepolia with a stop at nonces 3555, 3556, 3560 and 3564, by raising the base fee above the limit; any cut (network, closed terminal) does the same. [path of the reproduction]

  Find the smallest safe solution so that a plain rerun finishes after a stop at ANY transaction of the stack. First look at why the check exists and who else computes the address of the Safe (wizard, factory-deploy, VERIFY, indexer). For example: the rerun recognizes a Safe that only the deployer owns and that an unfinished run of its own left guarded, and uses another salt for a new one; or the order changes so that no window exists. Never reuse or trust a Safe or guard that could belong to someone else, and do not weaken the checks of the guard. Check the same window in factory-deploy and the wizard. No contract changes: if you think one is needed, stop and tell me.

  Test: stop before and after every transaction of the stack, rerun, and VERIFY passes in both modes. Update section 8 of the checklist, EN and ES.

  **Fees in the middle of a deploy.**
  1. When the base fee rises above the limit after the first transaction, wait for it to come down with a message and a time limit before stopping, and say how many transactions were already sent and that a rerun continues.
  2. If the fee rises between the check and the send, read it again and retry instead of showing "max fee per gas less than block base fee". Never send the same step twice.
  3. A transaction that is not mined: say after a while that it is waiting, and what to do.
  4. bump-nonce.ts: its default must not be called the limit of the network, and it must work up to the real limit.
  5. The jury role message in the scripts after the handoff still suggests a cast send that the deployer cannot run.

  SHI-352 is merged in ia/develop: merge origin/ia/develop at the end. Same method, limits and checks, log entry, brief report."
  - The check existed because the guard belongs to another stack, and only an announced operation through that guard can replace it. That is still true, so the Safe is left alone. Only the scripts and the wizard compute the address; VERIFY, the Manager and the indexer read it from the record or the registry.
  - Another salt, and not another order: on Base Sepolia the deployer of `deployments/base_sepolia.json` already has a guarded Safe at the address of community 1 (`0x5EA8E55471368b28250e877E969b80045D73c5Bf`, read on 2026-12-20). The planned redeploy starts a new registry, so it would have stopped there without any interruption. A new order would not solve that.
  - The wizard installs its guard after it registers, so it had no window of its own. But it took a guarded Safe of another registry as good, and failed after the whole stack was paid. `factory-deploy.ts` uses no Safe.
  - After a stop past `registerCommunity`, the rerun registers the next id. The incomplete community stays in the registry.
  - The wait is 15 minutes, with a read every 5 seconds. A transaction that is not mined is named every minute. Before the first transaction nothing waits, as before.
  - A retry keeps its nonce, and only follows an error that says that the node refused the fee. Estimates go without fees, because they failed for the same reason.
  - RED: going back from the last of the 75 transactions, the rerun failed at the stop after 44, the last one before the registration; a guarded Safe was reused (1 test of the scripts, 2 of the wizard); 9 tests of the fees; `cast send` after the handoff (1). "Sent once when the answer proves nothing" passed before too: it pins what must not change.
  - Stops: one state after each transaction, from before the first one to the last one. A stop before a transaction leaves the same state as a stop after the previous one.
  - Fork of Base Sepolia with the process killed after 24, 28 and 66 transactions of the stack: each rerun finished and VERIFY passed as admin-managed. Then a new registry with the same key, with a base fee of 0.2 gwei for 25 seconds in the middle: it waited, finished and VERIFY passed.
  - Not changed: the wizard's VERIFY still gives a `cast send` for a jury role after the handoff; the request names the scripts.
  - Checks after the merge of `ia/develop` (no conflicts, no changes): scripts 149 passed, Manager 2827, indexer 293 unit and 135 integration, `check:events` and `check:compat` pass, 21 known type errors in `apps/web`, and the rehearsal ends governance-managed with 95,472,140 gas.
- L18 (2026-12-20): request of the coordinator, verbatim: "SHI-349 passed the verifier and the audit, and Copilot reviewed PR 249. Both comments look valid; check them and fix them, test first, on imp/SHI-349/any-evm-network. The head is now 159612201e12e629153568d2c84f7b7bd3209b5a: I added a docs commit, continue from it.

  1. apps/web/hooks/useWriteContract.ts:24. With NEXT_PUBLIC_CHAIN_IDS="84532,8453", a wallet connected to Base makes useChainId() return 8453, because wagmi follows the wallet among the configured chains. The hook then allows a write on Base with the addresses of Base Sepolia. The Manager has contract addresses for one network only, so reads, simulations and writes must be pinned to that network whatever the wallet does, a conflicting chainId in a request must be refused, and a wallet on another enabled chain must send nothing. Look for every other use of useChainId, useAccount().chainId, usePublicClient() without a chain, the wizard, the Safe flow, the handoff page and the jury draw price. Keep it small: one place that says the Manager's network. Test with real wagmi and a fake wallet on another enabled chain, both orders of the list, and a wallet that switches after connecting.
  2. apps/web/lib/access-delay/operations.ts:175. The manual lookup reconciles every operation of the window before it selects the requested one: extra reads, and an unrelated failed read stops it. Filter by the requested id first.
  3. Small, while you are there: the "not mined" message of the scripts recommends bump-nonce.ts without saying that it cannot replace a transaction that already pays close to the limits. Say it.

  Same limits and checks, log entry in the document, brief report with a draft answer for each comment."
  - Both comments were right. With the real wagmi and a wallet on Base, the transaction was sent.
  - One place: `getDefaultChainId()` is the network of the Manager, and the wallet configuration (`createShiftConfig`) now takes that network only, not a list. wagmi follows a wallet only among the configured networks, so `useChainId()`, `usePublicClient()`, the balances, the Safe flow, the handoff page and the jury draw price stay there without a change in their files. A network that the browser remembered from before is ignored too.
  - `useAccount().chainId` is still the network of the wallet, in four places. Purchase and investment ask for the switch before they send. The header and the preflight of the wizard accepted any enabled network: now only the one of the Manager.
  - The wizard also offered the USDC of the network of the wallet (Base) for a deploy on Base Sepolia. It now offers the ones of the network of the Manager.
  - The write hook also let a request with an empty `chainId` send wherever the wallet was. Its own network now wins.
  - Consequence: a second network in `NEXT_PUBLIC_CHAIN_IDS` no longer appears in the wallet menu, because nothing worked there. The list still decides the network, and a production network still needs to be in it.
  - RED: 8 of 8 tests with the real wagmi, 2 of the header and the wizard, 1 of the lookup, 1 of the message.
  - Checks: scripts 149 passed, Manager 2839, indexer 293 unit and 135 integration, `check:events` and `check:compat` pass, 21 known type errors in `apps/web`, and the rehearsal ends governance-managed with 95,472,140 gas.

Risk: high. Items 3 and 5: deploy flow, indexer settings and shared configuration change. Independent verifier required. Item 2 after L12: the check that stops a handoff reads the role history in another way.
