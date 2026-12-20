# Base Sepolia Admin Tool — End-to-End Validation Runbook

Purpose: a manual staging procedure that proves a community can go from deployment to governance-managed operation on Base Sepolia and exercises the capabilities described in `docs/EN`. Each step names the surface, the on-chain evidence to collect, and the pass criterion.

Status of this document: written against the merged `ia/develop` contracts (storefront, revenue and investors, authority and governance, Safe treasury, freeze-gate wiring). **This runbook has not been run against the final deployment.** It is run ONCE, after the final redeploy of the contracts, the Manager and indexer updates, the dispute hook and the Safe treasury. Until then every result below is an expectation, not a record.

Step tags used in the tables:

| Tag | Meaning |
|---|---|
| `[Gov-only]` | Only possible in Governance-managed mode. On a wizard deploy the Governor cannot queue or execute while the community is Admin-managed (the timelock roles are granted only at the governance finalization); this is by design (staged authority lifecycle). Run these steps after 2.1.6. |
| `[Planned (SHI-xxx)]` | The contract behavior is merged but the Manager or wizard surface is not (or not yet verified). Exercise the step with `cast` against the deployed contract, or record it as not testable from the Manager. Never mark such a step as passed from the UI. |

## 0. Preconditions

The redeploy itself (commands, environment names, gas and rollback) is in [Base Sepolia Redeploy Checklist](Base-Sepolia-Redeploy-Checklist.md); run it first.

| Item | How to confirm |
|---|---|
| Contracts deployed once on Base Sepolia from the final `ia/develop` | `deployments/base_sepolia.json` lists the shared infra and factories; commit hash recorded in the run log |
| Bundled wizard artifacts match the contracts | `pnpm hh:compile && node scripts/copy-web-deploy-artifacts.js` produced no diff on `ia/develop` |
| ABIs match | `pnpm forge:build` produced no diff in `apps/web` / `apps/indexer` ABI folders |
| Indexer running against the new deployment | `GET /health` is ready and `GET /communities` answers; start block is the redeploy block (keep RPC usage low) |
| Manager points at the indexer | `NEXT_PUBLIC_RPC_BASE_SEPOLIA` and the indexer URL are set in the web environment |
| Treasury | The community treasury is a Safe provisioned by the wizard (see [Safe Treasury](Safe-Treasury.md)). A deployer EOA treasury is allowed only as an explicit staging opt-in and the run log must then say "staging only, not launchable" |
| Test wallets | A: deployer/admin, B: member/buyer/guest/investor, C: second member, D: holder of the delivery position, E-G: verifiers. Funded with Base Sepolia ETH **and USDC** as listed in section 0.1. Keys stay in a local secret store and are never written to the run log |

### 0.1 Wallets, tokens and faucets

