# Security Runbook D-1: Store Escrow Check

## Objective
Confirm that the Marketplace holds enough money for every open order, and respond if it does not. Each order is paid into escrow and leaves it once, when it is settled, refunded or cancelled. This runbook checks that rule from the outside.

## Scope
- Contracts: `Marketplace` (primary), `CommerceDisputes` and `RevenueRouter` (read-only cross-checks)
- Applies to staging and production.

## Owners
- Primary: Protocol Operations
- Backup: Security Lead
- Approval Authority: Timelock-governed community governance

## Monitoring Signal
Make one check per currency the store has used.

- **Open orders**: the sum of `amount` of the orders in `ESCROWED` (1), `FULFILLED` (2) or `DISPUTED` (3) with that `currency`.
- **Balance**: what the Marketplace holds in that currency.
- Healthy: balance `>=` open orders. A direct transfer to the contract can only raise the balance.
- Critical: balance `<` open orders.

## Required Tooling
- Foundry `cast` and an RPC endpoint.
- Network deployment registry: `deployments/latest.json` or `deployments/<network>.json`.

There is no script for this check yet. `scripts/check-balance.ts` does not read the Marketplace.

## Procedure

### 1) Routine Check

```bash
export MARKETPLACE=$(jq -r .addresses.marketplace deployments/base_sepolia.json)
CURRENCY=$(cast call $MARKETPLACE "usdc()(address)" --rpc-url $RPC_URL)

# Orders are numbered from 1 to nextOrderId - 1
cast call $MARKETPLACE "nextOrderId()(uint256)" --rpc-url $RPC_URL

# Balance to compare with the sum of the open orders in this currency
cast call $CURRENCY "balanceOf(address)(uint256)" $MARKETPLACE --rpc-url $RPC_URL
```

Read the orders from the indexer, or one by one with `getOrder(uint256)`. Record the balance, the sum and the block number.

### 2) When They Differ
1. Repeat both reads at the same block. An order that changed between the two reads explains most differences.
2. Compare the orders of the indexer with the contract. The contract is the source of truth.
3. Look for an order closed with `OrderSettled`, `OrderRefunded` or `OrderCancelled` whose refund plus routed amount is not its payment.

## Incident Response

### Trigger Conditions
- Balance below the open orders at the same block.
- A currency whose balance changes by itself, for example a token that charges a fee or rebases.

### Immediate Actions
1. Pause the Marketplace with `pause()` (ADMIN). It stops purchases, settlements and refunds.
2. Pause the `RevenueRouter` too if the cause is not clear, and use the guardian pause of the treasury Safe if money is leaving it (see the [Treasury Emergency Runbook](Treasury-Emergency-Runbook.md)).
3. Find the cause before unpausing. If it is a currency, stop accepting it with `removeCurrency`; the investment currency cannot be removed.
4. A verified shortfall is covered by sending that currency to the Marketplace, approved as a treasury spend. It cannot be withdrawn again.
5. Repeat the check until the result is stable.

### Escalation
- Escalate to the Security Lead as soon as a shortfall is confirmed.
- Write a report with the timeline, the root cause and the corrective actions.

## Verification Drill (Monthly)
1. In staging, buy an order and confirm that the balance and the open orders grow by the same amount.
2. Settle or refund it and confirm that both go down by the same amount.
3. Verify the alert and the acknowledgement of the owner.
4. Update this runbook if the contract interfaces change.
