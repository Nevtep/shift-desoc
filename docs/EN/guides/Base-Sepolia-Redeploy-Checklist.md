# Base Sepolia Redeploy Checklist

Copy-paste runbook for the full redeploy on Base Sepolia from the merged `ia/develop` (A1-A3 contracts, Safe treasury, freeze-gate wiring, the USDC store with claims, SBT permissions and position sanctions). It lists the real commands in order, the environment variable **names** each step reads (never values), what each script writes, how to verify the result and what to do if a step fails.

Every number below comes from a local rehearsal of the same library functions, in the same order, on the in-process Hardhat network (`pnpm deploy:rehearse`, 2026-12-20): every invariant check passed. Base Sepolia itself has **not** been run with this checklist yet; the first run is the proof, and any difference from the expected results below is a finding to record.

## 0. What the redeploy replaces

| Layer | Before | After |
| --- | --- | --- |
| Shared infra (ParamController, CommunityRegistry, BootstrapCoordinator, five layer factories) | Previous deployment in `deployments/base_sepolia.json` | New addresses; the old ones are abandoned, not upgraded. They must be redeployed: `CoordinationLayerFactory.deployLayer` has a new signature (it also creates WorkOffers and [JuryRandomness](../contracts/JuryRandomness.md)), and ParamController has the new review period |
| Community stack (30 contracts plus the Safe handoff helper: the store catalog, SBT permissions, position sanctions, InvestorApproval, WorkOffers and JuryRandomness are part of it) | Previous community | New community with `communityId` read from the new registry |
| Treasury | Deployer EOA or older Safe | Safe v1.5.0 (SafeL2) provisioned by the script, guarded by `TreasuryPolicyGuard`, owned by the community Timelock after the handoff |
| Indexer | Indexes the old registry | Must point at the new `CommunityRegistry` and replay from the new start block |
| Manager | Reads the old shared addresses | Must be configured with the new shared addresses |

Prerequisites on your machine: a funded deployer key available to Hardhat as `PRIVATE_KEY`, `jq`, Foundry (`cast`), `pnpm`, and a Base Sepolia RPC that serves `eth_getLogs` for the indexer. The canonical Safe v1.5.0 contracts already exist on Base Sepolia (`config/safe-deployments.json`, chain `84532`); the script verifies their code hashes before using them and never deploys them.

## 1. Pre-flight (no transactions)

```bash
git status --short                                  # must print nothing: commit or stash local changes first
git checkout ia/develop && git pull
pnpm install
pnpm hh:compile --force                              # full recompile; see the note below
node scripts/copy-web-deploy-artifacts.js --check   # bundled wizard artifacts must not drift
pnpm forge:build                                     # regenerates ABIs; a metadata-only diff is normal
# must end in "ABI entries changed in: none"
node -e 'const x=require("child_process").execSync,fs=require("fs");const f=x("git diff --name-only -- apps/web/abis apps/indexer/abis").toString().split("\n").filter(Boolean);const bad=f.filter(p=>JSON.stringify(JSON.parse(x("git show HEAD:"+p,{maxBuffer:1e8})).abi)!==JSON.stringify(JSON.parse(fs.readFileSync(p)).abi));console.log(f.length+" files changed, ABI entries changed in: "+(bad.join(", ")||"none"))'
git restore apps/web/abis apps/indexer/abis          # only after the line above says none
git status --short apps/web apps/indexer             # must print nothing
pnpm deploy:rehearse                                 # local end-to-end rehearsal, ends with "Rehearsal OK"
```

Compile with `--force`. The build uses `viaIR`, so creation bytecode depends on which files are compiled together: after an incremental compile, `--check` can report contracts as stale although their source and ABI did not change (reproduced with `PositionManager`, `CredentialManager` and `TreasuryAdapter`). The deploy and rehearsal scripts use the same Hardhat artifacts, so do not change contracts or recompile between this step and step 3; if you do, repeat this step. Never commit a regenerated bundle that comes from an incremental compile.

`pnpm forge:build` regenerates the JSON files under `apps/web/abis` and `apps/indexer/abis`. On a clean checkout they may be identical; on a checkout with an older build cache all of them can differ only in build metadata (`metadata`, `rawMetadata` and the metadata tail of the bytecode). The forge lint notes it prints, and the `[copy-web-abis]` / `[copy-ponder-abis]` `Missing ... ISafeGuards.sol/ISafeGuards.json` warning, are expected: `ISafeGuards.sol` declares only an enum and interfaces with other names, so no artifact of that name exists.

`pnpm deploy:rehearse` (`scripts/hardhat/rehearse-redeploy.ts`) deploys Safe v1.5.0 from the `@safe-global/safe-smart-account` artifacts on the in-process network (no fork), runs shared infra, community stack with Safe and guard, role wiring with the governance handoff and VERIFY, then asserts the invariants of section 6 and prints gas per phase. It modifies `deployments/hardhat.json` and `deployments/latest.json`; discard that with `git checkout deployments`.

If the first `git status --short` prints anything, or the ABI check names a file, stop: the bundles and ABIs in the repo must be the ones you deploy.

## 2. Environment (names only)

