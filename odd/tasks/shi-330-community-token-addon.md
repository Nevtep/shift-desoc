# SHI-330: community token, an optional add-on

Objective: a community can have its own ERC20, issued only when a valuable action of a member is approved. It uses the add-on connector of SHI-329 and no existing contract changes.
Branch: `feat/SHI-330/community-token-addon` from `ia/develop` (62c991cc). One PR (`single-pr`). Runners: `forge test`, `pnpm cov:gate`, `pnpm hh:test`, `pnpm deploy:rehearse`, `pnpm --filter @shift/web test:unit`.
Source of truth: the spec in Linear SHI-330, approved by the owner on 2026-12-20 (quoted in the Log).

## Specs

- S1 Issue: when a WORK SBT is issued, its holder receives the amount set for that action type, in the same transaction. No amount set means no tokens.
- S2 Only that: nobody can mint in another way, not even governance. Positions, roles, credentials and investments pay nothing.
- S3 Amounts: the authority of the community (admin, then governance after the handoff) sets them per action type. A change applies to later approvals only. No cap.
- S4 Token: transferable, no backing, 18 decimals. Name and symbol are chosen at deploy and do not change.
- S5 Missed notice: if a notice failed, anyone can call a function that pays that SBT to its holder, once. It pays only SBTs issued after the add-on was installed.
- S6 No burn: a WORK SBT never ends, so nothing is taken back.
- S7 Removal: removing the add-on stops the issue. Tokens already issued stay with their holders.
- S8 The notice fits well inside `ADDON_GAS` (200,000), also for the first payment of a new holder, and no amount makes an approval fail.
- S9 Store: the community accepts it with the existing `Marketplace.proposeCurrency`, with the same objection window for investors. Nothing new in the contract.
- S10 Manager: deploy and install it from the community settings, set the amount per action, and show the supply and the balance of the member. It checks the code and the settings of the token before installing, says that the token has no backing and no cap, and works directly or by proposal.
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
| Once | `paid[tokenId]`, written before the tokens are issued |
| SBTs before the installation | An amount other than zero is refused while the add-on is not installed. So no SBT issued before the first installation has an amount, and no date of installation is needed |
| Removed add-on | It gets no notices, and the late payment is refused while it is not installed |
| Removed and added again | See "Known limits" |
| No other way to issue | `_mint` is only called by `_pay`. No owner, no minter role, no initial supply |
| Absurd amount | The type of the amount is `uint208`, about 4 x 10^44 tokens. The supply would need 2^48 payments of the maximum to overflow, so a payment cannot fail because of a large amount |
| A holder that is a contract | While it receives the SBT, the data of that SBT is not stored yet: it has no action type, so a payment asked at that moment is refused and the notice pays it after |

## Known limits

- Removed and added again: the SBT contract does not tell an add-on that it was removed, and a contract cannot read past events. If the amounts were left set, the SBTs issued in between can be claimed after the add-on is back, at the amount in force. To avoid it, set the amounts to zero when removing it, which is always allowed, and set them again once it is back.
- The token pays every WORK SBT. Whoever the community allows to issue SBTs can issue a WORK SBT without an engagement (`ValuableActionRegistry.issueEngagement`). The token cannot tell the two apart: the SBT does not say which engagement it came from. The deploy gives that role to modules of the community only.
- The credit that a juror claims for verifying is a WORK SBT of the verification action. It pays only if the community sets an amount for that action.
- Sales in the token pay positions and the treasury. Investors are paid only from sales in the investment currency, as with any other currency of the store.

## Tasks

| ID | Specs | Work | Route | Status |
|---|---|---|---|---|
| T1 | S1-S9 | Contract and Foundry tests | inline | done: RED 25 of 29 failing, GREEN 29 of 29 |
| T2 | S10 | ABI and bundle of the new contract; the others do not change | inline | done: 36 existing bundles equal |
| T3 | S10 | Manager: deploy, checks, install, amounts, late payment, supply and balance, proposal target | inline | done |
| T4 | S11 | Docs EN/ES and their index | inline | done |
| T5 | all | Full checks | inline | done; independent verifier and audit pending |

## Checks

`forge test` (new suite, SBT, add-ons, Marketplace, then all), `pnpm cov:gate`, `pnpm hh:test`, `pnpm deploy:rehearse` (95,472,140 gas), `node scripts/copy-web-deploy-artifacts.js --check` after `pnpm hh:compile --force`, web unit tests, web `tsc` (21 known errors).

Risk: items 2 and 3 (issue of tokens, permissions, a new contract interface used by the Manager). Independent verifier required before the PR.

## Log

- L1 2026-12-17 to 2026-12-20, owner, verbatim from the issue: "No se puede minar de otra forma que no sea con valuable actions. No tiene ningún uso en particular más que los de una ERC20… no está respaldado en nada más que en la comunidad". On a cap: "No le veo necesidad". On burning: "No podría, cuando se revoca un engagement, a alguien hacer un burn del RC20?" (closed: revoking an engagement no longer exists). On the spec: "Sí, aprobado".
- L2 2026-12-20: history by SBT id chosen over dates. A date cannot order an issuance and a change of the same block.
- L3 2026-12-20: considered for the add-on that comes back: a function to record the removal, and an id of the last notice. The first still depends on somebody calling it, and the second cannot tell a failed notice from a removal. Amounts at zero give the same result with no extra code.
- L4 2026-12-20, T1: 29 tests in `test/CommunityTokenAddon.t.sol` over the real SBT, AccessManager, Timelock, engagements with jury, credentials, cohorts, router and store. RED against a contract with the same functions and no behavior: 25 failed, the 4 that passed say that nothing is paid. GREEN: 29 of 29. Full Foundry suite: 1557 passed, 0 failed, 2 skipped.
- L5 2026-12-20, gas of a notice with every slot cold, against a limit of 200,000: 99,327 for the first payment of the token, 59,527 for a holder with balance, 89,742 for a new holder after 1,000 changes of the amount. The data read from the SBT has a fixed size, so a long description does not change it.
- L6 2026-12-20, T2: after `pnpm hh:compile --force` only the bundle of the new contract was missing; the 36 existing ones are equal. The permission matrix lists `setAmount` as not wired by the deploy flow, so it keeps the default of the AccessManager.
- L7 2026-12-20, T3: the token is recognized by its code: the bundled runtime code with the address of the SBT contract of this community in the place of the immutable, metadata aside. Compared also with the code of a token deployed on a local Hardhat network from the bundle. The proposal builder uses the token only when exactly one is installed; with two, the panel gives the data of the call instead.
- L8 2026-12-20, T3 evidence: the tests of the Manager were written before the panel, but they need the ABI and the bundle, so they first ran with the code in place and there is no RED run of them. Instead, the code was broken on purpose: allowlist entry removed, two tokens accepted, code not checked, and the three conditions of the installation ignored one by one. Each one fails a test. The tests of the installation had to be made stricter for that.
- L9 2026-12-20: web unit tests 2895 passed, 0 failed; web `tsc` 21 errors, all known.
- L10 2026-12-20, T5: `pnpm cov:gate` passed, `CommunityTokenAddon` 94.29% of lines and 100% of branches. `pnpm hh:test` 149 passed. `pnpm deploy:rehearse` 95,472,140 gas, the same as before. Bundle check: 37 of 37. Web unit tests with four new tests for the hooks: 2899 passed. Native review is off in this clone, so it did not run.
- L11 2026-12-20, not verified: the Manager in a browser, and any step on Base Sepolia.
