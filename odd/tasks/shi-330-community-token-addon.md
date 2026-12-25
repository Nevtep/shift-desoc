# SHI-330: community token, an optional add-on

Objective: a community can have its own ERC20, issued only when a valuable action of a member is approved. It uses the add-on connector of SHI-329 and no existing contract changes.
Branch: `feat/SHI-330/community-token-addon` from `ia/develop` (62c991cc). One PR (`single-pr`). Runners: `forge test`, `pnpm cov:gate`, `pnpm hh:test`, `pnpm deploy:rehearse`, `pnpm --filter @shift/web test:unit`.
Source of truth: the spec in Linear SHI-330, approved by the owner on 2026-12-20 (quoted in the Log).

## Specs

- S1 Issue: when a WORK SBT is issued, its holder receives the amount set for that action type, in the same transaction. No amount set means no tokens.
- S2 Only that: nobody can mint in another way, not even governance. Positions, roles, credentials and investments pay nothing.
- S3 Amounts: the authority of the community (admin, then governance after the handoff) sets them per action type. A change applies to later approvals only. No cap.
- S4 Token: transferable, no backing, 18 decimals. Name and symbol are chosen at deploy and do not change.
- S5 Failed payment: if the payment of a notice failed, anyone can call a function that pays that SBT to its holder, once. It pays only SBTs issued while the add-on was installed.
- S6 No burn: a WORK SBT never ends, so nothing is taken back.
- S7 Removal: removing the add-on stops the issue. Tokens already issued stay with their holders.
- S8 The notice fits well inside `ADDON_GAS` (200,000), also for the first payment of a new holder, and no amount makes an approval fail.
- S9 Store: the community accepts it with the existing `Marketplace.proposeCurrency`, with the same objection window for investors. Nothing new in the contract.
- S10 Manager: deploy and install it from the community settings, set the amount per action, and show the supply and the balance of the member. It checks how the token was created, its code and its settings before installing, says that the token has no backing and no cap, and works directly or by proposal.
- S11 Docs in English and Spanish under `addons/`. It is an add-on, not core. No product or app is named and no value or profit is promised.

## Non-goals

Any change in an existing contract, the indexer, the deploy wizard, a burn, vesting, a price, a liquidity pool, voting power.

## Design

`contracts/addons/CommunityTokenAddon.sol`: `ERC20` + `AccessManaged` + `IShiftAddon`. One contract per community.

| Point | Solution |
|---|---|
| Who sends notices | `onTokenIssued` reverts unless the caller is the SBT contract fixed at deploy. The token takes the AccessManager of that SBT, so a wrong authority cannot be passed |
| Course and credential ids | The SBT keeps the course id in `actionTypeId`. `_pay` reads the kind from the SBT first and stops if it is not WORK |
| Change of amount and late payment | The history of each amount is kept by SBT id, not by date. Ids only grow, so "issued before or after the change" is exact, also when both are in one block. The notice and the late payment read the same history |
| Once | `statusOf[tokenId]`, set to `PAID` before the tokens are issued. A second notice of the same SBT does nothing |
| Issued while installed | `onTokenIssued` first marks the SBT as `NOTICED` and then pays in an inner call that may fail (`PaymentFailed`). `pay` accepts only marked SBTs. So an SBT issued before the installation, or while the token was removed, never pays, with no need to know the date of the installation or to set amounts to zero |
| The mark cannot fail | The SBT contract refuses the transaction if it cannot give the 200,000 of gas. The mark is one write, before the inner call, and that call can take 63/64 of the gas left at most. Tested with an inner call that uses all the gas |
| One entry to pay | The notice and the late payment use the same public function, `pay`, so both follow the same rules |
| Who created the token | The Manager creates it with CREATE2 through the public deployer `0x4e59b44847b379578588920cA78FbF26c0B4956C` and calculates the address again from the bundled creation code, the SBT contract, the name and the symbol. Only the token at that address can be installed |
| No other way to issue | `_mint` is only called by `_pay`. No owner, no minter role, no initial supply |
| Absurd amount | The type of the amount is `uint208`, about 4 x 10^44 tokens. The supply would need 2^48 payments of the maximum to overflow, so a payment cannot fail because of a large amount |
| A holder that is a contract | While it receives the SBT, the data of that SBT is not stored yet: it has no action type, so a payment asked at that moment is refused and the notice pays it after |

## Known limits

