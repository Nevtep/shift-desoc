# Security Runbook D-1: Community Token Reserve Check

## Objective
Confirm that the community token stays fully backed (`USDC balance >= totalSupply`) and respond if it does not. The contract itself keeps the invariant: every mint (`mint` and the restricted `mintTo`) is paid by a 1:1 deposit of the backing asset in the same transaction, and the token holds only that reserve. This runbook is the operational check on top of that guarantee; it is no longer a procedure to sequence a mint and a separate deposit.

## Scope
- Contracts: `CommunityToken` (primary), `RevenueRouter` and `TreasuryAdapter` (read-only cross-checks)
- Applies to staging and production.

## Owners
- Primary: Protocol Operations
- Backup: Security Lead
- Approval Authority: Timelock-governed community governance

## Monitoring Signal
- **Backing Ratio** = `USDC balance of CommunityToken / totalSupply` (`getBackingRatio()` returns it in bps, 10000 = 100%)
- Expected value: exactly `>= 1.00` at all times. Direct USDC transfers into the token can only raise it; nothing in the contract lowers it below 1.00 other than a faulty backing asset (for example a rebasing or fee-on-transfer token) or a bug.
- Warning threshold: `< 1.00`
- Critical threshold: `< 0.995` or persistent `< 1.00` for more than 15 minutes

## Required Tooling
- Script: `scripts/check-balance.ts` (reads `totalSupply` and the USDC reserve of the token)
- Network deployment registry: `deployments/latest.json` or `deployments/<network>.json`

## Procedure

### 1) Routine Check
1. Verify the token address from the deployments JSON.
2. Run `npx hardhat run scripts/check-balance.ts --network <network>`.
3. Record `totalSupply`, the USDC reserve and the ratio.

### 2) Before and After a Governance Mint
`mintTo` is `restricted` and the **caller funds it**: the Timelock (or the admin in Admin-managed mode) must hold and approve the USDC for the mint, and the deposit is pulled in the same call. Check both sides:
1. Pre-check: the caller holds and has approved at least `amount` of the backing asset; the supply stays under `maxSupply`.
2. Execute through `ShiftGovernor -> TimelockController` (no direct operator mutation in governance mode).
3. Post-check: re-run the script; the reserve must have grown by the same raw amount as the supply.

### 3) Redemptions and the Safe
Redemption burns tokens and pays USDC 1:1 minus the ParamController fee, which goes to the community treasury (the Safe). Each redemption leaves the ratio at or above 1.00. The treasury obtains USDC by redeeming the community tokens it receives from the RevenueRouter (`TreasuryAdapter.buildCommunityTokenRedeemTx`); there is no "surplus" in the token to withdraw.

## Incident Response

### Trigger Conditions
- Backing ratio `< 1.00`
- Reserve drop not explained by approved redemptions

### Immediate Actions
1. Pause the token with `CommunityToken.pause()` through governance (ADMIN). Pause stops `mint`, `redeem` and `mintTo`; it does not freeze transfers, so router payouts keep working.
2. Pause the other fund-handling modules if the cause is unclear (RevenueRouter, Marketplace, and the rest; each has its own `pause()`), and use the guardian pause on the treasury Safe if outflows are involved (see the [Treasury Emergency Runbook](Treasury-Emergency-Runbook.md)).
3. Identify the cause (backing asset behavior, unexpected balance change, contract bug) before unpausing.
4. Cover a verified shortfall through an approved governance action: a plain USDC transfer to the token address raises the reserve (it is not accounted as a mint and cannot be withdrawn again, since the token has no surplus withdrawal).
5. Re-run `check-balance` every 5 minutes until stable for 3 consecutive checks.

### Escalation
- Escalate to Security Lead if the ratio remains `< 1.00` for more than 15 minutes.
- Prepare a post-incident report with timeline, root cause and compensating controls.

## Verification Drill (Monthly)
1. In staging, mint through the governance path and confirm the supply and the reserve grow by the same amount.
2. Run the script before and after a redemption and confirm the ratio stays at 1.00 or higher.
3. Verify alerting and owner acknowledgement within SLA.
4. Update this runbook if contract interfaces or thresholds change.
