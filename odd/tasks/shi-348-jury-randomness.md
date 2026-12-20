# SHI-348 Draw juries automatically with Chainlink VRF

Linear: SHI-348 (Improvement, Shift Protocol). Branch `imp/SHI-348/jury-randomness`, cut from SHI-337, merged after SHI-347 and SHI-337. Tests: `forge test`, `pnpm hh:test`, `pnpm --filter @shift/web test:unit`, `pnpm --filter @shift/indexer run test:unit`.
Objective: the jury appears by itself after submitting work or appealing, from randomness nobody can predict or repeat, without a service run by Shift.

Marks: **[owner]** decided by the owner; **[design]** chosen here to make it work.

## Specs

### Request

- S1 [owner] Submitting work and opening an appeal request the random number in the same transaction. No person and no Shift service sends a second one.
- S2 [owner] Chainlink VRF v2.5, direct funding, paid in the network's native currency by whoever submits the work or the appeal. Nobody needs LINK.
- S3 The contract asks the price, pays exactly that and returns the rest in the same transaction. An underpaid request reverts with the required amount.
- S4 With too few eligible verifiers for the panel the request reverts, so nobody pays for a draw that cannot succeed.
- S5 Each engagement and each appeal gets one request, ever. Nobody can obtain a second number, not even when the answer never arrives.

### What is frozen

- S6 What decides the result is fixed when requesting: eligible verifiers, their weights, exclusions, panel size, approvals required and whether the draw is weighted. Later changes to the roster, bans, parameters or the action type do not change that jury.
- S7 [design] `VerifierManager` keeps each distinct list of eligible verifiers once, and requests point to it. Only the first request after a roster change pays to store it.
- S8 The participant is never in their own jury and the original jurors are never in the appeal jury.

### Answer

- S9 [design] The provider lives in its own small contract, `JuryRandomness`, behind an interface. Another provider is another contract, with no change in `Engagements`. Wrapper address and confirmations are constructor settings, so no contract names a network.
- S10 Only the Wrapper can deliver a number to `JuryRandomness`. Only `JuryRandomness` can assign a jury in `Engagements`, and only `Engagements` can ask `JuryRandomness` for a number: both through AccessManager roles.
- S11 The number is stored before anything else. If assigning the jury fails, anyone can finish it later with that same number.
- S11b [design] A request id that was already used is refused, so no answer can replace the number of another jury.
- S12 Answers are matched by request, whatever their order. A repeated answer changes nothing. An answer for work or an appeal that was already closed is ignored.
- S13 The time to vote starts when the jury is assigned, as today.
- S13b [design] An action type gives its jury at least 1 hour to vote. The same time limits how long work waits for its jury, so a participant who sees a late number can discard that jury only after the oracle was an hour late, and pays for the appeal.
- S14 [design] The gas of the callback is computed for each request from the number of candidates and the panel size, with a margin measured in tests. The coordinator allows 2,500,000 at most: a request that needs more reverts before paying, and the largest roster that fits is tested and documented.

### When nothing arrives

- S15 The exits that exist stay as they are: `resolveExpired` closes work without a jury as rejected after its window, and the participant can appeal; `resolveExpiredAppeal` closes an appeal without a jury after 7 days.
- S16 [design] The authority can point `Engagements` to another `JuryRandomness`. Requests already made keep the one they used and can still be answered while it holds its role.

### Removed

- S17 The block hash draw goes away completely: `JUROR_SEED_DELAY`, `BLOCKHASH_WINDOW`, `jurySeedBlock`, `Appeal.seedBlock`, `selectJurors` and `selectAppealJurors` in `Engagements`, their errors and `JurySeedCommitted`.

### Deploy, indexer, Manager, docs

- S18 Scripts and wizard deploy and wire `JuryRandomness` for every new community and verify it. The Wrapper address comes from the network's settings. A network without one stops the deploy with a clear message.
- S19 The indexer projects the request and the assigned jury, and serves them.
- S20 The Manager shows the price before signing, sends a small margin and says that the excess comes back; then shows "drawing the jury" until it is assigned. The manual draw button becomes a recovery action, shown only when a number arrived and the assignment failed.
- S21 With too few verifiers the Manager says so before signing, and for an appeal until when it can still be filed.
- S22 Docs in English and Spanish, including the variables for each network.

## Facts checked on 2026-12-20

| Network | Wrapper (`VRFV2PlusWrapper 1.0.0`) |
| --- | --- |
| Base | `0xb0407dbe851f8318bd31404A49e658143C982F23` |
| Base Sepolia | `0x7a1BaC17Ccc5b313516C5E16fb24f7659aA5ebed` |
| Arbitrum One | `0x14632CD5c12eC5875D41350B55e825c54406BaaB` |
| Arbitrum Sepolia | `0x29576aB8152A09b9DC634804e4aDE73dA1f3a3CC` |

Addresses from Chainlink's supported networks page, confirmed by calling each contract. All four are enabled, accept 0 confirmations and allow 2,500,000 gas. Price for a 1,000,000 gas callback at the gas price of that moment: 0.000011 ETH on Base, 0.000036 ETH on Arbitrum One. The price depends on `tx.gasprice`, so a quote outside a transaction must use `estimateRequestPriceNative` with the gas price.

## Non-goals

Other providers, subscriptions, changes to voting, quorum or verifier credits.

## Tasks

- [x] T1 (S1-S17) contracts and Foundry tests. High risk: its own commit. Route: delegated.
- [x] T2 (S18) deploy, wizard, roles, ABIs, bundles. Commits 9336c2d9 to ea48d560, merged with the handoff checks of SHI-337.
- [x] T3 (S19) indexer. Commits 3581ab0f, d48280ef, 86f1651b.
- [x] T4 (S20, S21) Manager. Commits b314d8bf, 5672ba59, 1b52f7cc.
- [x] T5 (S22) docs. Commits 852ce4e5, f98cbbde. The deploy sections are checked again after T2.
- [ ] T6 full suites, coverage gate, independent verifier, separate audit, PR.

