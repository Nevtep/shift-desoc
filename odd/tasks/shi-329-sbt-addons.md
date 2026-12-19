# SHI-329: generic add-on connector on ValuableActionSBT

Objective: a community registers its own add-on contracts and they are told when an SBT is issued or ended, with no product rule in the core.
Branch: `feat/SHI-329/sbt-addons-unified` from `ia/develop`. One PR. Runners: `forge test`, `forge build --sizes`, `pnpm hh:test`, `pnpm --filter @shift/indexer run test:unit`, `check:events`, `pnpm --filter @shift/web test:unit`.
Source of truth: Linear SHI-329 and the owner's design talk of 2026-12-17 (quoted in the Log). Out of scope: any concrete add-on (SHI-330 is the community token).

## Specs

- S1 The connector lives in `ValuableActionSBT`, where engagements, positions, credentials, roles and investments issue their SBTs, so it is written once and serves all of them.
- S2 A community can register several add-ons, at most `MAX_ADDONS` (4, assumption). Only governance (or the admin while admin-managed) adds or removes them.
- S3 Two notices: issued (after the SBT and its data are stored) and ended (an SBT without an end date gets one: credential revoked, position closed, investment refunded in full). Each carries the token id and its holder; the add-on reads the rest from the SBT. Rejected engagements issue no SBT and give no notice.
- S4 An add-on that reverts, runs out of gas, returns a huge payload or no longer has code never stops the issuance or the ending. It leaves an `AddonCallFailed` event and the next add-ons are still called.
- S5 Each call gets a fixed gas budget, `ADDON_GAS` (200,000, assumption). A transaction that cannot give an add-on that budget reverts, so whoever sends it cannot silence an add-on by sending little gas.
- S6 Only a contract that declares the interface (ERC-165) can be added; no duplicates.
- S7 No add-ons registered: issuance and ending behave as before.
- S8 The indexer records the add-ons and every failed notice (add-on, SBT, issued or ended, date); the Manager lists both, adds or removes an add-on, directly or through a proposal, and says in plain words why the contract refused.
- S9 Code and docs never name a particular product.

## Notices considered

| Moment | Notice | Reason |
|---|---|---|
| SBT issued (any kind, reviewer credit included) | issued | the reward case |
| Credential revoked, position closed, full refund of an investment | ended | the add-on may stop or undo its part |
| Engagement submitted or rejected | none | no SBT exists |
| Token URI updated | none | changes no right |

## Known limits

- Add-ons run inside the issuing transaction. They are contracts approved by governance, not sandboxed code: each is reviewed before it is added.
- A new add-on is not told about SBTs issued before, and may be told that one of those ended.
- Inside a notice an add-on cannot tell which engagement the SBT came from, nor a reviewer credit from ordinary work submitted for the same action.
- A failed notice is not retried. The event lets the community repair it with the add-on's own functions.
- Worst case adds `MAX_ADDONS * ADDON_GAS` per SBT. A failed round ends every SBT an investor holds in it, so one transaction has a limit: with four add-ons that burn all their gas, 19 investments fit and 20 do not. Removing the add-ons unblocks it.

## Tasks

| ID | Specs | Work | Route | Status |
|---|---|---|---|---|
| T1 | S1-S7 | `IShiftAddon`, `SBTAddons`, hooks in `ValuableActionSBT`, tests | inline | done, see L4 |
| T2 | S2 S8 | Access matrix, allowlist, ABIs, bundles | inline | done, see L4 |
| T3 | S8 | Indexer table, handlers, endpoint | inline | done, see L4 |
| T4 | S8 | Manager panel | inline | done, see L4 |
| T6 | S4 S8 | Unify with PR #235: add-on without code, list of failed notices, readable refusals, GraphQL schema | inline | done, see L8 |
| T5 | S9 | Docs EN/ES, runbook, sizes, independent verifier, audit | verifier and audit independent | done, see L6 and L9; the audit verdict of the final commit is in the PR |

Risk: items 1, 2 and 3 (authority, new contract interface, the issuing path of every SBT). Independent verifier required.

## Log

