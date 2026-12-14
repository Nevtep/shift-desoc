# Base Sepolia Admin Tool — End-to-End Validation Runbook

Purpose: a repeatable staging scenario that proves the Shift Manager can take a community from deployment to governance-managed operation, and exercise every capability described in `docs/EN`. Each step names the Manager surface, the on-chain evidence to collect, and the pass criterion. A step that has no surface is listed as a gap.

Status of this document: written against `ia/develop` after the Manager completion effort (Linear SHI-25, SHI-223). Re-run after every contract redeploy.

## 0. Preconditions

| Item | How to confirm |
|---|---|
| Contracts deployed once on Base Sepolia from the final `ia/develop` | `deployments/base_sepolia.json` lists the shared infra and factories; commit hash recorded in the run log |
| Bundled wizard artifacts match the contracts | `pnpm hh:compile && node scripts/copy-web-deploy-artifacts.js` produced no diff on `ia/develop` |
| ABIs match | `pnpm forge:build` produced no diff in `apps/web` / `apps/indexer` ABI folders |
| Indexer running against the new deployment | `GET /health` is ready and `GET /communities` answers; start block is the redeploy block (keep RPC usage low) |
| Manager points at the indexer | `NEXT_PUBLIC_RPC_BASE_SEPOLIA` and the indexer URL are set in the web environment |
| Test wallets | A: deployer/admin, B: member/buyer/guest, C: second member, D: seller or host, E-G: verifiers. Funded with Base Sepolia ETH **and USDC** as listed in section 0.1. Keys stay in a local secret store and are never written to the run log |

### 0.1 Wallets, tokens and faucets

