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

Risk: high. Items 3 and 5: deploy flow, indexer settings and shared configuration change. Independent verifier required.