- L1 2026-12-17, owner, verbatim: "la definición de lo que hace falta es algo un poco más general, ¿sí? Que es como la infraestructura de add-ons. Es decir, que un engagement no necesariamente tenga un único contrato que llama, sino que pueda tener una serie de contratos a los que llama, ¿no? [...] el core se mantiene genérico [...] No tendría que avisar solamente se aprobó esta acción, sino también se revocó, ¿no? [...] Habría que analizar bien cuáles son los avisos que da engagements a sus add-ons. [...] En el desarrollo y la implementación no va a decir nada [product names omitted here, as asked]. [...] haría una interfaz buena y robusta y segura de engagements que permita a la comunidad registrar add-ons [...] Y vale la pena pensar si esto de los conectores de engagements no tendría que también funcionar para credenciales, posiciones y los otros tokens."
- L2 2026-12-17: proposal to place it in `ValuableActionSBT` with two notices, a maximum, bounded gas and a failure event. Owner: "Perfecto, muy bien… Un lugar donde se centraliza todo… esto es la forma de trabajar correcta."
- L3 2026-12-18: owner approved building it before the final redeploy ("Sí, avanzá"). Engagement revocation no longer exists (removed on 2026-12-17), so "ended" covers credentials, positions and investments.
- L4 2026-12-18: T1-T4 written. `test/SBTAddons.t.sol` 10 passed, `test/ValuableActionSBT.t.sol` 15 passed, indexer add-on tests 4 passed (3 RED before the table existed), Manager settings tests 8 passed. Fifteen endings in one transaction with four add-ons that burn their whole budget stay under 2^24 gas.
- L5 2026-12-18: full run: `forge test` 1146 passed, `hh:test` 54 passed, indexer unit 194 passed, `check:events` ok, web `tsc` at its 23 known errors. Web unit 1977 passed and 2 failed: both were access-matrix checks that did not know inherited functions; they now read the abstract bases too (60 passed; removing a matrix row makes 5 fail). `ValuableActionSBT` 10,921 bytes.
- L6 2026-12-18: the independent verifier found the contract sound (no loss of funds, double payment or double mint) and one blocker: the committed allowlist, its meta file and two specs/010 files lacked `addAddon`. Cause: the mutation check of L5 ran with the row removed, and `allowlist-generator-determinism.test.ts` rewrites those files. Regenerated. Also fixed: the panel reads the registered add-ons from the contract, the docs state the gas limit and what an add-on may rely on, and the runbook row has its missing column.
- L7 2026-12-19, owner, verbatim: "Bueno, sobre el pull request que hay abierto, lo abrió por error el bot de desarrollo automático Mycilia. Lo que quiero es que revises cómo implementó ese pull request y que veas realmente si hay algo mejor en esa implementación o la actual es mejor, y que unifiques un solo pull request. Si hace falta, cancelamos el del bot."
- L8 2026-12-19: this implementation is the base. Kept from it: a transaction with too little gas reverts (in PR #235 the notice is skipped, so a sender could end their own SBT without the add-on hearing it), at most 4 add-ons (8 x 150,000 gas makes one transaction that ends several SBTs reach the gas limit sooner), and the add-on list read from the contract. Taken from PR #235: an add-on without code is reported, every failed notice is listed instead of only the last one, refusals have readable text, and the new events are in the two event coverage tests. Its text lookup read the error message, where viem does not put the reason, so it was written again on the decoded reason. Not taken: the raw metadata in the notice; it is JSON text, costly to read in a contract, and `Engagements.engagementSbtId` links each engagement to its SBT afterwards. Each behavior was seen failing first.
- L9 2026-12-19: independent audit of `cfbbefa1`: no code defect; missing Engram mirror and seven minor findings, all fixed (Base Sepolia steps that end an SBT and use a failing add-on, limits written in the docs, error instead of endless loading in the panel, status table). Checks: `forge test` 1147 passed, 1 skipped; `hh:test` 54 passed; Manager unit 1994 passed; indexer 195 unit and 133 integration passed; `check:events` ok; bundles 34/34; web `tsc` at its 23 known errors. Native review is off for this clone. Not done: browser, Base Sepolia, `forge coverage`.
