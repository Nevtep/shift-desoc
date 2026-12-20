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

- S14 [comment] The windows of `role-history.ts` (the comment names `jury-randomness.ts`; it moved), `useMyDeployedCommunities.ts` and `useDeployResume.ts` are expressed in time, or start at the block of the deployment.
- S15 [comment] The scripts read the role history in fewer or parallel requests, with a small limit.
- S16 [comment] A deployment paused for a few days can still be resumed.

### Guide

- S17 [issue] A guide in English and Spanish: how to deploy on a new network. It says that nobody has deployed on Arbitrum.

## Non-goals

- Choosing the final network, or deploying on Arbitrum.
- One community living on several networks at once. That means sending votes, balances and credentials between networks, with a bridge to trust. It is a separate product decision.
- Serving several networks from one indexer. Community ids start at 1 on every network and most tables are keyed by that id alone, so communities would mix. Until then, each network has its own indexer.

## Tasks

- [ ] T1 (S1-S5) the list and the scripts: `config/networks.json`, `hardhat.config.ts`, `scripts/hardhat/**`, fee caps (S11), checks before the first transaction (S12).
- [ ] T2 (S1-S3, S5, S7, S9, S10) indexer.
- [ ] T3 (S1-S7, S9, S10) Manager and `packages/**`.
- [ ] T4 (S14-S16) time windows.
- [ ] T5 (S8, S13, S17) gas check and guides.
- [ ] T6 all suites and the rehearsal.

## Checks

The commands of the header, `tsc --noEmit` in `apps/web` (21 known errors), and `pnpm deploy:rehearse`.

## Open questions

None blocks the work. See the log for the ones found while implementing.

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

Risk: high. Items 3 and 5: deploy flow, indexer settings and shared configuration change. Independent verifier required.
