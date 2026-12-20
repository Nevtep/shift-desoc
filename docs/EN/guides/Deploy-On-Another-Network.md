# Deploy on Another Network

How to move a new Shift deployment to another EVM network, with Arbitrum Sepolia as the example. The steps of the deploy itself are in the [redeploy checklist](./Base-Sepolia-Redeploy-Checklist.md); this guide only lists what changes.

**Nobody has deployed Shift on Arbitrum yet.** The scripts, the indexer and the Manager were only started with Arbitrum Sepolia selected, without sending a transaction. The first real deploy is the proof.

## 1. What to know first

- One deployment lives on one network. Its contracts, its indexer, its database and its Manager belong together. Communities do not move between networks.
- `config/networks.json` is the only list of networks: `base_sepolia` (default), `base`, `arbitrum_sepolia`, `arbitrum_one`, `sepolia` and `ethereum`. An unknown network is refused.
- The deploy scripts refuse production networks (`base`, `arbitrum_one`, `ethereum`), and also the ones without fee limits (`sepolia`).
- **Arbitrum Sepolia still lacks one Safe contract**, `TokenCallbackHandler` (`0x54e86d004d71a8D2112ec75FaCE57D730b0433F3`). The deploy stops before its first transaction and names it. Somebody has to publish it there with Safe's [singleton factory](https://github.com/safe-global/safe-singleton-factory), which gives it the same address. No code changes afterwards. To check it:

```bash
cast code 0x54e86d004d71a8D2112ec75FaCE57D730b0433F3 --rpc-url https://sepolia-rollup.arbitrum.io/rpc   # 0x means it is missing
```

## 2. Deploy the contracts

Follow sections 1 to 3 of the checklist with these changes:

| Variable | Value for Arbitrum Sepolia |
| --- | --- |
| `HARDHAT_NETWORK` | `arbitrum_sepolia`. Export it in the shell: Hardhat reads it before `.env` |
| `RPC_ARBITRUM_SEPOLIA` | RPC address. Without it the public node is used |
| `PRIVATE_KEY` | A deployer with ETH on Arbitrum Sepolia |
| `TREASURY_STABLE_TOKEN`, `SUPPORTED_TOKENS` | The USDC of that network, in `config/networks.json` |
| `COMMERCE_ARBITRATOR`, `INVESTMENT_ARBITRATOR`, `WORK_OFFERS_ARBITRATOR` | Contracts of that network. Leave unset what has no arbitrator there |
| `MAX_FEE_PER_GAS_GWEI` | Optional, up to 0.1. `MAX_PRIORITY_FEE_PER_GAS_GWEI` must be 0: Arbitrum ignores tips |

```bash
export HARDHAT_NETWORK=arbitrum_sepolia
pnpm deploy:shared-infra
jq -r .startBlock deployments/arbitrum_sepolia.json   # write it down for the indexer
pnpm deploy:community-stack
pnpm deploy:wire-community
pnpm deploy:verify-community
```

A full deploy uses about 95 million gas, so at the limit of 0.1 gwei it costs about 0.01 ETH. Arbitrum also charges the publication on Ethereum as gas, so expect somewhat more.

## 3. Indexer

Use a new service and an **empty database**. Community ids start at 1 on every network, so two networks in one database would mix.

| Variable | Value |
| --- | --- |
| `PONDER_NETWORK` | `arbitrum_sepolia` |
| `RPC_ARBITRUM_SEPOLIA` | RPC that serves `eth_getLogs` |
| `COMMUNITY_REGISTRY_ADDRESS` | `communityRegistry` of `deployments/arbitrum_sepolia.json` |
| `COMMUNITY_REGISTRY_START_BLOCK` | The block written down in section 2 |
| `COMMUNITY_REGISTRY_CHAIN_ID` | Optional. If set, `421614` |
| `TREASURY_TRACKED_TOKENS` | The USDC of the network |
| `DATABASE_URL` | The empty database |

## 4. Manager

| Variable | Value |
| --- | --- |
| `NEXT_PUBLIC_CHAIN_IDS` | `421614`. A production network works only when it is listed here |
| `NEXT_PUBLIC_RPC_ARBITRUM_SEPOLIA` | RPC for the browser, with a key limited to your domain |
| `RPC_ARBITRUM_SEPOLIA` | RPC for the server |
| `NEXT_PUBLIC_COMMUNITY_REGISTRY` and the other addresses | The lines that `deploy:shared-infra` printed |
| `NEXT_PUBLIC_GRAPHQL_URL`, `GRAPHQL_URL`, `NEXT_PUBLIC_INDEXER_API_URL`, `INDEXER_API_URL` | The indexer of section 3 |

Build again after changing them: the `NEXT_PUBLIC_` values are fixed at build time.

To check it, open the Manager. It names Arbitrum Sepolia, the transaction links open `sepolia.arbiscan.io`, and the amounts use the currency of the network. Safe{Wallet} does not serve Arbitrum Sepolia, so the link to it does not appear.

To go back to Base Sepolia, restore the previous values and build again. Its communities look the same as before.

## 5. Add a network to the list

1. Add it to `config/networks.json`, with facts from the official documentation of the network, Circle (USDC), Chainlink (VRF wrapper) and Safe. The comments of the file explain each field. Use `null` for what the network does not have: without a `juryVrf` no community can be deployed.
2. Choose its fee limits from the base fee you observe, and write the reason in `_comment.fees`.
3. Add its Safe v1.5.0 contracts to `config/safe-deployments.json`.
4. Add its wallet definition to `packages/shared/src/wagmi.ts` and its two RPC variables to `packages/shared/src/env.ts`. A test fails while one is missing.
5. Measure how long a block takes. `juryVrf.confirmations` are blocks, not time.