- The token pays every WORK SBT and cannot tell how it was issued: the SBT does not say which engagement it came from. Two roles can issue one without an engagement: `VALUABLE_ACTION_REGISTRY_ISSUER_ROLE` (`ValuableActionRegistry.issueEngagement`) and `VALUABLE_ACTION_SBT_MANAGER_ROLE` (directly in the SBT contract). The deploy gives both to contracts of the community only.
- One token for each name and symbol in a community: the salt is fixed. Two tokens with the same name and symbol could not be told apart by a voter.
- The address depends on every byte of the creation code, its metadata included. If the contract or the compiler changes, the Manager must keep the old code to recognize the tokens already created. A test fails if the bundled creation code changes.
- The Manager creates tokens only on networks that have the public deployer. Base Sepolia has it.
- The credit that a juror claims for verifying is a WORK SBT of the verification action. It pays only if the community sets an amount for that action.
- Sales in the token pay positions and the treasury. Investors are paid only from sales in the investment currency, as with any other currency of the store.

## Tasks

| ID | Specs | Work | Route | Status |
|---|---|---|---|---|
| T1 | S1-S9 | Contract and Foundry tests | inline | done: RED 25 of 29 failing, GREEN 29 of 29 |
| T2 | S10 | ABI and bundle of the new contract; the others do not change | inline | done: 36 existing bundles equal |
| T3 | S10 | Manager: deploy, checks, install, amounts, late payment, supply and balance, proposal target | inline | done |
| T4 | S11 | Docs EN/ES and their index | inline | done |
| T6 | S5, S10, S11 | Corrections of the independent verifier (L12 to L16) | inline | done |
| T5 | all | Full checks | inline | done; independent verifier and audit pending |

## Checks

`forge test` (new suite, SBT, add-ons, Marketplace, then all), `pnpm cov:gate`, `pnpm hh:test`, `pnpm deploy:rehearse` (95,472,140 gas), `node scripts/copy-web-deploy-artifacts.js --check` after `pnpm hh:compile --force`, web unit tests, web `tsc` (21 known errors).

Risk: items 2 and 3 (issue of tokens, permissions, a new contract interface used by the Manager). Independent verifier required before the PR.

## Log