Set these in your shell or in the untracked `.env` the deploy scripts load. Do not paste values into the repo, a ticket or a chat.

| Name | Used by | Notes |
| --- | --- | --- |
| `PRIVATE_KEY` | all Hardhat scripts | Deployer. Becomes the temporary admin and the Safe's temporary owner. |
| `RPC_BASE_SEPOLIA` | all Hardhat scripts, indexer | Falls back to the public endpoint if unset. The indexer needs a provider that serves `eth_getLogs`. |
| `MAX_FEE_PER_GAS_GWEI`, `MAX_PRIORITY_FEE_PER_GAS_GWEI` | all Hardhat scripts | Optional. On `base_sepolia` the script refuses values above 0.1 and 0.02 gwei. Without them it uses the tip that the node suggests, never above those limits. If the base fee is higher than the limit, it stops before the first transaction, or waits up to 15 minutes in the middle of a run. |
| `RPC_OPERATION_DELAY_MS` | all Hardhat scripts | Optional pause between operations if the RPC rate-limits. |
| `FOUNDER_ADDRESS` | stack, wiring, verify | Founder; default guardian. Defaults to the deployer. |
| `TREASURY_VAULT` | stack, wiring | Ignored by the Safe flow: the provisioned Safe overrides it. Leave it unset. |
| `TREASURY_GUARDIANS` | stack, wiring, verify | Optional comma list. Defaults to the founder. In a governance-managed community, list the deployer only if they are also a founder: they keep the guardian role after the handoff, and VERIFY does not flag a deployer listed by mistake. The wizard applies the same rule to its founder wallets. |
| `INITIAL_MEMBERSHIP_TOKENS` | stack, wiring | Wei amount minted to the founder. `> 0` selects **governance-managed** (handoff to the Timelock); `0` leaves the community admin-managed. |
| `HANDOFF_TO_GOVERNANCE` | stack, wiring | Optional `true`/`false`. `true` requires `INITIAL_MEMBERSHIP_TOKENS > 0`. |
| `COMMUNITY_NAME`, `COMMUNITY_DESCRIPTION`, `COMMUNITY_METADATA_URI` | stack, wiring | Community identity. |
| `TREASURY_STABLE_TOKEN`, `SUPPORTED_TOKENS` | stack, wiring | The store's payment token (Base Sepolia USDC; it is the token every Marketplace order is paid in) and the accepted tokens. **Set `TREASURY_STABLE_TOKEN`:** unset, it defaults to the deployer wallet address, the Marketplace keeps it forever and VERIFY still passes. |
| `COMMERCE_ARBITRATOR` | wiring, verify | ERC-792 arbitrator contract for store claims. Unset, no order can be claimed, and after the handoff only a governance proposal can set it. |
| `INVESTMENT_ARBITRATOR` | wiring, verify | Optional ERC-792 arbitrator contract for investment milestones (`InvestmentCohortManager.setArbitrator`). Unset, rounds with milestones cannot be created (single-tranche rounds still can), and after the handoff only a governance proposal can set it. Kleros V2 has no gateway on Base yet: whatever contract you set here is **not an external jury** and must be described that way in the investment terms. The script refuses an address with no code. |
| `WORK_OFFERS_ARBITRATOR` | wiring, verify | Optional ERC-792 arbitrator contract for work offers (`WorkOffers.setArbitrator`). Unset, no work offer can be published, and after the handoff only a governance proposal can set it. The script refuses an address with no code. See "Arbitrators" below. |
| `JURY_VRF_WRAPPER` | stack, wiring, verify | Optional. Chainlink's Wrapper, which gives the random number of each jury. Unset, the scripts use the address set for the network. On a network with no address set and no variable, the deploy stops before its first transaction. See [the Wrapper of each network](../contracts/JuryRandomness.md#settings). |
| `JURY_VRF_CONFIRMATIONS` | stack, wiring, verify | Optional. Blocks Chainlink waits before it answers, a whole number from 0 to 200. Unset, the scripts use the value set for the network. The JuryRandomness contract keeps it forever. |
| `EXECUTION_DELAY`, `PROPOSAL_THRESHOLD` | stack, wiring | Timelock delay in seconds, and threshold. The voting delay (1 day) and period (5 days) are not variables: they come from `contracts/libs/GovernanceTiming.sol`, and `VOTING_DELAY` and `VOTING_PERIOD` are no longer read. |
| `VERIFIER_PANEL_SIZE`, `VERIFIER_MIN`, `MAX_PANELS_PER_EPOCH`, `USE_VPT_WEIGHTING`, `MAX_WEIGHT_PER_VERIFIER`, `COOLDOWN_AFTER_FRAUD`, `VPT_METADATA_URI` | stack, wiring | Verification parameters. |
| `INVESTOR_SHARE_CAP_BPS`, `WORK_SHARE_BPS` | stack, wiring | Revenue policy, in bps (0 to 10000). The cap is the most of each sale committed to investor cohorts; the work share splits the rest between positions and treasury. Defaults `5000` and `5000`; governance can change them later. |
| `SHIFT_FORCE_REDEPLOY_SHARED_INFRA` | shared infra | `1` forces a new shared infra even if the record points at live code. See step 3. |

