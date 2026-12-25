# Deploy on Another Network

How to move a new Shift deployment to another EVM network, with Arbitrum Sepolia as the example. The steps of the deploy itself are in the [redeploy checklist](./Base-Sepolia-Redeploy-Checklist.md); this guide only lists what changes.

**Nobody has deployed Shift on Arbitrum yet.** The scripts, the indexer and the Manager were only started with Arbitrum Sepolia selected, without sending a transaction. The first real deploy is the proof.

## Status of Arbitrum (checked on 2026-12-20)

| Network | Safe v1.5.0 contracts | Can it receive a deployment? |
| --- | --- | --- |
| Arbitrum Sepolia | Three of the four. `TokenCallbackHandler` is missing | **Not until somebody publishes it** |
| Arbitrum One | All four, with the expected code | Nothing is missing there, but the deploy scripts refuse it because it is a production network |

**Shift's scripts do not publish `TokenCallbackHandler`.** They stop before their first transaction and name it. Any account with a little ETH on Arbitrum Sepolia can publish it, once, through Safe's official [singleton factory](https://github.com/safe-global/safe-singleton-factory), which is already there. The address does not depend on who sends it. From the root of this repository, with `pnpm install` done:

```bash
INIT_CODE=$(jq -r .bytecode node_modules/@safe-global/safe-smart-account/build/artifacts/contracts/handler/TokenCallbackHandler.sol/TokenCallbackHandler.json)
cast send 0x914d7Fec6aaC8cd542e72Bca78B30650d45643d7 "$(cast to-uint256 0)${INIT_CODE#0x}" \
  --rpc-url https://sepolia-rollup.arbitrum.io/rpc --account <name>
# must print 0xcbc723172700efa52cc33ee26c7fc7e284edc8097f9dc307857fe525fec98cd8
cast keccak $(cast code 0x54e86d004d71a8D2112ec75FaCE57D730b0433F3 --rpc-url https://sepolia-rollup.arbitrum.io/rpc)
```

The command uses the bytecode of Safe's own package and about 621,000 gas. It was tried on a local node, and on Arbitrum Sepolia only as a read: the factory answered with the right address. Nobody has sent it yet. The other way is to publish the whole suite from Safe's repository, as its [Deploy section](https://github.com/safe-global/safe-smart-account/tree/v1.5.0#deploy) explains. No code of Shift changes afterwards.

## 1. What to know first

- One deployment lives on one network. Its contracts, its indexer, its database and its Manager belong together. Communities do not move between networks.
- `config/networks.json` is the only list of networks: `base_sepolia` (default), `base`, `arbitrum_sepolia`, `arbitrum_one`, `sepolia` and `ethereum`. An unknown network is refused.
- Every script that sends transactions refuses production networks (`base`, `arbitrum_one`, `ethereum`), also with an explicit `--network`. The deploy scripts refuse too the ones without fee limits (`sepolia`).

## 2. Deploy the contracts

Follow sections 1 to 3 of the checklist with these changes:

| Variable | Value for Arbitrum Sepolia |
| --- | --- |
| `HARDHAT_NETWORK` | `arbitrum_sepolia`, in the shell or in `.env`. In `.env` it applies to every script run without `--network` |
| `RPC_ARBITRUM_SEPOLIA` | RPC address. Without it the public node is used |
| `PRIVATE_KEY` | A deployer with ETH on Arbitrum Sepolia |
| `TREASURY_STABLE_TOKEN`, `SUPPORTED_TOKENS` | The USDC of that network, in `config/networks.json` |
| `COMMERCE_ARBITRATOR`, `INVESTMENT_ARBITRATOR`, `WORK_OFFERS_ARBITRATOR` | Contracts of that network. Leave unset what has no arbitrator there |
| `MAX_FEE_PER_GAS_GWEI` | Optional, up to 0.1. `MAX_PRIORITY_FEE_PER_GAS_GWEI` must be 0: Arbitrum ignores tips. The limits also apply without these variables, and the scripts do not send while the base fee is higher |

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

The indexer does not start if the RPC answers for a chain other than `PONDER_NETWORK`, or does not answer.

## 4. Manager

| Variable | Value |
| --- | --- |
| `NEXT_PUBLIC_CHAIN_IDS` | `421614`. A production network works only when it is listed here. The contract addresses below belong to the first test network of the list, or to a production network listed alone. The Manager reads and writes on that network only: a wallet on another one, listed or not, is asked to switch and sends nothing |
| `NEXT_PUBLIC_RPC_ARBITRUM_SEPOLIA` | RPC for the browser, with a key limited to your domain. It should accept `eth_getLogs` over 10,000 blocks (see below) |
| `RPC_ARBITRUM_SEPOLIA` | RPC for the server |
| `NEXT_PUBLIC_COMMUNITY_REGISTRY` and the other addresses | The lines that `deploy:shared-infra` printed |
| `NEXT_PUBLIC_GRAPHQL_URL`, `GRAPHQL_URL`, `NEXT_PUBLIC_INDEXER_API_URL`, `INDEXER_API_URL` | The indexer of section 3 |

Build again after changing them: the `NEXT_PUBLIC_` values are fixed at build time.

**RPC limit.** Three searches read events over days: resuming a deployment from another browser, the list of your communities when the indexer does not answer, and the delayed operations. The Manager adapts to nodes that serve fewer blocks per query. When a search would take more than a minute, it stops and names the variable to set. The public node of Base Sepolia serves only 200 blocks, so `NEXT_PUBLIC_RPC_BASE_SEPOLIA` needs another node for them. The role history before a handoff has no such limit: it shows its progress and goes on.

**Wallet on another network.** The Manager sends nothing until the wallet is on the network selected here, and says which one it is.

**Another account in the wallet.** The account that starts a deployment signs all of it. If the user selects another one, the Manager still asks that account to sign. If the wallet does not allow it, or another account tries to resume, nothing is sent and the Manager names the account to select.

To check it, open the Manager. It names Arbitrum Sepolia, the transaction links open `sepolia.arbiscan.io`, and the amounts use the currency of the network. Safe{Wallet} does not serve Arbitrum Sepolia, so the link to it does not appear.

To go back to Base Sepolia, restore the previous values and build again. Its communities look the same as before.

## 5. Add a network to the list

1. Add it to `config/networks.json`, with facts from the official documentation of the network, Circle (USDC), Chainlink (VRF wrapper) and Safe. The comments of the file explain each field. Use `null` for what the network does not have: without a `juryVrf` no community can be deployed.
2. Choose its fee limits from the base fee you observe, and write the reason in `_comment.fees`.
3. Add its Safe v1.5.0 contracts to `config/safe-deployments.json`.
4. Add its wallet definition to `packages/shared/src/wagmi.ts` and its two RPC variables to `packages/shared/src/env.ts`. A test fails while one is missing.
5. Measure how long a block takes. `juryVrf.confirmations` are blocks, not time.