## Log

- L1 (2026-12-19, owner): "la verdad me parece mejor ir de una a un proveedor de azar externo, no crear otro servicio propio que tenga que mantener Shift."
- L2 (2026-12-20, owner): "yo creo que habría que desarrollar esos 2 issues antes de desplegar nada. Me deja tranquilo saber que Chainlink está también en Arbitrum".
- L3 (2026-12-20): explained to the owner that whoever submits pays in ETH, in the same transaction, and gets the excess back.
- L4 (2026-12-20): T1 done in `f42f5c64`. Full `forge test` 1486 passed, 0 failed, 2 skipped; coverage gate passed; the fork test against the Base Sepolia Wrapper passed. Independent verifier: no blockers, S1-S17 hold, also against Chainlink's own Wrapper source. From its notes: S11b and S13b added.
- L5 (2026-12-20): for T5, document: the authority can leave a known jury unassigned by replacing `VerifierManager` or a role (trust in governance); a new `Engagements` needs a new `VerifierManager`, because ids restart at 1; the gas of the first submission after a roster change (0.61M with 10 verifiers, 2.15M with 100, 13.7M with 767); a network that reprices gas can make callbacks fail, and then `finishAssignment` is needed; the largest rosters for each panel.
- L6 (2026-12-20): T3 done: 252 unit and 133 integration tests, `check:events`, `check:compat`. T4 done: web 2341 passed; the 2 failures belong to T2 (JuryRandomness missing from the access matrix, old draw selectors in it). The Manager sends twice the quoted price and caps the gas price at twice the quoted one; the contract returns the rest. The component tests were written after the components and checked by breaking the code in five places. Seen in a local browser with simulated data only.
- L7 (2026-12-20): T2 done. Wrapper and confirmations live in `apps/web/lib/deploy/jury-vrf.json`, read by scripts and wizard: 30 confirmations on Base, 100 on Arbitrum. A network without a Wrapper stops the deploy before anything is sent. The provider has no community id, so its AccessManager proves which community it belongs to. After merging with SHI-337, the checks before the handoff also cover the provider, and `ALLOW_MISSING_MODULES` accepts a record without it only when Engagements predates it. On the merged code: `hh:test` 74, rehearsal 95,319,578 gas, indexer 252, web 2484 plus the one failing test fixed afterwards, 36 bundles. Highest wizard transaction: 13,242,556 gas.
- L8 (2026-12-20): independent verification of T2 to T5 at `4a335937`: contracts, indexer and Manager hold. S18 failed with three blockers: VERIFY and the handoff did not check function bindings, role 15 or closed contracts, the wizard finalized before checking some of them, and `ALLOW_MISSING_MODULES` trusted the recorded Engagements address. Fixed in `cd13bd41`, `31ab8119` and `634098ad`: VERIFY, the wizard before finalizing and the handoff page check every row of the access matrix, closed contracts, role admins, delays and the registry; an interrupted handoff can be finished, and VERIFY fails while the deployer keeps a timelock role.
- L9 (2026-12-20): `forge test` 1521 passed, 2 skipped, and `cov:gate` passed at `4a335937` (98.01% lines, 98.57% branches); no contract changed afterwards. Merged with SHI-337 in `6aeea074`: web 2531, `hh:test` 99, indexer 278 and 133, `check:events`, `check:compat`, rehearsal 95,319,578 gas, 36 bundles, `tsc` 21 known errors.
- L10 (2026-12-20): the audit found that Base now makes a block every 0.2 s, not 2 s, so 30 confirmations were 6 seconds. Measured on public nodes: Base 0.200 s, Arbitrum One 0.287 s, Arbitrum Sepolia 0.293 s. Base now waits 100 like Arbitrum, about 20 seconds. This replaces the 30 of L7. No contract measures time in blocks.
- L11 (2026-12-20): the recheck at `a765cb4e` confirmed the fixes of L8, refused no correct community, and found smaller gaps. Fixed in `be9451ca`, `94554e8d`, `85d9f8f4` and `6d9bf922`: the treasury Safe and guard of the record must match the registry, the wizard and the page check the 23 module role holders from the list the scripts use, another administrator stops the handoff and fails VERIFY, and reads are limited and repeated so that an unanswered one is not reported as a wrong setting. No contract changed. Web 2739, `hh:test` 106, rehearsal 95,319,578 gas, `tsc` 21 known errors. The audit repeated the Foundry suite: 1521 passed, 2 skipped.
- L12 (2026-12-20): the audit passed at `cc5d7a12` and PR 246 was opened. The verifier finished a handoff in the web while another wallet held ADMIN_ROLE, because the node did not serve the role history. Fixed in `088f6f75`, `cf72af34`, `ade62bda` and `99710929`: the history is read in parts that adapt to the node, from the block where AccessManager was created, with progress; an incomplete history blocks the handoff page and FINALIZE in governance mode, and warns in VERIFY. The scripts stop too, unless `ALLOW_UNREAD_ROLE_HISTORY=true`. With 500 blocks per query, a community of one day takes about 1 minute and one of a week about 6.5. Copilot asked to accept a replaced provider that keeps role 24: refused on purpose, with a clearer message. Web 2769, `hh:test` 108, rehearsal 95,319,578 gas, `tsc` 21 known errors. The size of the parts in the scripts is adapted in SHI-349.

Risk: high. Items 2, 3 and 4: roles, public functions and events change, and an external service answers in another transaction. Independent verifier required.