- L1 2026-12-17 to 2026-12-20, owner, verbatim from the issue: "No se puede minar de otra forma que no sea con valuable actions. No tiene ningún uso en particular más que los de una ERC20… no está respaldado en nada más que en la comunidad". On a cap: "No le veo necesidad". On burning: "No podría, cuando se revoca un engagement, a alguien hacer un burn del RC20?" (closed: revoking an engagement no longer exists). On the spec: "Sí, aprobado".
- L2 2026-12-20: history by SBT id chosen over dates. A date cannot order an issuance and a change of the same block.
- L3 2026-12-20: considered for the add-on that comes back: a function to record the removal, an id of the last notice, and amounts at zero. **Corrected the same day by L13**: this entry said that nothing inside the token can tell a failed notice from a removal. That is wrong: a mark written before the payment can.
- L4 2026-12-20, T1: 29 tests in `test/CommunityTokenAddon.t.sol` over the real SBT, AccessManager, Timelock, engagements with jury, credentials, cohorts, router and store. RED against a contract with the same functions and no behavior: 25 failed, the 4 that passed say that nothing is paid. GREEN: 29 of 29. Full Foundry suite: 1557 passed, 0 failed, 2 skipped.
- L5 2026-12-20, gas of a notice with every slot cold, against a limit of 200,000: 99,327 for the first payment of the token, 59,527 for a holder with balance, 89,742 for a new holder after 1,000 changes of the amount. The data read from the SBT has a fixed size, so a long description does not change it.
- L6 2026-12-20, T2: after `pnpm hh:compile --force` only the bundle of the new contract was missing; the 36 existing ones are equal. The permission matrix lists `setAmount` as not wired by the deploy flow, so it keeps the default of the AccessManager.
- L7 2026-12-20, T3: the token is recognized by its code: the bundled runtime code with the address of the SBT contract of this community in the place of the immutable, metadata aside. Compared also with the code of a token deployed on a local Hardhat network from the bundle. The proposal builder uses the token only when exactly one is installed; with two, the panel gives the data of the call instead.
- L8 2026-12-20, T3 evidence: the tests of the Manager were written before the panel, but they need the ABI and the bundle, so they first ran with the code in place and there is no RED run of them. Instead, the code was broken on purpose: allowlist entry removed, two tokens accepted, code not checked, and the three conditions of the installation ignored one by one. Each one fails a test. The tests of the installation had to be made stricter for that.
- L9 2026-12-20: web unit tests 2895 passed, 0 failed; web `tsc` 21 errors, all known.
- L10 2026-12-20, T5: `pnpm cov:gate` passed, `CommunityTokenAddon` 94.29% of lines and 100% of branches. `pnpm hh:test` 149 passed. `pnpm deploy:rehearse` 95,472,140 gas, the same as before. Bundle check: 37 of 37. Web unit tests with four new tests for the hooks: 2899 passed. Native review is off in this clone, so it did not run.
- L11 2026-12-20, not verified: the Manager in a browser, and any step on Base Sepolia.
- L12 2026-12-20, independent verifier on 54559e5c: the contract holds. One blocker in the Manager: the same runtime code with another constructor can hide a balance of 1e27 with a supply of 0, or amounts already set, and the check approved it. Corrections asked: CREATE2, the mark, both issuer roles, credentials, zero amounts and prices in the smallest unit.
- L13 2026-12-20, contract: mark first, then pay in an inner call. `isInstalled`, `NotInstalled` and the refusal of amounts before the installation are no longer needed and were removed; `paid` became `statusOf` and `payMissed` became `pay`. RED: 9 of 31 tests failed on the old behavior with the new names. GREEN: 32 of 32, with one more test for a second notice. Gas with every slot cold, against a limit of 200,000: 112,515 for the first payment of the token after 1,000 changes of the amount, 72,715 for a holder with balance.
- L14 2026-12-20, Manager: CREATE2 as in Design. The transaction goes through the network and account check of every other write (`useSendTransaction` in `hooks/useWriteContract.ts`). If the token of that name and symbol exists, nothing is sent and that one is offered. The page of a proposal that adds an add-on checks the address again for the voter, whoever wrote the proposal. `withoutMetadata` is not used by the token any more and `preflight.ts` is again as in `ia/develop`. The actions and their category come from the chain, so a credential is never offered for an amount.
- L15 2026-12-20, evidence on a local chain (anvil): deploy through the public deployer (1,473,761 gas), checks passed, second deploy refused; a token with the same runtime code and a hidden balance gives the problem `origin` and is not recognized when installed. Each new check of the Manager was broken on purpose and a test failed each time; one test had to be made stricter for that.
- L16 2026-12-20, checks after the corrections and the merge of `origin/ia/develop` (ea4ca12b, then 8ab16cb7): `forge test` 1560 passed, 0 failed, 2 skipped; `pnpm cov:gate` passed, `CommunityTokenAddon` 96.77% of lines and 100% of branches; `pnpm hh:test` 149 passed; `pnpm deploy:rehearse` 95,472,140 gas, as in `ia/develop`; bundles 37 of 37, the 36 old ones equal to `ia/develop`; web unit tests 3005 passed; web `tsc` 21 errors, all known; indexer integration 229, `check:events` and `check:compat` passed; indexer unit 339 of 340: `rpc-get-logs-range-limit` reads the Ponder patch installed in `node_modules`, which is linked to another worktree and was not installed again after the merge changed the patch. Not verified: the Manager in a browser and Base Sepolia.
- L17 2026-12-20, independent verifier passed e468a11b with no blockers. Follow-up: just after a deploy, a node one block behind has no code at the new address and the check said "not the token" until the address was typed again. Now an address with no code is read again 6 times, 2 s apart, and shown as being checked; after that it is the problem `missing`. Code that is there but different is still `code` at once, read once. RED: 3 tests failed (2 in the library, 1 in the hook); GREEN after the change (commit ced96cda).
- L18 2026-12-20, merged `origin/ia/develop` at 09c5ac93 (SHI-356, rewards in whole tokens) with no conflicts. The amount help and the docs now say that the Manager takes token amounts in whole tokens, like the membership reward of the action, and that the contract stores the smallest unit (aad8d4a2).
- L19 2026-12-20, checks at aad8d4a2: `forge test` 1568 passed, 0 failed, 2 skipped; `pnpm cov:gate` passed, `CommunityTokenAddon` 96.77% of lines and 100% of branches; `pnpm hh:test` 149 passed; `pnpm deploy:rehearse` 95,414,527 gas, as in `ia/develop`; bundles 37 of 37, the 36 old ones equal to `ia/develop`; web unit tests 3012 passed; web `tsc` 21 known errors; indexer integration 229, `check:events` and `check:compat` passed; indexer unit 339 of 340, the known Ponder patch test (`node_modules` is shared with another worktree, so no install was run).
- L20 2026-12-20, review of PR 256, both findings checked and real. (1) A prepared `setAmount` draft kept only the target id, so the composer resolved it to whichever token was installed when the draft was opened. The draft now saves the address (`lib/admin/module-call.ts`, `hooks/useWriteSurface.ts`) and the composer refuses it if the target now resolves elsewhere; this holds for every module target (7e8a505a). (2) The token panel read the add-ons with its own query, apart from the Add-ons panel. Both now use `useSbtAddons`, one wagmi query, so a refresh in one updates the other; a test with the real wagmi fails when the two caches are separate (c8a01ffd). RED: 3 tests and 1 file failing; GREEN. Web unit tests 3016 passed; web `tsc` 21 known errors.