Export the community configuration once, in the same shell, before steps 3.2 to 3.4. Replace every `<...>` placeholder; none of these is a secret, and `PRIVATE_KEY` and `RPC_BASE_SEPOLIA` stay in your untracked environment. The `cast` commands of this guide read `RPC_BASE_SEPOLIA` from the shell: a value that is only in `.env` is empty there, so load it in the shell too.

```bash
export COMMUNITY_NAME="<community name>"
export FOUNDER_ADDRESS=<founder wallet address>
export TREASURY_GUARDIANS=<founder wallet address>[,<second guardian address>]   # the deployer only if they are a founder
export INITIAL_MEMBERSHIP_TOKENS=<founder token amount in wei>                   # > 0 => governance-managed; unset or 0 ends admin-managed
export TREASURY_STABLE_TOKEN=<Base Sepolia USDC address>
export SUPPORTED_TOKENS=<Base Sepolia USDC address>
export COMMERCE_ARBITRATOR=<arbitrator contract address>   # leave unset to deploy without claims
export INVESTMENT_ARBITRATOR=<arbitrator contract address> # leave unset to deploy without milestone rounds
export WORK_OFFERS_ARBITRATOR=<arbitrator contract address> # leave unset to deploy without work offers
# export JURY_VRF_WRAPPER=<VRF wrapper address>             # only to replace the one set for the network
# export JURY_VRF_CONFIRMATIONS=<blocks>                    # only to replace the one set for the network
export INVESTOR_SHARE_CAP_BPS=5000                          # default
export WORK_SHARE_BPS=5000                                  # default
unset SHIFT_ENABLE_LEGACY_DEPLOY SHIFT_ENABLE_BACKFILL SHIFT_ENABLE_MIXED_MODE    # any of these makes every deploy step throw
```

The post-deploy wiring and VERIFY scripts rebuild the config from the same variables, so **export the same values for steps 3.3 and 3.4** that you used for the deploy in step 3.2. A different `FOUNDER_ADDRESS` or `TREASURY_GUARDIANS` makes VERIFY fail on the guardian check.

**Arbitrators.** The three arbitrators are independent; they can be the same contract. The scripts and the wizard set them with empty `extraData` (`0x`). To choose a court, or to set an arbitrator later, call `setArbitrator(address,bytes)` on the module:

- Admin-managed: the admin wallet sends it, for example `cast send <workOffers> "setArbitrator(address,bytes)" <arbitrator> <extraData> --rpc-url $RPC_BASE_SEPOLIA --account <name>`.
- Governance-managed: the same call goes in a governance proposal.

Offers, rounds and disputes that already exist keep the arbitrator they had. The arbitrator has 90 days to rule. The limit is a safety net for an arbitrator that never answers; the normal duration depends on the court chosen in `extraData`, so choose one with short periods. With Kleros, some courts resolve in about a week, and the general one can take several weeks with appeals.

The scripts refuse production networks, such as Base, and networks without fee limits. For another network, read [Deploy on Another Network](./Deploy-On-Another-Network.md).

## 3. Deploy, in order

The one-liner `pnpm deploy:base-sepolia` runs the four scripts back to back. Run them one at a time the first time, so you can capture the start block (the indexer needs it) and stop on a failure.

**3.0 Reset the deployment record.** The previous record points at live (old) shared infra, which the library would reuse. The old record stays in git history.

```bash
rm deployments/base_sepolia.json deployments/latest.json
```