ETH only pays gas. Every step that moves value also needs a token, and the runbook uses Base Sepolia USDC (6 decimals, `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, the same address as `supportedTokens` in `deployments/base_sepolia.json` and the Manager chain registry) as the payment and backing asset. The community's own token and the membership token are never obtained from a faucet: the community token is minted against USDC (when the token is backed) or by governance, and membership tokens are earned or minted at bootstrap.

| Wallet | Role in the run | ETH (gas) | USDC |
|---|---|---|---|
| A | Deployer and admin; later proposer and voter; routes revenue | Highest: the whole deploy, the handoff and the admin transactions | Yes: routes revenue (2.4.3) and seeds the reserve if the community token is backed (2.4.1) |
| B | First member, voter, engagement worker, buyer and housing guest | Yes | Yes: pays marketplace orders (2.5.2, 2.5.3) and housing (2.5.4), and mints the community token (2.4.1) |
| C | Second member and voter | Yes | No |
| D | Seller and housing host | Yes | No (receives USDC; needs ETH to create offers, fulfill and settle) |
| E, F, G | Three verifiers (2.3.2); E and F are also the election candidates (2.3.8) | Yes (every juror vote and election vote is a transaction) | No |

Suggested starting balances (estimates, not measured: adjust after the first run and write the real consumption in the run log): A 0.05 ETH and 10 USDC; B 0.02 ETH and 25 USDC; C, D, E, F, G 0.01 ETH each. Offer and housing prices in the scenario should be small (1 to 5 USDC) so one funding round covers repeated runs.

Funds needed per step (everything not listed needs ETH only):

| Step | Who | Token needed |
|---|---|---|
| 2.4.1 | B (and A to seed) | USDC, only when the community token is **backed**. In an unbacked token, member `mint` and `redeem` revert (`NotBacked`) and only governance `mintTo` works; in that case the pass criterion is that the Manager shows both actions unavailable with the reason. Check with `cast call <token> "backingMode()(uint8)"` before running |
| 2.4.2 | A | None: `issueInvestment` records weight and issues the INVESTMENT SBT; it does not move tokens |
| 2.4.3 | A (or whoever routes) | USDC: `RevenueRouter.routeRevenue` pulls the token from the caller and only accepts supported tokens |
| 2.5.2, 2.5.3 | B | The offer's payment token: USDC when the offer accepts the stablecoin (use the USDC address above), or the community token when the offer accepts it (B then needs it from 2.4.1). Two transactions: `approve` then purchase. Each order needs its own funds; a refund returns them |
| 2.5.4 | B | USDC for nights times price: housing reservations are Marketplace orders. Housing investors staking on a unit (`stakeForUnit`) also pay USDC, if you exercise that path |

How to get the funds:

1. Request ETH and USDC from a Base Sepolia faucet for one hub wallet. The Coinbase Developer Platform faucet offers ETH and USDC on Base Sepolia; the Circle faucet offers USDC (choose Base Sepolia). Faucets limit claims per address and per period, which is why funding one hub wallet and transferring to the rest is easier than claiming for every wallet.
2. Transfer ETH and USDC from the hub to A-G with the amounts above.
3. Check before starting: `cast balance <address> --rpc-url $RPC_BASE_SEPOLIA` and `cast call 0x036CbD53842c5426634e7929541eC2318f3dCF7e "balanceOf(address)(uint256)" <address> --rpc-url $RPC_BASE_SEPOLIA`. Record balances before and after the run; never record keys.

Automating the funding is tracked in SHI-278.

Contract-side wiring that must hold after the redeploy (see the contracts hand-over):

1. `VerifierManager.selectJurorsExcluding(uint256,uint256,uint256,bool,address[])` is in the caller-role list; Engagements and CommerceDisputes hold the caller role.
2. `VerifierElection.createElection` has the same role as `setVerifierSet`.
3. Optional: `CommerceDisputes.setJuryConfig(verifierManager, 3, 3 days)` called by governance to enable the commerce jury path.
4. Unbacked community token: the economic layer is deployed with `treasuryStableToken = 0x0`. Note that step 2.4.1 (member mint and redeem) needs a backed token; see section 0.1 for what each mode means for the run.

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

Each row: surface (Manager route) | action | evidence | pass criterion.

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

Hand off an Admin-managed community later (mints founder power first; refuses while `totalSupply` is 0):

```bash
INITIAL_MEMBERSHIP_TOKENS=1000000000000000000000 npx hardhat run scripts/hardhat/handoff-community-governance.ts --network base_sepolia
```

`verify-community-deployment.ts` accepts both phases and rejects ambiguous states (both or neither of deployer and timelock hold admin, or a Governance-managed community with zero supply).

### 2.1 Deploy and handoff (Admin-managed → Governance-managed)

| Step | Surface | Action | Evidence | Pass |
|---|---|---|---|---|
| 2.1.1 | `/` deploy wizard | Create a community with Admin-managed authority; complete every planned transaction | tx hashes, `CommunityRegistered` | wizard reaches ready; `verify-community-deployment` passes |
| 2.1.2 | `/communities/[id]` overview | Read the authority readiness panel | screenshot | all checks green, none `unknown` |
| 2.1.3 | `/communities/[id]/settings` | Edit metadata URI | `CommunityMetadataURIUpdated` | overview shows the new name |
| 2.1.4 | `/communities/[id]/governance/roles` | Grant moderator to wallet B, then revoke | role events | B can moderate, then cannot |
| 2.1.5 | `/communities/[id]/parameters` | Change one parameter directly (admin mode) | `ParamController` value via `cast call` | Manager value equals chain value; history route lists the change |
| 2.1.6 | deploy wizard handoff | Switch to Governance-managed (7-transaction finalization) | timelock role grants, deployer `renounceRole` | timelock role checks green; former admin check green |
| 2.1.7 | parameters | Try a direct write | disabled state | write disabled with "governance-managed" reason |

### 2.2 Membership and governance

| Step | Surface | Action | Pass |
|---|---|---|---|
| 2.2.1 | `/communities/[id]/members/invitations`, `/join` | Invite wallet B; B accepts | B listed as member, community-member credential held |
| 2.2.2 | `/communities/[id]/governance/voting-power` | B self-delegates | voting power equals balance |
| 2.2.3 | `/communities/[id]/governance/proposals/new` | Create a parameter-change proposal from the Parameters surface | calldata decodes in the detail view |
| 2.2.4 | proposal detail | Vote (A, B), queue, execute | proposal state reaches Executed; parameter value changed on chain |
| 2.2.5 | proposals/new | Create a multi-choice proposal | `proposeMultiChoice` envelope stored; vote with `castVoteMultiChoice` |
| 2.2.6 | coordination requests and drafts | Create a request with a comment; create a draft, review, escalate | events visible; escalation produces a proposal draft |

### 2.3 Verification and reputation

| Step | Surface | Action | Pass |
|---|---|---|---|
| 2.3.1 | `/community/[id]/valuable-actions` | Create a valuable action | `ValuableActionRegistry` entry readable |
| 2.3.2 | `/communities/[id]/verifiers` | Add three verifiers with power 100 (diff shown before signing) | roster equals `balanceOf` on VPT |
| 2.3.3 | `/engagements` | B submits an engagement; panel selected after the seed block | panel matches `JurorsSelected`; jury panel and fraud sections render |
| 2.3.4 | engagement detail | Jurors vote; engagement resolves; B receives membership reward and WORK SBT | `/profile` and member SBT route list the token |
| 2.3.5 | engagement detail | Reject an engagement, appeal, appeal jurors vote | `AppealResolved` emitted; outcome follows |
| 2.3.6 | engagement detail | Let a window expire with partial votes | non-voters recorded (`JurorsNonParticipation`) |
| 2.3.7 | engagement detail | Revoke an approved engagement (direct, then via proposal in governance mode) | `EngagementRevoked` and revocation effects |
| 2.3.8 | `/communities/[id]/verification/elections` | Open an election, two candidates apply, members vote, finalize | winners become the roster (SHI-225 lifecycle) |
| 2.3.9 | `/communities/[id]/credentials`, `/positions` | Member applies; approver approves; close a position SUCCESS | CREDENTIAL, POSITION and ROLE SBT records visible |

### 2.4 Economy

| Step | Surface | Action | Pass |
|---|---|---|---|
| 2.4.1 | `/communities/[id]/economy/token` | Member mints then redeems; admin views reserve and headroom | balances and reserve equal `cast call`; paused token disables both with reason |
| 2.4.2 | `/communities/[id]/economy/cohorts`, `/investments` | Create a cohort; issue an investment | `InvestmentIssued`; INVESTMENT SBT |
| 2.4.3 | `/communities/[id]/economy/revenue` | Route revenue; entitled wallet claims | claimable goes to zero; pull-based, no push distribution |
| 2.4.4 | `/communities/[id]/economy/treasury` | Preview a Safe-ready payload for an allowed and a disallowed destination | allowed renders payload; disallowed shows the validation error; nothing executes |
| 2.4.5 | `/communities/[id]/projects` | Create a project shell | `ProjectCreated` listed |

### 2.5 Commerce

| Step | Surface | Action | Pass |
|---|---|---|---|
| 2.5.1 | `/communities/[id]/commerce/marketplace/admin` | Configure marketplace (token, router, disputes) | config matches chain |
| 2.5.2 | `/marketplace/offers` | D creates an offer; B buys (approve + escrow); D fulfills; D settles after the window | settlement routed through RevenueRouter; settle is seller-only |
| 2.5.3 | offer/order detail | Second order: B opens a dispute; admin finalizes REFUND_BUYER (or the jury path when enabled) | outcome recorded; order state consistent |
| 2.5.4 | `/housing/reservations`, `/communities/[id]/commerce/housing` | Host creates a unit; guest books; check in/out; settlement | reservation and settlement visible; refund policy preview shown |
| 2.5.5 | reservation page | Guest cancels before check-in under the policy (SHI-226) | `ReservationCancelled` and refund |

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
* One screenshot per surface in sections 2.1–2.5 (before and after).
* The list of steps that failed, each with a Linear issue.

## 5. Known gaps (tracked)

* WORK points are not shown: `ValuableActionSBT.mintEngagement` mints with zero points and the registry has no WORK points field.
* Housing guest cancellation is implemented on-chain (SHI-226: `HousingManager.cancelReservation` emits `ReservationCancelled`) and the indexer handles the event, but the Manager has no cancel button on the reservation page yet. Step 2.5.5 can only be exercised by calling the contract directly until the UI lands.
* Live Base Sepolia execution of this runbook is operator-run: it needs funded test wallets and spends gas, so it is not part of CI.

## 6. Verdict

The Admin Tool delivery target passes when sections 1 to 3 pass with evidence attached and section 5 contains no new gaps.
