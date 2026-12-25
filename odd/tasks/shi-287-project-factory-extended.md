# SHI-287 ProjectFactory: extended struct and restricted create
Linear: SHI-287 (Improvement, `domain:contracts`, `workflow:needs-spec`; triage issue I33; findings M-01, M-03, D-16, N-09; decided C3 option A).
Branch: `imp/SHI-287/project-factory-extended` (PR against `ia/develop`; area A3 edit surface C10: ProjectFactory only, plus its factory/wizard wiring and Manager Projects panel). Delivery: one Improvement. Design note FIRST (this document's "Design note" section is the note; the owner discusses the questions, every question has a default so the autonomous implementer can proceed), then work-unit commits of about 400 changed lines. Runners: Foundry (`pnpm forge:test`), web vitest, indexer `check:events`/`check:compat`.
Risk: item 3 (public ABI of ProjectFactory: struct, constructor, event consumed by the indexer) and item 2 (create becomes access-controlled). HIGH. Independent verifier (small contract; one pass).
Status: IN PROGRESS (A3 session): T1 contract done on the design-note defaults; T2-T4 wiring recorded for freeze.

## Objective
`ProjectFactory` stays a visibility registry (no funding, no escrow), but a project becomes the visible anchor of a community initiative: it links to its investment cohort and its valuable-action collection, carries a goal and a status, and only governance or the admin can register projects.

## Problem
- `ProjectFactory` is a placeholder (`ProjectFactory.sol:1-30`): `Project{creator,cid,token1155,active,communityId}`, `create(cid, token1155)` with no access control (N-09: anyone can register projects in any community), no cohort link, no goal, no status, no way to update or close a project. The docs claim `createProject`/`setProjectActive`, status/audit trail and projects that spawn listings/housing/cohorts (M-01, M-03, D-16).
- Owner purpose: "visibility to community projects and investment opportunities (e.g. a hen-house project) linked to cohorts, a valuable-action/NFT collection, goal and status" (triage S18). Investing goes through cohorts, not through the factory (S3, M-02).

## Scope
- ProjectFactory contract (struct, constructor with authority, restricted create/update/status, views, events), factory deploy arguments, wizard and hardhat deploy wiring, access matrix.
- Indexer projection of the extended project, Manager Projects panel write path (governance/admin), docs EN.

## Non-goals
- Funding, escrow, milestones or any token movement (staged release is SHI-293 and cohorts; "ERC-1155 crowdfunding" is not built here).
- Fractional ownership or timeshare (out of scope, triage S4).
- Cross-contract validation of cohort or collection (Design question Q3, default none).
- A new AccessManager role (S5: no new sub-roles).

## Specs
Owner decisions (verbatim, triage S18/I33 and C3):
- S1 "Placeholder (`Project{creator,cid,token1155,active,communityId}`, `create(cid, token1155)` only, unrestricted). Open design, not 'registry only': purpose = give visibility to community projects and investment opportunities (e.g. a hen-house project) linked to cohorts, a valuable-action/NFT collection, goal and status. Decided 2026-12-14 (C3): Option A: extend the struct with `cohortId`, `goal`, `status`, `links`, and `create` restricted to governance/admin; I33 starts with a short design note ('ping-pong') before implementation."
- S2 "projects become the visible anchor for their cohort and valuable-action collection. Fractional ownership/timeshare stays out." Issue: "Decided C3, option A: `Project` gains `cohortId`, `goal`, `status`, `links`; `create` restricted to governance/admin (today anyone can register, N-09); a short design note (ping-pong with the owner) precedes implementation."
- S3 Authority (register S5): "Governance holds every restricted function"; "Manager write surfaces: Admin-managed = direct call when the wallet can call; Governance-managed = the same action creates a proposal; disabled with a reason otherwise."

Design specs (answers to the design questions in the note below are the defaults):
- S4 Access control. `ProjectFactory` becomes `AccessManaged(manager)`; `create`, `updateProject` and `setProjectStatus` are `restricted` (ADMIN by default: the admin in Admin-managed mode, the community timelock in Governance-managed mode). No new role. A random wallet reverts `AccessManagedUnauthorized`. `projects(uint256)` and `lastId` stay public.
- S5 Struct (storage order: the original five fields stay FIRST so the leading outputs of the public `projects(uint256)` getter keep their positions): `{ address creator; string cid; address token1155; bool active; uint256 communityId; uint256 cohortId; uint256 goal; ProjectStatus status; }` plus links stored in `mapping(uint256 => string[]) private _links` (dynamic arrays cannot be returned by the auto getter). `enum ProjectStatus { Draft, Active, Completed, Cancelled }`. `active` is kept for compatibility and always equals `status == Active` (set by the contract, never independently). `cohortId == 0` means none; `token1155 == address(0)` means no collection; `goal` is informational, in the smallest unit of the community's payment token (USDC decimals), 0 means unspecified.
- S6 Functions. `create(string cid, address token1155, uint256 cohortId, uint256 goal, string[] links, ProjectStatus initialStatus)` returns `id` (`initialStatus` must be Draft or Active). The old two-argument `create(string,address)` is REMOVED (selector change; documented breaking ABI change, rides R1). `updateProject(uint256 id, string cid, address token1155, uint256 cohortId, uint256 goal, string[] links)` for Draft/Active projects only. `setProjectStatus(uint256 id, ProjectStatus next)`: allowed transitions Draft to Active, Draft to Cancelled, Active to Completed, Active to Cancelled; Completed and Cancelled are terminal; anything else reverts `InvalidInput("Invalid status transition")`. `getProject(uint256 id)` returns the whole struct plus links. Unknown id reverts `InvalidInput("Unknown project")`.
- S7 Validation. `cid` non-empty; `links.length <= 8` and each link at most 256 bytes (bounded storage and event size); `token1155` zero or a contract (`code.length > 0`); status transitions per S6. No validation of `cohortId` against the CohortRegistry (default Q3): the id is opaque, the indexer joins it, and a dangling id is a data issue, not a fund risk.
- S8 Events. `ProjectCreated(uint256 indexed id, address indexed creator, string cid, address token1155, uint256 communityId)` is UNCHANGED (the indexer handler `apps/indexer/src/commerce/projects-handlers.ts:9` and the `check:compat` fixture depend on its signature). Additive events: `ProjectDetailsSet(uint256 indexed id, uint256 cohortId, uint256 goal, string[] links)` (emitted on create and update) and `ProjectStatusChanged(uint256 indexed id, ProjectStatus oldStatus, ProjectStatus newStatus)`.
- S9 Deploy wiring. The constructor becomes `(address manager, uint256 communityId)` (non-zero; `ZeroAddress`/"invalid community" errors kept). Call sites: `contracts/modules/factories/CommerceLayerFactory.sol:52` (`abi.encode(communityId)` becomes `abi.encode(manager, communityId)`; check the factory has the authority address available, inferred from the other module constructors), `scripts/hardhat/community-deploy-lib.ts:871`, `scripts/hardhat/factory-deploy.ts:409`, `scripts/hardhat/benchmark-community-gas.ts:291`, the web deploy executor and bundled artifacts, `test/ProjectFactory.t.sol`, `test/CommunityRegistry.t.sol`, `test/TreasuryAdapter.t.sol` and the other tests that instantiate it. Access matrix (`apps/web/lib/deploy/access-matrix.json`): new `projectFactory` entry, role ADMIN, signatures of `create`, `updateProject`, `setProjectStatus`.
- S10 Indexer and Manager. Indexer: project projection stores `cohortId`, `goal`, `status`, `links` from the additive events (`ponder.schema.ts:369` Project shells table gains columns; `check:events`/`check:compat` stay green because `ProjectCreated` is unchanged). Manager Projects panel (`apps/web/components/projects/projects-panel.tsx:15` currently documents that create is a plain wallet call): create/update/status become mode-aware write surfaces (direct when the wallet can call, proposal in Governance-managed mode, disabled with a reason otherwise); list shows cohort link, goal and status; these Manager parts are an A4 follow-up on the R1 ABIs and are not required for the contract commit.
- S11 Docs EN: `ProjectFactory.md` rewritten to the real contract with the "Planned" labels of M-01/M-03 linked to SHI-287; `Layers.md` `createProject/setProjectActive` replaced by the real function names; "Projects: fundraising to investor returns" (S-07) reworded to cohorts; no promise of funding or returns.

## Design note (for the owner; defaults apply if there is no answer)
Q1 Who may register projects? Default: governance/admin only (`restricted`, ADMIN). Alternative: let a delegated role (an existing one) create drafts. Not chosen: S5 forbids new sub-roles.
Q2 Status model? Default: Draft, Active, Completed, Cancelled with the transitions of S6; `active` mirrors Active. Alternative: free-text status. Not chosen: the indexer and Manager need a closed set.
Q3 Validate `cohortId` and `token1155` against the CohortRegistry and the valuable-action collection? Default: no cross-contract validation for the cohort (opaque id, avoids coupling to the A2 cohort interface that is being rewritten); the collection must at least be a contract. Alternative: an optional `cohortRegistry` address set by governance and checked on create/update.
Q4 `goal` semantics? Default: informational target in the community payment token's smallest unit; no escrow, no funding logic, 0 allowed. Alternative: goal tracked against cohort recoveries. Not chosen: money logic belongs to cohorts (S3).
Q5 `links` type? Default: up to 8 short URLs or IPFS URIs stored as `string[]`. Alternative: one `linksCid` pointing to a JSON document (cheaper, unbounded). Choose the CID alternative if the owner prefers fewer storage writes.
Q6 `creator` semantics? Default: the caller (admin or timelock). Alternative: add a `steward` address for the person leading the project; not chosen to keep the first version small.
Q7 Can projects be deleted? Default: no; Cancelled is the terminal state and the record stays public.
Q8 One cohort per project or many? Default: one `cohortId` (matches the hen-house example); several cohorts for one initiative are several projects.

## Audit findings (verified against `e5c01ca`)
- F1 `ProjectFactory.create` has no access control (`ProjectFactory.sol:21`); the contract is not `AccessManaged`; `lastId` and `projects` are public; one event.
- F2 The indexer consumes `ProjectCreated` (`apps/indexer/src/commerce/projects-handlers.ts:9`, schema `ponder.schema.ts:369`); the Manager lists projects and calls `create` as a plain wallet call (`projects-panel.tsx:15`).
- F3 The factory deploy passes only `communityId` (`CommerceLayerFactory.sol:52`; `community-deploy-lib.ts:871`).
- F4 `test/ProjectFactory.t.sol` destructures the five-field getter; the leading five outputs are preserved by S5.

## Tasks
Strict TDD: RED Foundry test first. Route: inline (single small contract and its wiring).
- [x] T0 (S1) Design note review: the owner reads the Design note section and answers or lets the defaults stand (recorded in the Log). Not a code task; the implementer proceeds on the defaults and appends the owner's answers to the Log.
- [x] T1 (S4, S5, S6, S7, S8) RED tests in `test/ProjectFactory.t.sol`: stranger cannot create/update/set status; admin (AccessManager `ADMIN`) can; `projects()` leading fields intact; `active == (status == Active)`; transitions table (valid and invalid); links bounds; non-contract `token1155` reverts; `ProjectCreated` unchanged plus the two new events; `getProject` returns links; unknown id reverts. GREEN: contract. Risk: items 2, 3. HIGH. Own commit.
- [ ] T2 (S9) Constructor and factory wiring, access matrix entry, hardhat scripts, artifacts: `pnpm hh:compile`, `node scripts/copy-web-deploy-artifacts.js`, `--check`; update every test and script that instantiates the factory; `test/DeploymentRoleWiring.t.sol` for the matrix entry. Risk: item 5 (deploy flows). HIGH.
- [ ] T3 (S10) Indexer columns and handlers for the additive events, fixtures, `check:events`, `check:compat`. Risk: item 3 (event compatibility). HIGH.
- [ ] T4 (S10, S11) Manager panel write surface and docs EN. Risk: none/L (A4 can pick this up after R1).
- [ ] T5 Independent verifier (one pass): whole document, baseline commit, probes: stranger and wrong-community admin cannot write; invalid transitions; ABI differential of the leading getter outputs and `ProjectCreated`; coverage of the deploy wiring.

## Checks
- `pnpm forge:test --match-path test/ProjectFactory.t.sol`, then `test/CommunityRegistry.t.sol`, `test/TreasuryAdapter.t.sol`, `test/DeploymentRoleWiring.t.sol`, then `pnpm forge:test`; `pnpm forge:cov`, `pnpm cov:gate`
- `pnpm hh:compile`, `node scripts/copy-web-deploy-artifacts.js`, `node scripts/copy-web-deploy-artifacts.js --check`
- `pnpm --filter @shift/indexer run test:unit`, `check:events`, `check:compat`; `pnpm --filter @shift/web test:unit`
- QA (Base Sepolia, after R1): a random wallet cannot register a project; the admin (or an executed proposal in Governance-managed mode) can create a project linked to a cohort with a goal; its status moves Draft to Active to Completed; the Manager lists cohort, goal and status.

## Open questions (none blocks implementation)
The eight design questions above are the open questions; each has a default that the implementer applies unless the owner answers otherwise. Additionally: if the design note is not approved at the freeze gate, this issue ships in R2 and the docs keep the Planned label (triage 4.3).

## Interface seams
- A2 changes cohort interfaces (SHI-289, SHI-292) but this contract stores `cohortId` opaquely, so there is no compile-time dependency on A2.
- The factory constructor change touches `CommerceLayerFactory.sol` and deploy scripts also edited by A1 (commerce wiring); merge order is resolved by `DeploymentRoleWiring.t.sol` and the artifacts check.
- SHI-286 (registry module replacement) is the way to swap in a later ProjectFactory; no dependency.
- Matrix entry in `access-matrix.json` is disjoint from the other A3 issues' entries.

## Log
- L1 2026-12-14 Request (owner, via Linear SHI-287, triage S18/I33 and C3): "ProjectFactory option A: extend the struct with `cohortId`, `goal`, `status`, `links` and restrict `create` to governance/admin, with a short design note FIRST for the owner to discuss (list questions with defaults)." Purpose (owner): "give visibility to community projects and investment opportunities (e.g. a hen-house project) linked to cohorts, a valuable-action/NFT collection, goal and status."
- L2 2026-12-14 Spec written from code at `e5c01ca`. Key choices: `ProjectCreated` stays unchanged to keep the indexer compatible, links in a side mapping so the public getter prefix keeps its shape, old `create(string,address)` removed (breaking, rides R1), no cohort cross-validation to avoid coupling to A2. Engram mirror topic `odd/shi-287-project-factory-extended/tasks`.
- L3 A3 session: T0 defaults applied (no owner answers in repo). T1 done: RED = new `test/ProjectFactory.t.sol` (8 tests) did not compile against base; GREEN after rewriting `ProjectFactory` (AccessManaged + restricted create/updateProject/setProjectStatus, enum status, links side mapping, additive events, `getProject`, validation). `CommerceLayerFactory` now encodes `(accessManager, communityId)` for the project factory (that factory is a contract, not deploy wiring). Deviation: the public `projects(id)` getter returns 8 outputs (the first five unchanged), so callers destructuring five values must add three. Risk: items 2, 3.
- L4 Integration wiring needed at freeze (SHI-287): constructor is now `(address manager, uint256 communityId)` in `community-deploy-lib.ts:871`, `factory-deploy.ts:409`, `benchmark-community-gas.ts:291`, web executor/bundled artifacts; `access-matrix.json` new `projectFactory` entry (ADMIN role, `create`, `updateProject`, `setProjectStatus` signatures); old `create(string,address)` selector removed; indexer handler for `ProjectDetailsSet`/`ProjectStatusChanged` (Project shells columns `cohortId`, `goal`, `status`, `links`); Manager projects panel write surface is an A4 follow-up. `ProjectCreated` unchanged.