(Alternative: keep the files and export `SHIFT_FORCE_REDEPLOY_SHARED_INFRA=1` for step 3.1. Then `startBlock` keeps the old, lower value: set `START_BLOCK` and the indexer's `COMMUNITY_REGISTRY_START_BLOCK` to the block of the new registry instead (the block of its deploy transaction). The old value does no harm, but the indexer replays more blocks than needed.)

**3.1 Shared infra** (9 transactions, about 13.6M gas)

```bash
npx hardhat run scripts/hardhat/deploy-shared-infra.ts --network base_sepolia
START_BLOCK=$(jq -r .startBlock deployments/base_sepolia.json); echo "$START_BLOCK"
```

Writes `deployments/base_sepolia.json` and `deployments/latest.json` (`addresses`: `paramController`, `communityRegistry`, `bootstrapCoordinator` and the five `*LayerFactory`; `startBlock`). Prints the `NEXT_PUBLIC_*` lines for the Manager (section 5).

Write the value of `START_BLOCK` down now. Step 3.2 replaces `startBlock` in the record with the block where the deploy of that community **started**. The indexer needs the earlier one, to see every community of the registry.

**3.2 Community stack with Safe, guard and helper** (66 transactions, about 73.4M gas)

```bash
npx hardhat run scripts/hardhat/deploy-community-stack.ts --network base_sepolia
```

In order: `AccessManager`, the Safe (`SafeProxyFactory.createProxyWithNonce`, deterministic per community id, and another one when that Safe already has a guard, as when this deployer created community 1 of an earlier registry; owner = deployer, threshold 1, canonical singleton and fallback handler), the community contracts, `SafeHandoffHelper`, `TreasuryPolicyGuard` (pins the helper code hash), the guard installed on the Safe (module guard first, then transaction guard, through `execTransaction`), `TreasuryAdapter.setGuard`, then the remaining modules, `registerCommunity` and the 27 `setModuleAddress` calls. Prints `✅ Community stack deployed (communityId=N)` and the authority mode it will reach.

Writes the full record (`communityId`, every module address, plus `treasurySafe`, `treasuryGuard`, `safeHandoffHelper`, `safeSingleton`, `safeFallbackHandler`, `safeProxyFactory`, `safeCodeHashes`, `configuration`).

Check the payment token before going on; it cannot be changed later:

```bash
cast call "$(jq -r .addresses.marketplace deployments/base_sepolia.json)" "usdc()(address)" --rpc-url $RPC_BASE_SEPOLIA
```

It must print the Base Sepolia USDC address.

**3.3 Role wiring and governance handoff** (111 transactions, about 8.4M gas)

```bash
npx hardhat run scripts/hardhat/post-deploy-role-wiring.ts --network base_sepolia
```

Applies every row of the access matrix (`apps/web/lib/deploy/access-matrix.json`, 143 selector rows), grants the guardian role and `INVESTOR_APPROVAL_OBJECTION_ROLE` (22) to the Marketplace, wires the investor contracts (InvestorApproval set once on the CohortRegistry and the Marketplace, the CohortRegistry's revenue router and cohort manager, the Marketplace router, and the investment arbitrator when `INVESTMENT_ARBITRATOR` is set), allows `RevenueRouter.withdrawTreasury` as a treasury call so the Safe can collect its part of the sales, wires work offers (registers WorkOffers as the `workOffers` extension module, allows `WorkOffers.publish` as a treasury call and sets its arbitrator when `WORK_OFFERS_ARBITRATOR` is set), wires the jury draws (role 23 to Engagements, role 24 to JuryRandomness and `Engagements.setJuryRandomness`; until then nobody can submit work), mints the founder tokens, binds the guard to the Timelock, then, in governance-managed mode, hands the Safe to the Timelock (`SafeHandoffHelper.completeHandoff`), transfers the registry admin, rotates the community-member course verifier and revokes the deployer's ADMIN. Prints `✅ Role wiring complete (communityId=N, authority=governance-managed)`.

**3.4 VERIFY** (read-only)

```bash
npx hardhat run scripts/hardhat/verify-community-deployment.ts --network base_sepolia
```

Prints `✅ Verification checks passed for communityId=N (governance-managed)`. Any thrown error names the failed invariant; do not continue to the indexer until this passes.

**3.5 Record the handoff helper (optional, saves gas for the next community).** Step 3.2 deployed a `SafeHandoffHelper` because `config/safe-deployments.json` has `"safeHandoffHelper": null` for chain `84532`. To reuse it for later communities (scripts and wizard), set that field to the deployed address (`jq -r .addresses.safeHandoffHelper deployments/base_sepolia.json`) and commit. The deploy checks its code hash against the compiled artifact before it installs a guard that pins it.

## 4. Commit the deployment record

```bash
git add deployments/base_sepolia.json deployments/latest.json config/safe-deployments.json
git commit -m "chore(deployments): record the Base Sepolia redeploy"
```

Addresses are public chain data; no key or RPC URL is in these files. `deployments/latest.json` is overwritten by every network's run, so only commit it if its `network` is `base_sepolia`.

## 5. Indexer and Manager

**Indexer (Railway service variables, names only):** `PONDER_NETWORK` (`base_sepolia`), `COMMUNITY_REGISTRY_ADDRESS` (new `communityRegistry`), `COMMUNITY_REGISTRY_START_BLOCK` (the `START_BLOCK` from step 3.1), `COMMUNITY_REGISTRY_CHAIN_ID` (`84532`), `RPC_BASE_SEPOLIA`, `DATABASE_URL`, `TREASURY_TRACKED_TOKENS` (the Base Sepolia USDC address; without it direct USDC transfers to the Safe are not recorded), and the optional tuning variables `PONDER_RPC_MAX_BLOCK_RANGE`, `PONDER_MAX_REQUESTS_PER_SECOND`, `PONDER_POLLING_INTERVAL_MS`, `PONDER_HISTORICAL_MIN_BLOCK_RANGE`. The catch-up of a newly registered module has optional limits too, with defaults that fit Base Sepolia: `INDEXER_CATCH_UP_MAX_BLOCKS` (1,296,000), `INDEXER_CATCH_UP_MAX_REQUESTS` (5,000), `INDEXER_CATCH_UP_RETRIES` (5), `INDEXER_CATCH_UP_RETRY_MS` (1,000); see `apps/indexer/README.md`. The indexer creates the schema `shift_indexer_state` in that database (one table, `catch_up_failures`); dropping it only forgets the failures counted so far.

1. Set the three registry variables, then redeploy the service. Add `/config/**` to its watch paths in Railway: the indexer reads the list of networks from there, and without it a change only in that folder does not rebuild it.
2. On start, `apps/indexer/scripts/prepare-start.js` compares `COMMUNITY_REGISTRY_START_BLOCK` with the value stored in the database. If it changed it clears the Ponder app metadata so indexing restarts from the new block; the old community's rows are not deleted, but they belong to an unreachable registry. For a clean read model, point `DATABASE_URL` at an empty database instead.
3. Wait for catchup, then check `GET /health` and `GET /communities`. The new community must list the new modules, the treasury Safe and the guard.

Use the block at the end of shared infra (step 3.1) as the start block, not the later one that step 3.2 saves: the registry emits `ModuleAddressUpdated` during the community deploy, and the indexer discovers every module from those events.

**Manager (Vercel/host environment, names only):** `NEXT_PUBLIC_COMMUNITY_REGISTRY`, `NEXT_PUBLIC_PARAM_CONTROLLER`, `NEXT_PUBLIC_BOOTSTRAP_COORDINATOR`, `NEXT_PUBLIC_GOVERNANCE_LAYER_FACTORY`, `NEXT_PUBLIC_VERIFICATION_LAYER_FACTORY`, `NEXT_PUBLIC_ECONOMIC_LAYER_FACTORY`, `NEXT_PUBLIC_COMMERCE_LAYER_FACTORY`, `NEXT_PUBLIC_COORDINATION_LAYER_FACTORY` (the lines printed by step 3.1), plus `NEXT_PUBLIC_CHAIN_IDS` (`84532`), `NEXT_PUBLIC_RPC_BASE_SEPOLIA` (browser RPC read by `createShiftConfig` in `packages/shared/src/wagmi.ts`; falls back to `RPC_BASE_SEPOLIA`, then to the public endpoint), `NEXT_PUBLIC_INDEXER_API_URL`, `NEXT_PUBLIC_GRAPHQL_URL`. Redeploy the Manager after changing them.

## 6. Post-deploy verification

```bash
D=deployments/base_sepolia.json
RPC=$RPC_BASE_SEPOLIA
SAFE=$(jq -r .addresses.treasurySafe $D);  GUARD=$(jq -r .addresses.treasuryGuard $D)
TL=$(jq -r .addresses.timelock $D);        AM=$(jq -r .addresses.accessManager $D)
REG=$(jq -r .addresses.communityRegistry $D); CID=$(jq -r .communityId $D)
DEPLOYER=$(jq -r .deployer $D);            GUARDIAN=${FOUNDER_ADDRESS:-$DEPLOYER}
ENG=$(jq -r .addresses.engagements $D);    JR=$(jq -r .addresses.juryRandomness $D)
VM=$(jq -r .addresses.verifierManager $D)
```

| Check | Command | Expected |
| --- | --- | --- |
| Safe owners | `cast call $SAFE "getOwners()(address[])" --rpc-url $RPC` | `[<Timelock>]` |
| Safe threshold | `cast call $SAFE "getThreshold()(uint256)" --rpc-url $RPC` | `1` |
| Transaction guard | `cast storage $SAFE 0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8 --rpc-url $RPC` | the guard address, left-padded |
| Module guard | `cast storage $SAFE 0xb104e0b93118902c651344349b610029d694cfdec91c589c91ebafbcd0289947 --rpc-url $RPC` | the guard address, left-padded |
| No Safe modules | `cast call $SAFE "getModulesPaginated(address,uint256)(address[],address)" 0x0000000000000000000000000000000000000001 10 --rpc-url $RPC` | `[]` |
| Guard bound to Timelock | `cast call $GUARD "timelock()(address)" --rpc-url $RPC` | `<Timelock>` |
| Guard pins the helper | `cast call $GUARD "handoffHelper()(address)" --rpc-url $RPC` | the recorded `safeHandoffHelper` |
| Timelock is ADMIN | `cast call $AM "hasRole(uint64,address)(bool,uint32)" 0 $TL --rpc-url $RPC` | `true, 0` |
| Deployer lost ADMIN | `cast call $AM "hasRole(uint64,address)(bool,uint32)" 0 $DEPLOYER --rpc-url $RPC` | `false, 0` |
| Guardians granted | `cast call $AM "hasRole(uint64,address)(bool,uint32)" 18 $GUARDIAN --rpc-url $RPC`, once per address in `TREASURY_GUARDIANS` (unset: `$GUARDIAN` as defined above) | `true, 0` |
| Deployer guardian role | `cast call $AM "hasRole(uint64,address)(bool,uint32)" 18 $DEPLOYER --rpc-url $RPC` | `true, 0` if the deployer is one of those guardians (the default when the founder is the deployer), otherwise `false, 0` |
| Registry admin = Timelock only | `cast call $REG "communityAdmins(uint256,address)(bool)" $CID $DEPLOYER --rpc-url $RPC` (and `$TL`); `communityAdminCount(uint256)(uint256)` | `false`; `true`; `1` |
| Treasury consumers | `RevenueRouter.communityTreasuries()`, `HousingManager.communityTreasury()`, `getCommunityModules(cid).treasuryVault` | all `<Safe>` |
| Investor wiring (SHI-333) | `CohortRegistry.revenueRouter()`, `cohortManager()`, `investorApproval()`; `Marketplace.revenueRouter()`, `investorApproval()` | the community RevenueRouter, InvestmentCohortManager and InvestorApproval; the Marketplace router equal to the registry's |
| Marketplace objection role | `cast call $AM "hasRole(uint64,address)(bool,uint32)" 22 <marketplace> --rpc-url $RPC` | `true, 0` |
| Investment arbitrator | `InvestmentCohortManager.arbitrator()` | `INVESTMENT_ARBITRATOR`, or zero when unset |
| Request hub of this community | `cast call <requestHub> "communityId()(uint256)" --rpc-url $RPC` | `$CID` |
| Work offers registered | `cast call $REG "extensionModules(uint256,bytes32)(address)" $CID $(cast keccak workOffers) --rpc-url $RPC` | the recorded `workOffers` |
| Treasury can collect its sales revenue | `TreasuryAdapter.callAllowed(<revenueRouter>, <withdraw selector>)`; the selector is `cast sig "withdrawTreasury(address,uint256,address)"` | `true` |
| Treasury can publish offers | `TreasuryAdapter.callAllowed(<workOffers>, <publish selector>)`; the selector is `cast sig "publish(uint256,address,uint256,uint32,address,string)"` | `true` |
| Work offers arbitrator | `WorkOffers.arbitrator()` | `WORK_OFFERS_ARBITRATOR`, or zero when unset |
| Jury draws: provider | `cast call $ENG "juryRandomness()(address)" --rpc-url $RPC` | `$JR` |
| Jury draws: Wrapper | `cast call $JR "wrapper()(address)" --rpc-url $RPC` | the [Wrapper of the network](../contracts/JuryRandomness.md#settings), or `JURY_VRF_WRAPPER` |
| Jury draws: confirmations | `cast call $JR "confirmations()(uint16)" --rpc-url $RPC` | the value set for the network, or `JURY_VRF_CONFIRMATIONS` |
| Jury draws: roles of Engagements | `cast call $AM "hasRole(uint64,address)(bool,uint32)" 23 $ENG --rpc-url $RPC`, and the same with `15` | `true, 0` for both |
| Jury draws: role of JuryRandomness | `cast call $AM "hasRole(uint64,address)(bool,uint32)" 24 $JR --rpc-url $RPC` | `true, 0` |
| Jury draws: restricted functions | `cast call $AM "getTargetFunctionRole(address,bytes4)(uint64)" <contract> $(cast sig "<function>") --rpc-url $RPC`, for `$JR` `request(uint256,uint256)`, `$ENG` `assignJury(uint256,uint256)`, `$VM` `freezeJury(uint256,uint256,address[])` and `$VM` `drawJury(uint256,uint256)` | `23`, `24`, `15`, `15` |
| Revenue policy | `ParamController.getRevenuePolicy(cid)(uint16,uint16)` | `INVESTOR_SHARE_CAP_BPS`, `WORK_SHARE_BPS` (default `5000`, `5000`) |
| Pause switches | `paused()(bool)` on each of cohortRegistry, commerceDisputes, investmentCohortManager, housingManager, marketplace, storeCatalog, revenueRouter, treasuryAdapter, workOffers; `pausedUntil()(uint256)` on the guard | `false`; `0` |

The table is for a governance-managed community. In an admin-managed one, these rows are different:

| Check | Expected when admin-managed |
| --- | --- |
| Safe owners | `[<deployer>]` |
| Timelock is ADMIN | `false, 0` |
| Deployer lost ADMIN | `true, 0` |
| Registry admin | `true` for the deployer, `false` for the Timelock, `1` |

`verify-community-deployment.ts` stops at the first problem and names it. It checks:

- **Record:** every module that CommunityRegistry lists is the one in the record and has code. When the treasury is a contract, the record must name it as `treasurySafe` together with its `treasuryGuard`; `ALLOW_MISSING_MODULES` does not skip this. A treasury that is a wallet is not checked. A contract is refused in a community deployed without a guarded Safe (legacy flow), which only accepts a wallet.
- **Functions:** every row of the access matrix has its role in the AccessManager, no contract of the record is closed, and only `ADMIN_ROLE` manages each role.
- **Roles:** each module holds its roles with no delay, including the minter role (`11`) and the role `15` of Engagements. The roles 15, 23 and 24 have no other holder. If the RPC does not serve the role history, VERIFY warns and checks only the known accounts. The same applies to the next point.
- **Other wallets with power:** nobody else holds `ADMIN_ROLE`, or the admin, proposer or canceller role of the Timelock. The message names the wallet and the command that revokes the role. VERIFY fails in a governance-managed community and only warns in an admin-managed one.
- **Timelock:** the Governor holds its three roles. The deployer holds only `DEFAULT_ADMIN_ROLE` in an admin-managed community, and none in a governance-managed one.
- **Wiring:** the community of the RequestHub, investors, the treasury call that collects the sales revenue, work offers, jury draws (provider, Wrapper and confirmations), the arbitrators you set, the code hashes of the guard and the helper, and the member-course verifier.

The handoff (step 3.3 or `handoff-community-governance.ts`) checks the same points before its first transaction, and refuses to start if another wallet holds one of those powers. The deploy wizard and the "Move to governance" page of the Manager check them too. If the network node does not answer, they say so and ask you to try again; they never continue with something they could not read.

Both transitions need the whole history of role grants, because a wallet that is missing from it could keep its power unseen:

- **Manager and deploy wizard:** if the node limits the range of a query, they read the history in parts from the block where the AccessManager was created, and show the progress and the minutes left. With 500 blocks per query, a community one week old takes about 7 minutes. If the read will take more than 10 minutes, the screen says so at the start: use an RPC that serves a larger range for this step. If the read stops, trying again without reloading the page goes on from where it was. The handoff stops if some part is missing. The verification after it, and the one of an admin-managed community, show a warning instead. A node that limits the range must also keep old state, to find that block; the wizard does not need it for a community it just deployed. Any node must also have the receipt of the transaction that created the AccessManager, which proves that the history starts there. Otherwise, use another RPC. The wizard and the page read the new grants again right before each step that cannot be undone, and stop if another wallet got one of those powers. Revoke it and resume.
- **`handoff-community-governance.ts` and VERIFY:** they read the history in the same way, from the block in the deployment record, and print the progress. The handoff stops if some part is missing, and VERIFY shows a warning. The handoff also reads the new grants again right before each step that cannot be undone. To hand over without it, first check by hand every `RoleGranted` event of the AccessManager and the Timelock, and then set `ALLOW_UNREAD_ROLE_HISTORY=true`. `ALLOW_MISSING_MODULES` does not accept it.

It does not check these points, so run their `cast` commands yourself:

- The pause switches and the `HousingManager` treasury.
- Whether an address outside the expected guardians holds the guardian role. This includes the deployer row when it expects `false`.
- Extra holders of the remaining roles, and functions outside the matrix that were given a role.

The other commands are an independent read of the chain for the run log. For a governance-managed community, this one also reads the matrix without the scripts (expected `"ok": true`):

```bash
pnpm --filter @shift/web verify:access-wiring --rpcUrl $RPC --chain base_sepolia $(jq -r '.addresses | to_entries[] | "--\(.key) \(.value)"' $D)
```

Then run the Base Sepolia admin validation in [BaseSepolia-Admin-Validation-Runbook.md](BaseSepolia-Admin-Validation-Runbook.md).

## 6b. Store smoke test (after VERIFY)

The store is opened by the wiring step (`StoreCatalog.setCommunityActive(true)`). This checks the buying, delivery and claim paths end to end with a small test offer. Run it from the Manager; every write simulates first and tells you whether your wallet can do it directly or needs a proposal.

In a **governance-managed** community no wallet is "the admin": the steps done "as the admin" below go through a proposal, or through a holder of a position that governance has allowed. The Manager does not yet let you propose `createOffer`, so this test is run most easily on an admin-managed community.

1. **Offer.** Open `/communities/<id>/commerce/marketplace/admin` as the admin and create an offer: stock type `0` (counted), base price `1000000` (1 USDC, 6 decimals), stock `3`, the zero role as delivery role, and position token id `0` (acting as the authority). The offer appears in `/communities/<id>/commerce/marketplace` once the indexer catches up.
2. **Purchase.** From a second wallet holding Base Sepolia USDC, press Approve USDC and then Buy. The order shows as In escrow and the offer's stock drops to `2`.
3. **Delivery.** In the admin page, mark the order delivered (position token id `0`). The order becomes Delivered and the claim window starts (3 days by default).
4. **Cancel undelivered.** Buy once more and do not deliver; after the delivery period (14 days by default, `STORE_DELIVERY_PERIOD` in ParamController) the buyer's Cancel button appears in My orders and a Refund the buyer button appears in the store manager. Use the second one from an admin wallet: the full payment returns to the buyer.
5. **Settlement.** When the claim window ends, Settle the order from any wallet; the USDC reaches the RevenueRouter. To test faster, a governance setting of `STORE_CLAIM_WINDOW` as low as 1 day is allowed.
6. **Claims (only with an arbitrator).** Without `CommerceDisputes.setArbitrator` the buyer cannot claim and the offer says so before the purchase. If an arbitrator is configured, claim from the buyer wallet, answer from the admin wallet (accept, counteroffer or send to the jury) and check the order's final state.
7. **Sanctions.** In `/communities/<id>/commerce/sanctions`, sanction a test position token and lift it again. While it is suspended its revenue share goes to the treasury.

Expected: every step shows its status in the transaction list and none of them touches funds other than the test order.

To test a jury draw, follow [section 2.7 of the admin validation runbook](BaseSepolia-Admin-Validation-Runbook.md#27-test-a-jury-draw). Whoever submits work or an appeal pays the draw in the network's native currency, so fund those wallets too.

To test work offers, follow section 2.6 of the [admin validation runbook](BaseSepolia-Admin-Validation-Runbook.md). If you ever replace a community's Engagements contract, read first the operating notes of [WorkOffers](../contracts/WorkOffers.md): the old one must keep its roles until the work already taken is decided.

## 7. Expected gas and cost

Gas units from the local rehearsal (execution gas; the Safe contracts are canonical and not redeployed). Measured on 2026-12-20 with the final contracts:

| Phase | Script | Transactions | Gas |
| --- | --- | ---: | ---: |
| Shared infra | `deploy-shared-infra.ts` | 9 | 13,618,241 |
| Community stack, Safe, guard, helper | `deploy-community-stack.ts` | 66 | 73,389,895 |
| Role wiring and governance handoff | `post-deploy-role-wiring.ts` | 111 | 8,406,391 |
| VERIFY | `verify-community-deployment.ts` | 0 | 0 |
| **Total** | | **186** | **95,414,527** |

A second community on the same shared infra costs steps 3.2 and 3.3 only: about 81.8M gas (about 81.4M if the helper is reused).

Largest deployments: CommunityRegistry 5.79M, ShiftGovernor 4.82M, Engagements 4.20M, InvestmentCohortManager 3.95M, DraftsManager 3.56M, ValuableActionRegistry 3.52M, VerifierElection 3.47M, TreasuryPolicyGuard 3.31M, HousingManager 3.21M, WorkOffers 3.17M. Safe provisioning is cheap: proxy creation 0.25M, guard installation 0.18M, handoff 0.27M.

Cost is an **assumption**, not a measurement: Base Sepolia execution gas has recently cost far below 0.1 gwei, which is also the maximum the scripts accept. At the cap, 95.4M gas is about 0.0095 ETH; at 0.01 gwei about 0.001 ETH. The L1 data fee for the creation bytecode is not included and is the larger unknown. Fund the deployer with at least **0.05 ETH** (5 to 50 times the execution estimate) and measure the real consumption on the first run.

These limits apply to the scripts. In the deploy wizard and the "Move to governance" page your wallet chooses the fees: before you confirm, check that the priority fee is not far above 0.02 gwei, and lower it in the wallet if it is.

## 8. If a step fails

All four scripts are safe to stop after any transaction; none of them rolls back. Decide by where it stopped:

| Stopped at | State | What to do |
| --- | --- | --- |
| 3.1 shared infra | Some shared contracts deployed, record incomplete | Re-run 3.1 with `SHIFT_FORCE_REDEPLOY_SHARED_INFRA=1`. Orphaned contracts are harmless. |
| 3.2 before the community is registered | New contracts without a registered community | Re-run 3.2 with the same environment. It deploys a new stack for the same community id. A Safe without a guard is used again. A Safe with a guard is left alone, and the new stack gets another Safe. |
| 3.2 after the community is registered | An incomplete community in the registry, which the indexer and the Manager also list, and no record of it | Re-run 3.2 with the same environment. It deploys a complete community with the next id. Use the `communityId` of the new record, and leave the incomplete one unused. |
| 3.3 before the deployer's ADMIN is revoked | Community registered, some roles or handoff steps missing | Re-run 3.3 with the same environment. Role grants skip roles already held, and each handoff step (Safe, member-course verifier, registry admin, ADMIN grant) checks its own state first. |
| 3.3 after the timelock received ADMIN | VERIFY reports an ambiguous authority state, that the deployer holds a role on the timelock, or that it still owns the treasury Safe | Re-run 3.3 with the same environment, or `handoff-community-governance.ts`. Either one finishes what is left, also when the deployer already gave up its ADMIN. If the Safe was left behind because the record did not name it, add `treasurySafe` and `treasuryGuard` to the record first. If only governance can do a missing step, the message names the contract and the call for the proposal. Then re-run VERIFY. |
| 3.4 VERIFY fails | The message names the invariant | Fix the named gap, then re-run VERIFY. `handoff-community-governance.ts` finishes an admin-managed community that must be handed off; `fix-admin-handoff.ts` only moves AccessManager ADMIN (it does not move the Safe or the registry admin), so prefer re-running 3.3. Never edit the deployment record by hand to make VERIFY pass. |
| Transaction not mined | The script names the transaction every minute, with the most it pays and the base fee. Later transactions queue behind it | Usually wait: it is mined when the base fee comes down. To replace it, stop the script, run `npx hardhat run scripts/hardhat/bump-nonce.ts --network base_sepolia`, which sends a zero-value self-transfer with the same nonce, and run the same step again. It offers the limits of the network (0.1 / 0.02 gwei), or less with `MAX_FEE_PER_GAS_GWEI` and `MAX_PRIORITY_FEE_PER_GAS_GWEI`. The node only accepts it when both fees are at least 10 % above the ones of the stuck transaction; if it refuses, only waiting is left. |
| Base fee above the limit | Before the first transaction, the script stops and sends nothing. Later, it waits up to 15 minutes, and then stops and says how many transactions were sent | Run the same step again when the base fee is lower. |

To abandon the whole attempt: leave the new contracts unused, restore the previous record with `git checkout deployments`, and point the indexer and Manager back at the old registry. Deployed contracts cannot be deleted and the Safe cannot be moved to another guard without the guard's own announced admin flow, so a failed attempt costs gas, not funds: the treasury Safe holds nothing until a community uses it.

## 9. Known limits of this checklist

- The rehearsal runs on an in-process network with Safe v1.5.0 deployed from artifacts. It does not exercise Base Sepolia RPC behavior (rate limits, nonce gaps, `eth_getLogs` range limits) or the canonical Safe code-hash check; the real run does.
- `deploy-hardhat-staged.ts` (`pnpm deploy:hardhat`) still uses the EOA treasury flag and does not test the Safe flow. Use `pnpm deploy:rehearse` for the Safe flow.
- Mainnet (8453) is refused by the Safe flow until the independent audit is done.