ETH pays gas and the draw of each jury: whoever submits work or an appeal pays that draw in the same transaction (section 2.7). The other steps that move value need a token. The runbook uses Base Sepolia USDC (6 decimals, `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, the same address as `supportedTokens` in `deployments/base_sepolia.json` and the Manager chain registry) as the payment and investment currency.

The store has no token of its own. Each offer has a currency: USDC, or another one that the community accepted. The buyer approves that currency to the Marketplace and calls `purchase`. The membership token (voting power) is not money: it is minted at bootstrap or by the minter role.

| Wallet | Role in the run | ETH (gas) | USDC |
|---|---|---|---|
| A | Deployer and admin; proposer and voter; owner of the staging Safe until the handoff | Highest: the whole deploy, the handoff and the admin transactions | Yes: seeds the Safe and funds the offers' test purchases if needed |
| B | First member, voter, engagement worker, buyer, investor and housing guest | Yes | Yes: buys offers and housing, invests in a round |
| C | Second member and voter | Yes | No |
| D | Holder of the delivery position (marks orders as delivered; never a payee) | Yes | No |
| E, F, G | Three verifiers (2.3.2); E and F are also the election candidates (2.3.8) | Yes (every juror vote and election vote is a transaction) | No |

Suggested starting balances (estimates, not measured: adjust after the first run and write the real consumption in the run log): A 0.05 ETH and 10 USDC; B 0.02 ETH and 25 USDC; C, D, E, F, G 0.01 ETH each. Offer, housing and investment amounts in the scenario should be small (1 to 5 USDC) so one funding round covers repeated runs.

Funds needed per step (everything not listed needs ETH only):

| Step | Who | Token needed |
|---|---|---|
| 2.4.2 | B | Investment currency for the investment (`approve`, then `invest`); it stays in the round escrow until the round closes |
| 2.4.3, 2.5.2, 2.5.3 | B | The currency of each offer (`approve` to the Marketplace, then `purchase`). Each order needs its own funds; a refund returns the same currency |
| 2.5.4 | B | The currency of the offer, for nights times the price of the offer: housing reservations are Marketplace orders |
| 2.6 | A, B | USDC: A pays each offer (1 USDC each) and the Safe pays the treasury offer. ETH for the arbitration fee, if the test arbitrator has one |

How to get the funds:

1. Request ETH and USDC from a Base Sepolia faucet for one hub wallet. The Coinbase Developer Platform faucet offers ETH and USDC on Base Sepolia; the Circle faucet offers USDC (choose Base Sepolia). Faucets limit claims per address and per period, which is why funding one hub wallet and transferring to the rest is easier than claiming for every wallet.
2. Transfer ETH and USDC from the hub to A-G with the amounts above.
3. Check before starting: `cast balance <address> --rpc-url $RPC_BASE_SEPOLIA` and `cast call 0x036CbD53842c5426634e7929541eC2318f3dCF7e "balanceOf(address)(uint256)" <address> --rpc-url $RPC_BASE_SEPOLIA`. Record balances before and after the run; never record keys.

Automating the funding is tracked in SHI-278.

Contract-side wiring that must hold after the redeploy (confirm with the checks in section 1 and with `cast call`):

1. Store: `StoreCatalog.communityActive()` is true and `RevenueRouter.supportedTokens(<USDC>)` is true (otherwise every purchase reverts `RoutingUnavailable`). The Marketplace holds the role 6 (`RevenueRouter.routeRevenue`) and the role 19 (`StoreCatalog.takeUnit`, `restoreUnit`). No wallet holds those roles.
2. `CommerceDisputes`: `disputeReceiver()` is the Marketplace, and CommerceDisputes holds the roles 13 (`Marketplace.holdOrder`) and 20 (`Marketplace.onDisputeResolved`). The arbitrator is **optional**: with none (`arbitrator() == address(0)`) no order can be claimed and `claimOrder` reverts `NoArbitrator`.
3. `HousingManager`: `communityTreasury()` is set (the community owns every unit), `StoreCatalog.stockProviders(<HousingManager>)` is true, and the Marketplace holds the role 14 (`HousingManager.consume`, `onOrderSettled`).
4. Jury draws: `Engagements.juryRandomness()` is the community's JuryRandomness. Engagements holds the roles 15 (`VerifierManager.freezeJury`, `drawJury`, `reportFraud`) and 23 (`JuryRandomness.request`), and JuryRandomness holds the role 24 (`Engagements.assignJury`). `VerifierElection.createElection` has the same role as `setVerifierSet`. The commands are in section 6 of the [redeploy checklist](Base-Sepolia-Redeploy-Checklist.md).
5. Treasury: the guard (`TreasuryPolicyGuard`) is installed on the Safe, `TreasuryAdapter.guard()` is set and USDC is an allowed token. The deploy registers `RevenueRouter.withdrawTreasury` as an allowed call, and the router is not an allowed destination.
6. `WorkOffers`: it is registered as the `workOffers` extension module of the CommunityRegistry, and `TreasuryAdapter.callAllowed` is true for its `publish`. The arbitrator is optional: with none, `publish` reverts `NoArbitrator`.
7. Role 16 (`CREDENTIAL_MANAGER_APPROVER_ROLE`) is held by wallet A before step 2.3.9 (see 2.1.5b).

### 0.2 Check and complete the store wiring

The wizard and the scripts send and verify items 1 and 2 above. If a purchase reverts `RoutingUnavailable`, or closing a claim reverts `NoReceiver`, read these values first and send only what is missing.

```bash
D=deployments/base_sepolia.json
RPC=$RPC_BASE_SEPOLIA
AM=$(jq -r .addresses.accessManager $D);      ROUTER=$(jq -r .addresses.revenueRouter $D)
CATALOG=$(jq -r .addresses.storeCatalog $D);  MARKETPLACE=$(jq -r .addresses.marketplace $D)
DISPUTES=$(jq -r .addresses.commerceDisputes $D)
USDC=$(cast call $MARKETPLACE "usdc()(address)" --rpc-url $RPC)
cast call $ROUTER "supportedTokens(address)(bool)" $USDC --rpc-url $RPC      # must be true
cast call $CATALOG "communityActive()(bool)" --rpc-url $RPC                  # must be true
cast call $DISPUTES "disputeReceiver()(address)" --rpc-url $RPC              # must be the Marketplace
cast call $DISPUTES "arbitrator()(address)" --rpc-url $RPC                   # zero = no arbitrator (valid)
cast call $AM "hasRole(uint64,address)(bool,uint32)" 6 $MARKETPLACE --rpc-url $RPC    # true 0; repeat with 14, 19
cast call $AM "hasRole(uint64,address)(bool,uint32)" 13 $DISPUTES --rpc-url $RPC      # true 0; repeat with 20
cast call $AM "hasRole(uint64,address)(bool,uint32)" 16 <admin wallet> --rpc-url $RPC   # Admin-managed: true 0
```

Admin-managed community: sign with the admin wallet (`--account <keystore name>`, `--ledger` or `--interactive`; never put a private key on the command line).

| Missing | Manager screen | `cast` |
|---|---|---|
| Currency not supported | `/communities/<id>/economy/revenue`, `setSupportedToken` form | `cast send $ROUTER "setSupportedToken(address,bool)" $USDC true --rpc-url $RPC --account <name>` |
| Store closed | `/communities/<id>/commerce/marketplace/admin`, the form that opens the store | `cast send $CATALOG "setCommunityActive(bool)" true --rpc-url $RPC --account <name>` |
| Dispute receiver | none | `cast send $DISPUTES "setDisputeReceiver(address)" $MARKETPLACE --rpc-url $RPC --account <name>` |
| A role of a module, or the role 16 of the admin wallet (Admin-managed only) | `/communities/<id>/governance/roles` | `cast send $AM "grantRole(uint64,address,uint32)" <role> <address> 0 --rpc-url $RPC --account <name>` |
| Arbitrator (optional) | none | `cast send $DISPUTES "setArbitrator(address,bytes)" <arbitrator> 0x --rpc-url $RPC --account <name>` |

Governance-managed community: no wallet can send these; put the same calls (targets and calldata from `cast calldata`) in one governance proposal.

Run this section before any handoff to governance: `handoff-community-governance.ts` stops before its first transaction if something that VERIFY requires is missing. After the handoff, fixing a gap needs a governance proposal.

## 1. Scripted checks (run first, all must pass)

```bash
forge test
pnpm --filter @shift/web test:unit
pnpm --filter @shift/indexer run test:unit
pnpm --filter @shift/indexer run check:events
pnpm --filter @shift/indexer run check:compat
pnpm deploy:verify-community        # scripts/hardhat/verify-community-deployment.ts
npx tsx scripts/verify-handoff-admin-role.ts   # after the governance handoff step
node apps/web/scripts/verify-access-wiring.mjs
```

Pass: every command exits 0. Record the exit codes and the commit hash.

## 2. Scenario

Each row: surface (Manager route) | action | evidence | pass criterion. Routes are under `/communities/[communityId]/...`.

### 2.0 Deploying with the scripts (Admin-managed vs Governance-managed)

All deploy entry scripts (`deploy-community-stack.ts`, `post-deploy-role-wiring.ts`, `factory-deploy.ts`, `deploy-hardhat-staged.ts`, `benchmark-community-gas.ts`) share one rule, driven by `INITIAL_MEMBERSHIP_TOKENS` (amount in wei) and the optional `HANDOFF_TO_GOVERNANCE`:

| `INITIAL_MEMBERSHIP_TOKENS` | Result after `post-deploy-role-wiring.ts` |
|---|---|
| unset or `0` | **Admin-managed**: the deployer keeps AccessManager `ADMIN_ROLE` and the timelock `DEFAULT_ADMIN_ROLE`; no handoff; the script prints how to hand off later |
| `> 0` | Founder (`FOUNDER_ADDRESS`, default deployer) is minted first, then the community is handed to **Governance-managed** |
| `0` + `HANDOFF_TO_GOVERNANCE=true` | Fails early with a clear error (a handoff with zero voting power would leave nobody able to govern) |

Deploy in Admin-managed mode (the deployer keeps admin; recommended to validate before handing off):

```bash
npx hardhat run scripts/hardhat/deploy-community-stack.ts --network base_sepolia
npx hardhat run scripts/hardhat/post-deploy-role-wiring.ts --network base_sepolia
npx hardhat run scripts/hardhat/verify-community-deployment.ts --network base_sepolia   # reports "admin-managed"
```

Deploy directly in Governance-managed mode (founder minted before the handoff):

```bash
INITIAL_MEMBERSHIP_TOKENS=1000000000000000000000 npx hardhat run scripts/hardhat/deploy-community-stack.ts --network base_sepolia
INITIAL_MEMBERSHIP_TOKENS=1000000000000000000000 npx hardhat run scripts/hardhat/post-deploy-role-wiring.ts --network base_sepolia
npx hardhat run scripts/hardhat/verify-community-deployment.ts --network base_sepolia   # reports "governance-managed"
```

Hand off an Admin-managed community later (mints founder power first; refuses while `totalSupply` is 0). This script is the Admin → Governance transition; the Manager has the same transition at `/communities/<id>/governance/handoff` ("Move to governance": preconditions, typed confirmation `MOVE TO GOVERNANCE`, one wallet transaction per step, final governance-managed verification). Delayed AccessManager operations (schedule, execute, cancel) live at `/communities/<id>/governance/delayed-operations`:

```bash
INITIAL_MEMBERSHIP_TOKENS=1000000000000000000000 npx hardhat run scripts/hardhat/handoff-community-governance.ts --network base_sepolia
```

For a community deployed before MembershipInvites, WorkOffers or JuryRandomness existed, or before its RequestHub had `communityId()`, add `ALLOW_MISSING_MODULES=true`. VERIFY then reports them as warnings, and every later VERIFY of that community needs the same variable.

The handoff stops if the RPC does not serve the history of role grants. Use another RPC. `ALLOW_UNREAD_ROLE_HISTORY=true` accepts it, only after you check by hand that no other wallet was granted `ADMIN_ROLE` or a role of the Timelock.

`verify-community-deployment.ts` accepts both phases and rejects ambiguous states (both or neither of deployer and timelock hold admin, or a Governance-managed community with zero supply).

An Admin-managed community with no initial membership tokens has **zero voting power** and can never be handed to governance until a founder receives tokens. The wizard warns about that case on the founders and review steps and keeps "Create community" disabled until the warning is acknowledged. The scripts only print the Admin-managed handoff instructions, so check by hand after a script deploy (2.2.2).

### 2.1 Deploy and handoff (Admin-managed → Governance-managed)

| Step | Surface | Action | Evidence | Pass |
|---|---|---|---|---|
| 2.1.1 | `/` deploy wizard | Create a community with Admin-managed authority and a Safe treasury; complete every planned transaction (including `PROVISION_TREASURY_SAFE`) | tx hashes, `CommunityRegistered` | wizard reaches ready; `verify-community-deployment` passes; the treasury address in the registry is the Safe |
| 2.1.2 | `/communities/[communityId]` overview | Read the authority readiness panel | screenshot | all checks green, none `unknown` |
| 2.1.3 | `/communities/[communityId]/settings` | Edit the metadata URI | `CommunityMetadataURIUpdated` | On chain `CommunityRegistry.updateCommunityMetadataURI` accepts only the community timelock once a timelock is registered, so an admin wallet write reverts `NotAuthorized`. Pass: the change takes effect only through a proposal (`[Gov-only]` execution, step 2.2.4). The Manager relabeling the action to the proposal path, or disabling it with a reason, is `[Planned]` ([SHI-301](https://linear.app/phantom-cortex/issue/SHI-301)): until then record what the screen does and trust the chain |
| 2.1.3b | `/communities/[communityId]/settings`, "Add-ons" | Deploy `RecordingAddon` and `RevertingAddon` from `test/SBTAddons.t.sol` with `forge create` and add both. Approve an engagement, then issue and revoke a credential. Remove both add-ons | `AddonAdded`, `TokenIssued`, `AddonCallFailed`, `AddonRemoved` | both add-ons are listed; the SBTs are issued and the credential is revoked; `issued()` of `RecordingAddon` goes up with each SBT and `ended()` with the revocation; the panel lists the failed notices of `RevertingAddon`, issued and ended, with their SBT |
| 2.1.3c | `/communities/[communityId]/settings`, "Community token" | Create the token with a name and a symbol, check that the panel says it is the original token of the community, add it as an add-on and set an amount for one action. Approve an engagement of that action | `AddonAdded`, `AmountSet`, `TokenIssued`, `WorkPaid` | the member receives the SBT and the tokens in one transaction; the panel shows the supply and the balance of the member; an engagement of an action with no amount gives no tokens |
| 2.1.4 | `/communities/[communityId]/governance/roles` | Grant moderator to wallet B, then revoke | role events | B can moderate, then cannot |
| 2.1.5 | `/communities/[communityId]/parameters` | Try to change one parameter directly | revert or disabled state | `ParamController` writes are also timelock-only once a timelock is registered: the direct write reverts and the value is unchanged (`cast call`). The Manager must show the proposal path or a disabled state with a reason `[Planned]` ([SHI-301](https://linear.app/phantom-cortex/issue/SHI-301)); the real change is made in 2.2.3-2.2.4 |
| 2.1.6 | handoff script (section 2.0) | Run the Admin → Governance transition (`handoff-community-governance.ts`) | timelock role grants, deployer `renounceRole`, registry admin handed to the timelock | `verify-community-deployment` reports "governance-managed"; former admin check green. The wizard finalization path for Governance-managed deploys produces the same state |
| 2.1.7 | `/communities/[communityId]/parameters` | After the handoff, try a direct write | proposal path | The write is no longer available as a direct transaction: the Manager shows the proposal path (or a disabled state with the "governance-managed" reason). It never sends a direct transaction that reverts. Align the observed screen with `[Planned]` ([SHI-301](https://linear.app/phantom-cortex/issue/SHI-301)) if it still relabels and saves a draft |

#### Admin-managed variant (steps 2.1.5a-2.1.5c)

Run these after 2.1.5 and before 2.1.6, with the community still Admin-managed. They cover what an admin wallet can do directly. Everything that needs the Governor or the timelock is `[Gov-only]` and waits for 2.1.6.

| Step | Surface | Action | Evidence | Pass |
|---|---|---|---|---|
| 2.1.5a | script output | Run `verify-community-deployment.ts` | console output | reports "admin-managed"; A holds `ADMIN_ROLE`; A also holds the timelock `DEFAULT_ADMIN_ROLE` |
| 2.1.5b | `cast` (AccessManager) | Check that A holds role 16: `cast call <accessManager> "hasRole(uint64,address)(bool,uint32)" 16 <A>` | read only | returns `true 0`. The wizard finalization and the scripts leave role 16 on the admin wallet in Admin-managed mode, and `verify-community-deployment` fails with the exact `grantRole` command when it is missing. The script handoff to governance revokes it. Position approval needs `ADMIN`, not role 16 |
| 2.1.5c | admin-only module calls | Confirm that admin-callable functions work directly: for example `StoreCatalog.createOffer` (2.5.1) and `HousingManager.createUnit` (2.5.4) | tx hashes | the calls succeed from A, which holds `ADMIN` |

### 2.2 Membership and governance

| Step | Surface | Action | Pass |
|---|---|---|---|
| 2.2.1 | `/communities/[communityId]/members/invitations`, `/communities/[communityId]/join` | Invite wallet B; B accepts | B listed as member, community-member credential held |
| 2.2.2 | `/communities/[communityId]/governance/voting-power` | Confirm the founder (A) was minted initial membership tokens, then B self-delegates | `totalSupply` of the membership token is greater than 0 and voting power equals balance. A community deployed Admin-managed with no founders and no amount fails here (the wizard warned and the admin acknowledged it): redeploy or mint to a founder before continuing |
| 2.2.3 | `/communities/[communityId]/governance/proposals/new` | Create a parameter-change proposal from the Parameters surface | calldata decodes in the detail view |
| 2.2.4 `[Gov-only]` | proposal detail | Vote (A, B), queue, execute | proposal reaches Executed; parameter value changed on chain. Quorum is 51% of total voting supply, counted by participation (For plus Abstain), and For must beat Against |
| 2.2.5 `[Gov-only]` | proposals/new | Create a multi-choice proposal | `proposeMultiChoice` envelope stored; vote with `castVoteMultiChoice` |
| 2.2.6 | coordination requests and drafts | Create a request with a comment; create a draft, review, escalate | events visible; escalation produces a proposal draft |

### 2.3 Verification and reputation

| Step | Surface | Action | Pass |
|---|---|---|---|
| 2.3.1 | `/community/[id]/valuable-actions` | Create a valuable action, then **activate** it: a member-created action stays pending until `activateFromGovernance` (admin or governance with the proposal ref) activates it, and an expired pending action cannot be activated | `ValuableActionRegistry` entry readable; `isActive(id)` is true after activation |
| 2.3.2 | `/communities/[communityId]/verifiers` | Add three verifiers with power 100 (diff shown before signing) | roster equals `balanceOf` on VPT |
| 2.3.3 | `/engagements` | B submits an engagement. The page shows the price of the draw; B pays it in that same transaction. The jury is assigned when the random number arrives, with no other action | B gets back what was paid above the price; `JuryRequested`, then `JurorsAssigned`; the panel matches `getEngagementJurors(engagementId)`; B is not in it; the jury panel and the fraud section render. To follow the draw step by step, see [2.7](#27-test-a-jury-draw) |
| 2.3.4 | engagement detail | Jurors vote; engagement resolves; B receives membership reward and WORK SBT | `/profile` and member SBT route list the token. With a reward of 10, `/communities/[communityId]/governance/voting-power` shows B 10 more tokens and 10 more votes |
| 2.3.4b | engagement detail | With a verification action set (`Engagements.setVerificationAction`), a juror who voted with the final outcome presses "Claim credit", and any wallet presses "Close verification". Open it also with a juror who voted against it | `VerificationCreditClaimed` and a WORK SBT for the juror; a second claim is not offered; `VerificationFinalized`; the juror who voted against it cannot claim and the page says why |
| 2.3.5 | engagement detail | Reject an engagement. B appeals with a reason and pays another draw; the appeal jury is assigned when its number arrives, and it votes with `voteAppeal` | `AppealSubmitted`, `AppealJurorsAssigned`, `AppealResolved`; no original juror is in the appeal jury; the outcome follows. Use `cast` for any call the appeal panel does not show |
| 2.3.6 | engagement detail | Let a window expire with partial votes | non-voters recorded (`JurorsNonParticipation`) |
| 2.3.8 | `/communities/[communityId]/verification/elections` | Open an election, two candidates apply, members vote, finalize | winners become the roster (SHI-225 lifecycle) |
| 2.3.9 | `/communities/[communityId]/credentials`, `/communities/[communityId]/positions` | Credentials: define a course whose verifier is wallet E, B applies, E approves its own course (`approveApplication`); a wallet that is neither the course verifier nor a holder of role 16 cannot approve; reject with a reason and re-apply. Positions: B applies, A approves (requires `ADMIN`, not role 16), close the position as SUCCESS | CREDENTIAL, POSITION and ROLE SBT records visible. The general approver (role 16, held by A, see 2.1.5b) is the fallback for any course |

### 2.4 Economy

| Step | Surface | Action | Pass |
|---|---|---|---|
| 2.4.2 | `/communities/[communityId]/economy/cohorts`, `/communities/[communityId]/economy/investments` | Open a round with `createRound` (share, return target, target amount, minimum, deadline, terms hash of the plain risk statement; a single tranche needs no arbitrator, milestones need `INVESTMENT_ARBITRATOR`); B approves the investment currency and calls `InvestmentCohortManager.invest(cohortId, amount, termsHash, metadata)`; anyone calls `closeRound` once the target is reached or the deadline passed | `Invested`: the money stays in the manager's escrow (`escrowOf`) and the INVESTMENT SBT records a weight equal to the amount. At close, `RoundClosed` and `TrancheReleased`: tranche 0 reaches the community Safe (the registry `treasuryVault`) and the cohort is `COLLECTING`. Below the minimum, `RoundFailed` and B withdraws everything with `withdraw` (the SBT is marked ended). Milestone variant: `submitMilestone`, then either no majority objection (`finalizeMilestone` after the window releases the next tranche) or a majority `objectMilestone` and `requestArbitration` to the configured arbitrator (ruling 2 opens refunds). The round page of the Manager has these actions |
| 2.4.3 | `/communities/[communityId]/commerce/marketplace`, then `/communities/[communityId]/economy/revenue` | Buy an offer in the investment currency and one in a second accepted currency (2.5.2) and settle both; then an entitled wallet claims with `claimPosition` or `claimInvestment` | the investment-currency sale paid the collecting cohort first (`CohortsAllocated`) and split the rest by `WORK_SHARE_BPS` between positions and treasury; the other-currency sale paid no cohort; the claimable amount goes to zero after the claim; pull-based, no push distribution. Revenue is never routed by hand: the router's revenue-routing function is restricted to the Marketplace role and no wallet can call it |
| 2.4.4 | `/communities/[communityId]/economy/treasury` | Preview a Safe-ready payload for an allowed and a disallowed destination | allowed renders the payload (`buildERC20TransferTx`); disallowed shows the validation error from `validateSpend`; nothing executes |
| 2.4.5 | `/communities/[communityId]/economy/treasury` and the Safe | The Safe collects its share of the sales with `RevenueRouter.withdrawTreasury(token, amount, safe)` (payload from `buildRouterTreasuryWithdrawTx`); the deploy already allows the call, and the command under this table shows the amount. Last, a USDC spend to an allowed destination | `TreasuryWithdrawn`, and the balance of the Safe grows by the amount; a receiver other than the Safe is rejected. In the staging Admin-managed state the single owner (A) signs the Safe transaction (`buildSafeExecTxFor`); in Governance-managed mode it is a governance spend proposal executed through the Timelock and the Safe (`buildSafeExecTx`). The Manager spend builder creates the spend proposal; use `cast` and the payload builders for the Safe-side steps. Spend limits are optional and **OFF by default**; the allow-lists (tokens, destinations, registered calls) always apply. If the treasury is a deployer EOA record "staging only, not launchable" |
| 2.4.6 | `/communities/[communityId]/projects` | Create a project shell | `ProjectCreated` listed |

Command for step 2.4.5. It only reads:

```bash
ROUTER=$(jq -r .addresses.revenueRouter deployments/base_sepolia.json)
cast call $ROUTER "treasuryAccrual(address)(uint256)" <USDC> --rpc-url $RPC   # what the Safe can withdraw
```

### 2.5 Commerce

The store belongs to the community. StoreCatalog keeps the offers and their stock; the Marketplace holds the money of each order. Offers are created by the admin, by a holder of the position that governance allowed, or by a proposal. There are no third-party sellers and no seller commission, and every sale goes entirely through the RevenueRouter. Offers are paid in an accepted currency: the investment currency or another one the community added.

| Step | Surface | Action | Pass |
|---|---|---|---|
| 2.5.1 | `/communities/[communityId]/commerce/marketplace/admin` | Open the store if it is closed. The admin creates an offer with `StoreCatalog.createOffer`: stock type, stock, price, delivery role, `projectId` (0 = none) and `currency` (0 = the investment currency). A second currency is added with `Marketplace.proposeCurrency` (accepted at once while no cohort is owed; otherwise after the investor objection window with `acceptCurrency`) and must be supported by the RevenueRouter | `OfferCreated`; the offer matches the chain; a `createOffer` from a wallet without the authority or the allowed position reverts |
| 2.5.2 | `/communities/[communityId]/commerce/marketplace` | B approves the currency of the offer to the Marketplace and buys with `purchase(offerId, params, maxPrice)`. D, who holds the delivery position, marks it with `markOrderDelivered(orderId, positionTokenId)`. After the claim window (3 days by default) **anyone** calls `settleOrder`. If nobody delivers within the delivery period (14 days by default), anyone calls `cancelUndeliveredOrder` and B gets everything back | `OrderCreated`, `OrderFulfilled`, `OrderSettled`; the stock goes down by one; the whole amount goes through the RevenueRouter |
| 2.5.3 | offer and order detail | Buy a second order and claim it before the claim window ends. Without an arbitrator, check that the store warns before the purchase and offers no claim. With a test arbitrator, B claims with `CommerceDisputes.claimOrder(orderId, refundAmount, reason)` and the community answers: accept, counteroffer or jury. The steps are in section 6b of the [redeploy checklist](Base-Sepolia-Redeploy-Checklist.md#6b-store-smoke-test-after-verify) | without an arbitrator, `claimOrder` reverts `NoArbitrator`; with one, the order is held and closes with the agreed or ruled refund |
| 2.5.4 | `/communities/[communityId]/commerce/housing/admin`, `/communities/[communityId]/commerce/housing` | Governance or admin creates a unit with `createUnit(metadataURI, basePrice, capacity, cancellationPolicyBps)` (the owner is the community), then an offer with stock type PROVIDER, `provider` = HousingManager and `productId` = unit id, in the investment currency. B reserves through the Marketplace with params `abi.encode(uint64 checkIn, uint64 checkOut)`; check in and out; settle after the claim window, which is counted from the check-out date of the reservation | `UnitCreated`, `OrderCreated`, `ReservationCreated`, `CheckedIn`, `CheckedOut`, `OrderSettled`; the price is the price of the unit for each night. Housing holds no money and asks for no stake |
| 2.5.5 | `/communities/[communityId]/commerce/marketplace`, My orders | The guest cancels before the check-in date under the unit policy (`HousingManager.cancelReservation`) | `ReservationCancelled`, and the refund in the currency of the order; the part the policy keeps goes through the RevenueRouter |
| 2.5.6 | `cast` or Manager | Pause and unpause a fund-handling module (StoreCatalog, Marketplace, CommerceDisputes, HousingManager, RevenueRouter, InvestmentCohortManager, CohortRegistry, TreasuryAdapter or WorkOffers) with `pause()` / `unpause()` from the admin (a proposal in Governance-managed mode) | While the Marketplace is paused, `purchase` and `settleOrder` revert; unpausing restores them. The store page of the Manager pauses the StoreCatalog; use `cast` for the others. What each module stops is in the [Treasury Emergency Runbook](Treasury-Emergency-Runbook.md). The treasury Safe is paused through its guard, not through this switch |
| 2.5.7 | membership token | Voting cap: with at least 4 holders (the bootstrap threshold, default) try to mint or transfer so that one holder exceeds 33.33% of the supply | the mint or transfer reverts `HoldingCapExceeded`; delegated voting power is not capped. Below the member threshold the cap does not apply. Mint with `MembershipTokenERC20Votes.mint` (minter role) and transfer with a normal ERC-20 transfer |

### 2.6 Work offers

These steps use `cast`, so they do not depend on the Manager screens. They need a community with three verifiers (2.3.2) and, to rule, an arbitrator you control.

**Test setup**

- `MockArbitrator` (`test/mocks/MockArbitrator.sol`) is a test contract: anyone can give its ruling with `giveRuling(disputeId, ruling)`. Use it only on a test network. Deploy it with `forge create`.
- Create and activate a ValuableAction with panel size 1, 1 approval needed, a verify window of 1 hour (the minimum) and a short cooldown. With three verifiers this leaves jurors for the appeal, so a rejection can become final the same day. Without an appeal it takes 7 days.
- Every `submit` and `submitAppeal` pays the draw of a jury. Compute `$VALUE` as in step 2.7.1, send it with `--value $VALUE`, and wait until the jury is assigned before voting.
- A publishes as a member, so A needs the member credential (2.2.1). A and B use small amounts, for example 1 USDC.

```bash
OFFERS=$(jq -r .addresses.workOffers deployments/base_sepolia.json)
ENG=$(jq -r .addresses.engagements deployments/base_sepolia.json)
cast send $OFFERS "setArbitrator(address,bytes)" <test arbitrator> 0x --rpc-url $RPC --account <A>   # Admin-managed; otherwise a proposal
cast send <USDC> "approve(address,uint256)" $OFFERS 1000000 --rpc-url $RPC --account <A>
cast send $OFFERS "publish(uint256,address,uint256,uint32,address,string)" <actionTypeId> <USDC> 1000000 86400 0x0000000000000000000000000000000000000000 "ipfs://<task>" --rpc-url $RPC --account <A>
cast call $OFFERS "lastOfferId()(uint256)" --rpc-url $RPC
```

| Step | Who | Action | Pass |
|---|---|---|---|
| 2.6.1 | A | With no arbitrator set, try to `publish`; then set the arbitrator | the first call reverts `NoArbitrator`; `ArbitratorUpdated` |
| 2.6.2 | A | Approve 1 USDC and `publish` with a delivery period of 1 day. Then try to `take` it from A | `OfferPublished`; A has 1 USDC less and the contract 1 more; the `take` reverts `OwnOffer` |
| 2.6.3 | B | `take(offerId)` | `OfferTaken`; `taskOf(B)` is the offer |
| 2.6.4 | B | `Engagements.submit(actionTypeId, evidenceCID)` with the price of the draw, then `deliver(offerId, engagementId)` | `OfferDelivered`; `taskOf(B)` is `0` |
| 2.6.5 | jurors, anyone, A | Once the jury is assigned, the juror approves with `verify(engagementId, true)`; anyone calls `startReview(offerId)`; A calls `accept(offerId, 0)` | `ReviewStarted` with `approved` true; `OfferClosed`; B receives 1 USDC and the WORK SBT |
| 2.6.6 | A, B | **Giving back.** Publish again, B takes it and calls `giveBack`, B tries to take it again, A calls `chooseWorker(offerId, B, 0)`, B takes it | the second `take` reverts `CannotTakeAgain`; after being chosen it passes |
| 2.6.7 | B, jurors | **Rejection.** After the cooldown, B submits and delivers; the juror rejects. B calls `submitAppeal(engagementId, reason)` with the price of the draw; once assigned, the appeal juror rejects with `voteAppeal(appealId, false)`; `startReview(offerId)` | before the rejection is final `startReview` reverts `NotFinal`; then `ReviewStarted` with `approved` false |
| 2.6.8 | A | Try to `cancel(offerId, 0)` and `reopen(offerId)` during the review | both revert `TooEarly`: the money waits for the worker |
| 2.6.9 | B, test arbitrator | **Worker's recourse.** Read `arbitrationCost(offerId)`; B calls `disputeRejection(offerId, evidenceURI)` with that value; `giveRuling(disputeId, 1)`; anyone calls `settle(offerId)` | `OfferDisputed`, `OfferRuled` for the worker, `OfferClosed`; B receives 1 USDC; the engagement stays rejected, with no SBT |
| 2.6.10 | A, test arbitrator | **Objection.** Repeat 2.6.2 to 2.6.4, approve the work and start the review. A calls `object(offerId, evidenceURI, 0)` with the fee; `giveRuling(disputeId, 2)`; `settle(offerId)` | A receives 1 USDC back |
| 2.6.11 | A or governance | **Treasury offer.** From the Safe, `approve` the currency for WorkOffers and then `publish`. The authority calls `cancel(offerId, 0)` | both Safe transactions pass the guard; `fromTreasury` is true; the money returns to the Safe |
| 2.6.12 | A or governance | `pause()`, try to `publish` and to `take`, settle or cancel an offer that exists, `unpause()` | the first two revert `EnforcedPause`; the offer still closes |

When you finish, close the test offers and set the real arbitrator again, or the zero address to stop new offers. Offers published with the test arbitrator keep it.

Not covered here because of the time they take: the end of the review period (7 days by default, and at least 1 day with `WORK_OFFER_REVIEW_PERIOD`) and an arbitrator that never rules. `forge test --match-contract WorkOffers` covers both.

### 2.7 Test a jury draw

This section follows one draw from the payment to the jury, with `cast`. It needs three verifiers (2.3.2) and an active ValuableAction with panel size 1 or 3 (2.3.1). How it works is in [JuryRandomness](../contracts/JuryRandomness.md).

```bash
D=deployments/base_sepolia.json
RPC=$RPC_BASE_SEPOLIA
ENG=$(jq -r .addresses.engagements $D)
JR=$(jq -r .addresses.juryRandomness $D)
AM=$(jq -r .addresses.accessManager $D)
ACTION=<actionTypeId>
```

**2.7.1 Ask the price.** The price depends on the gas price. Sending twice the price covers a rise; the rest comes back.

```bash
GAS=$(cast gas-price --rpc-url $RPC)
PRICE=$(cast call $ENG "juryPrice(uint256,uint256)(uint256)" $ACTION $GAS --rpc-url $RPC | cut -d' ' -f1)
VALUE=$((PRICE * 2))
echo "price: $PRICE wei, sending: $VALUE wei"
```

**2.7.2 Submit the work and pay.**

```bash
BLOCK=$(cast block-number --rpc-url $RPC)
cast send $ENG "submit(uint256,string)" $ACTION "ipfs://<evidence>" --value $VALUE --rpc-url $RPC --account <B>
ENGAGEMENT=$(cast call $ENG "lastEngagementId()(uint256)" --rpc-url $RPC)   # if nobody else submitted meanwhile
```

Pass: B pays the gas and the price, not `$VALUE`. Without `--value`, the transaction reverts with `InsufficientPayment`.

**2.7.3 Find the request.** The request id is the fourth topic of the event.

```bash
REQUEST=$(cast logs --address $ENG --from-block $BLOCK --json --rpc-url $RPC \
  "JuryRequested(uint256 indexed engagementId, uint256 indexed appealId, uint256 indexed requestId, address randomness, uint256 price)" \
  $ENGAGEMENT | jq -r '.[-1].topics[3]')
```

**2.7.4 Follow the draw.** Repeat these reads until the jury is assigned.

```bash
cast call $JR "requests(uint256)(address,uint8,uint256,uint256)" $REQUEST --rpc-url $RPC   # the second value is the status
cast call $ENG "getEngagementJurors(uint256)(address[])" $ENGAGEMENT --rpc-url $RPC
```

| Status | Meaning | What to do |
|---|---|---|
| `1` | Paid; the number has not arrived | Wait. If it takes long, see 2.7.5 |
| `2` | The number arrived, the jury is not assigned | Finish the assignment, see 2.7.6 |
| `3` | Finished | The jurors are in the second read. An empty list means that the work was closed before the number arrived |

Pass: status `3`, as many jurors as the panel size, and B is not one of them. The time to vote starts now: `verifyDeadline` in `getEngagement` is the time of the assignment plus the verify window.

**2.7.5 A delayed number.** The status stays at `1` and there is no `NumberReceived` event. The engagement page says that the draw is taking longer than usual after 5 minutes, and the indexer lists the request with `GET /communities/<communityId>/jury-requests?status=WAITING_NUMBER`. Nobody can ask for another number, and sending the work again does not help. Read the limit:

```bash
cast call $ENG "getEngagement(uint256)(uint256,address,string,uint8,uint64,uint64,address[],uint32,uint32,bool)" $ENGAGEMENT --rpc-url $RPC   # the sixth value is verifyDeadline
```

- If the number arrives while the work is open, the jury is assigned and has its full time to vote, even after `verifyDeadline`.
- If `verifyDeadline` passes without a jury, anyone can close the work with `cast send $ENG "resolveExpired(uint256)" $ENGAGEMENT ...`. It ends rejected, and B has to appeal and pay again.

A delay cannot be caused on purpose on a public network. Record the time between `JuryRequested` and `NumberReceived` of each draw in the run log.

**2.7.6 Finish an assignment.** This test makes an assignment fail on purpose. It needs an Admin-managed community, because A removes a role from JuryRandomness for some minutes. Run it when no other work is waiting for its jury.

1. A removes the role, and B submits another work (2.7.2 and 2.7.3):

   ```bash
   cast send $AM "revokeRole(uint64,address)" 24 $JR --rpc-url $RPC --account <A>
   ```

2. Wait until the status is `2`. JuryRandomness emits `NumberReceived` and `AssignmentFailed`, and `jury-requests?status=NUMBER_RECEIVED` lists the request.
3. A gives the role back:

   ```bash
   cast send $AM "grantRole(uint64,address,uint32)" 24 $JR 0 --rpc-url $RPC --account <A>
   ```

4. Any wallet finishes the assignment, or uses the "Assign the jury" button of the engagement page:

   ```bash
   cast send $JR "finishAssignment(uint256)" $REQUEST --rpc-url $RPC --account <C>
   ```

Pass: the status is `3`, the jury is assigned with the number that was stored, and calling `finishAssignment` again reverts with `NothingToFinish`. Run `verify-community-deployment.ts` at the end, to confirm that the role is back.

**2.7.7 The jury of an appeal.** The jurors reject the work and B appeals with a new price (2.7.1):

```bash
cast send $ENG "submitAppeal(uint256,string)" $ENGAGEMENT "<reason>" --value $VALUE --rpc-url $RPC --account <B>
```

Pass: another `JuryRequested` event with the same engagement id and an `appealId` above 0; then `AppealJurorsAssigned`, with no juror of the first jury. The list needs enough verifiers for both juries. If the number never arrives, anyone can call `resolveExpiredAppeal(appealId)` after 7 days, and the rejection becomes final.

## 3. Cross-cutting checks

| Check | How | Pass |
|---|---|---|
| Indexer lag | Stop the indexer, reload any page | chain-backed values still render; projection-dependent fields show `unavailable`, nothing fabricated |
| Language | Switch EN/ES on every route above | no untranslated strings; `i18n` parity test green |
| Mobile | Viewport 375 px on forms of 2.2–2.5 | no horizontal scroll; controls reachable |
| Accessibility | Keyboard-only pass on one form per section | labels, error roles and focus order correct |
| Non-admin | Connect a wallet without roles on the admin screens | every action disabled with the reason, none enabled |

## 4. Evidence to collect per run

* Commit hash of `ia/develop`, deployment block, factory addresses (from `deployments/base_sepolia.json`).
* Exit codes of every command in section 1.
* Transaction hash per scenario step and the matching event.
* Balances (ETH and USDC) of each wallet and of the Safe before and after the run; the escrow check of the store ([Security Runbook D-1](security-runbook-d1.md)).
* One screenshot per surface in sections 2.1–2.5 (before and after).
* The list of steps that failed, each with a Linear issue, and the list of `[Planned]` steps exercised by `cast` instead of the Manager.

## 5. Known gaps (tracked)

* WORK points are not shown: `ValuableActionSBT.mintEngagement` mints with zero points and the registry has no WORK points field (SHI-279).
* No Manager surface yet for: the pause of every module except the StoreCatalog, `TreasuryAdapter.setCallAllowed`, and the proposal path for metadata and parameter writes ([SHI-301](https://linear.app/phantom-cortex/issue/SHI-301)).
* No Manager screen for `setDisputeReceiver` or any `setArbitrator` (commerce disputes, investment milestones, work offers) after the deploy (use `cast` or a proposal).
* Live Base Sepolia execution of this runbook is operator-run: it needs funded test wallets and spends gas, so it is not part of CI.

## 6. Verdict

The Admin Tool delivery target passes when sections 1 to 3 pass with evidence attached, every `[Planned]` step is either exercised by `cast` or recorded as not testable, and section 5 contains no new gaps.
