# Shift DeSoc Flows

This guide walks through the main processes in Shift DeSoc, explaining how community members, workers, investors, and administrators interact with the system. Whether you're a community organizer looking to understand governance, a developer planning an integration, or a business evaluating Shift for your organization, these flows describe what happens at each step.

**Key Principles**: Blockchain state is canonical, while the indexer and Manager are operator conveniences layered on top. In `Governance-managed` communities, privileged actions require community approval through governance and Timelock acts as the final gatekeeper. In `Admin-managed` staging communities, the deployer may temporarily act in the Timelock's place for privileged testing and QA using the same wired admin surface. Economic parameters (revenue policy, holdings cap, fees) are managed through ParamController, voting settings (delay, period, threshold, quorum) are the Governor's own settings changed by proposal, and commerce disputes are handled separately from work verification to maintain clear accountability.

---

## Governance: From Community Discussion to Executed Decisions

Governance in Shift follows a deliberate path from open discussion to binding action. This ensures that decisions reflect genuine community consensus rather than hasty reactions.

**How it works**: When a community member identifies a need or opportunity, they start by opening a discussion in the RequestHub. This could be anything from "We need better documentation" to "Let's change how revenue is split." Other members can comment, suggest alternatives, and refine the idea collaboratively.

Once the discussion matures, contributors can formalize it into a draft proposal using the DraftsManager. A draft bundles together the specific on-chain actions needed to implement the idea—which contracts to call, with what parameters. Drafts can go through multiple versions as the community refines the approach, with each version saved for transparency.

In the web app, draft composition now has two explicit modes:
- **Guided mode (default)** for common governance actions. Users select intent-oriented options (for example reward/verification profiles), and the UI compiles those choices into deterministic ABI calls.
- **Expert mode (separate route)** for raw ABI action editing when custom calldata is required.

Composer safety and authority rules are strict:
- **Expert mode is exact-signature allowlist only**. The function list is loaded from a committed profile generated from the canonical access matrix registry (`apps/web/lib/deploy/access-matrix.json`, see `guides/Access-Role-Matrix.md`) and ABI-verified signatures.
- **Guided mode is SAFE-only**. It only exposes governance-safe templates and never exposes excluded non-governance actions.
- **Targets are always visible** in expert mode, but disabled with an explicit reason when the community module is missing or when there are zero allowlisted functions.
- **Bundle hashing is deterministic** in strict queue order using `keccak256(encodePacked(address[] targets, uint256[] values, bytes[] calldatas))`.

Explicit exclusions in guided templates include:
- RequestHub request status moderation actions.
- Draft contributor/version management operations.
- Draft escalation flow actions.

Allowlist regeneration workflow:
1. Update canonical selector wiring or composer-safe signature policy.
2. Run `pnpm generate:composer-allowlist` from repo root.
3. Review diffs in `apps/web/lib/actions/allowlists/base-sepolia-v1.json` and `apps/web/lib/actions/allowlists/base-sepolia-v1.meta.json`.
4. Commit regenerated files with related composer/test updates.

Both modes produce the same DraftsManager action bundle format (`targets`, `values`, `calldatas`, `actionsHash`), so execution semantics remain unchanged once a draft is escalated and timelocked.

A draft moves through review (`submitForReview`, a minimum review period, then `finalizeForProposal`) and, when ready for a vote, escalates to ShiftGovernor as a formal proposal (`escalateToProposal`). Voting settings are the Governor's own OpenZeppelin settings (1 day delay, 5 day voting period, proposal threshold 0, quorum 51% of the supply at the snapshot measured by participation: For and Abstain count, Against does not). They change only through a proposal that calls the Governor's setters; they are not read from ParamController. Members vote with their MembershipToken voting power (earned through verified work contributions, delegated power counts in full; no single holder may hold more than the 33% holdings cap). For complex decisions with multiple options, ShiftGovernor natively supports weighted voting across alternatives (`proposeMultiChoice` and `castVoteMultiChoice`: one action bundle per option, voting power split by weights that sum to 1e18, winner-only execution).

If the proposal passes, it doesn't execute immediately. Anyone can queue it (`queue`) in the community TimelockController, which enforces a mandatory delay. This gives the community time to prepare for changes and provides a safety window to catch any issues. Only after the delay does the Timelock execute the approved actions, calling the target contracts with the community-approved parameters.

This entire flow ensures that no individual—not even founders or administrators—can make unilateral changes to critical community systems.

```mermaid
sequenceDiagram
    participant M as Member
    participant RH as RequestHub
    participant DM as DraftsManager
    participant SG as ShiftGovernor
    participant TL as TimelockController
    participant TG as Target Module

    M->>RH: createRequest(communityId, title, cid, tags)
    Note over M,DM: Guided mode compiles presets to ABI; Expert mode encodes raw ABI directly
    M->>DM: createDraft(requestId, actions, versionCID)
    M->>DM: snapshotVersion(draftId, newVersionCID)
    M->>DM: submitForReview(draftId)
    M->>DM: finalizeForProposal(draftId)
    M->>DM: escalateToProposal(draftId, multiChoice, description)
    DM->>SG: propose(...) or proposeMultiChoice(...)

    loop Voting Period
        M->>SG: castVote(proposalId, support) or castVoteMultiChoice(proposalId, weights, reason)
    end

    M->>SG: queue(...)
    SG->>TL: schedule (mandatory delay)
    M->>SG: execute(...)
    TL->>TG: call(calldata)
```

- References: [Architecture](./Architecture.md), [ShiftGovernor](./contracts/ShiftGovernor.md), [DraftsManager](./contracts/DraftsManager.md), [ParamController](./contracts/ParamController.md).

---

## Bounties: Connecting Community Needs with Skilled Contributors

Bounties bridge the gap between what communities need and who can deliver it. A bounty is a request in RequestHub that carries a payout and is tied to a one-shot ValuableAction type, so the community's recognition standards stay the same as for any other work.

**How it works**: A community member posts a request in RequestHub (`createRequest`). The request author or a community admin links it to a one-shot ValuableAction (`linkValuableAction`), and anyone can fund it with `addBounty(requestId, token, amount)`: the bounty is transferred into the community treasury (the Safe), and it can only be raised, never lowered, until a winner is approved.

**Choosing the winner**: Bounties do not go through juror verification. A request moderator reviews the work discussed in the request and approves the winner (`setApprovedWinner`). The approval cannot be cleared once set.

**Payout**: The approved winner calls `completeEngagement(requestId, metadata)`. In one transaction RequestHub issues a WORK soulbound token for the linked action and pays the bounty from the treasury to the winner. The treasury must have approved RequestHub for the bounty token; TreasuryAdapter builds that approval payload (`buildSetRequestBountyTx`) for the Safe. The request is then marked consumed.

Work that is not tied to a bounty uses the verified-work path described in Work Verification below: the worker submits an engagement to a ValuableAction and a drawn jury decides.

```mermaid
sequenceDiagram
    participant P as Poster
    participant W as Winner
    participant Mod as Moderator
    participant RH as RequestHub
    participant TR as Treasury (Safe)
    participant VAR as ValuableActionRegistry

    P->>RH: createRequest(communityId, title, cid, tags)
    P->>RH: linkValuableAction(requestId, valuableActionId)
    P->>RH: addBounty(requestId, token, amount)
    RH->>TR: transfer bounty
    Mod->>RH: setApprovedWinner(requestId, winner)
    W->>RH: completeEngagement(requestId, metadata)
    RH->>VAR: issueEngagement(winner, WORK, valuableActionId, metadata)
    RH->>W: pay bounty from the treasury
```

- References: [RequestHub](./contracts/RequestHub.md), [ValuableActionRegistry](./contracts/ValuableActionRegistry.md), [TreasuryAdapter](./contracts/TreasuryAdapter.md).

---

## Work Verification: How Contributions Become Recognized Value

At the heart of Shift is the principle that governance power should flow from demonstrated contribution, not capital. The Verifier Power System (VPS) makes this real by providing a transparent, community-controlled process for validating work.

**Defining What Counts as Valuable Work**: Before anyone can submit work for verification, the community must first define what types of contributions it values. A community member holding the member SBT can propose a ValuableAction (`proposeValuableAction`); it stays pending until governance (or the admin in Admin-managed mode) activates it (`activateFromGovernance`), and the authority itself can propose directly. A definition specifies what evidence is required, how many verifiers must review it (panel size and approvals needed), how long the review window lasts, and what rewards successful completion earns. Definitions are stored in the ValuableActionRegistry and can only be modified through the community's authority path.

In the web app Valuable Actions admin flow, maintainers no longer need to provide an external CID manually for `evidenceSpecCID`. Instead, they fill a structured Evidence Spec section (summary, required evidence, verifier checklist, reference links), and the app uploads that JSON payload to IPFS automatically before creating the governance proposal. This keeps protocol evidence requirements explicit while removing an error-prone off-app step.

**Submitting Work for Review**: When a worker completes a task, they call `submit(typeId, evidenceCID)` on the Engagements contract with a link to their evidence (typically IPFS). The contract checks that the action is active, the cooldown set by a previous approval has passed and the worker is under the action's concurrent-engagement limit. Submission is open to any address; the member-SBT gate applies to proposing new ValuableActions, not to submitting work.

**The Verification Panel**: Submission does not draw the jury. It commits to a future block whose hash seeds the draw, so neither the worker nor the caller can steer the panel. Once that block has been mined, anyone can call `selectJurors(engagementId)`; the VerifierManager draws the panel from verifiers holding VerifierPowerTokens (VPT), weighted by their balance, and the worker can never sit on their own panel. Any wallet or script can send this call.

> **Draw jury:** the Manager engagement page shows a "Draw jury" button (hidden once jurors exist or the engagement is no longer pending) that calls `selectJurors` once the seed block has been mined. No automatic keeper exists: if nobody draws, the engagement waits and ends in `resolveExpired` as rejected when its window passes.

**Review and Resolution**: Each assigned juror has a time window to cast one vote (`verify(engagementId, approve)`); every vote is recorded in an `EngagementVerified` event. The engagement resolves as soon as the approvals reach the action's M threshold (approved) or enough rejections make approval impossible (rejected). If the window expires without a result, anyone can call `resolveExpired` and the engagement is rejected, with the jurors who stayed silent recorded.

**Outcomes**: If approved, the worker receives the action's rewards automatically: a WORK ValuableActionSBT documenting the contribution and the configured MembershipTokens that increase their voting power (subject to the holdings cap; a skipped mint emits `MembershipRewardSkipped`), and the action's cooldown starts. The `communityTokenReward` field of an action is stored but not consumed: the community token is always backed 1:1 and is never minted as a reward, and worker pay comes from Position SBTs through the RevenueRouter. If rejected, the outcome is recorded and no cooldown is set, so the worker may resubmit (limited by the concurrent-engagement cap). Any rejected engagement can be appealed once within 7 days (`submitAppeal`); an appeal panel that excludes the worker and the original jurors is drawn with `selectAppealJurors` and decides with `voteAppeal`, or `resolveExpiredAppeal` closes it after its deadline. Governance can revoke an approved engagement of a revocable action type (`revoke`); the SBT is closed, but MembershipTokens already minted are not clawed back automatically.

**Verifier Accountability**: Verifier power comes from governance and elections, never from staking. Once an outcome is final (appeal window over or appeal resolved), anyone can call `finalizeVerification` to report jurors whose vote differed from the final outcome; the report is informational and governance decides any sanction (it can remove a verifier or ban them). A juror whose vote matches the final outcome can claim a verification credit (`claimVerificationCredit`): a WORK SBT plus the membership reward of the community's designated verification action. Credits are recognition; paying verifiers is done through a position.

> **Verifier accuracy reputation:** the indexer computes a cumulative accuracy per verifier and community (votes cast, matches with the final outcome, missed votes), counting engagement and appeal panels, and the Manager shows it in the verifier roster. It is an off-chain read model, not an on-chain score, and it is independent of engagement-worker reputation ([SHI-279](https://linear.app/phantom-cortex/issue/SHI-279), still planned).

```mermaid
sequenceDiagram
    participant G as Authority (governance/admin)
    participant VAR as ValuableActionRegistry
    participant W as Worker
    participant E as Engagements
    participant VM as VerifierManager
    participant J as Jurors
    participant SBT as ValuableActionSBT
    participant MT as MembershipToken

    G->>VAR: activateFromGovernance(valuableActionId, proposalRef)
    W->>E: submit(typeId, evidenceCID)
    Note over E: commits a future seed block
    W->>E: selectJurors(engagementId) (anyone, after the seed block)
    E->>VM: selectJurors(engagementId, panelSize, seed, ..., participant)
    VM-->>E: selectedJurors[]

    loop Verify Window
        J->>E: verify(engagementId, approve)
    end

    alt Approved (M approvals)
        E->>MT: mint(worker, membershipTokenReward, reason)
        E->>VAR: issueVerifiedEngagement(worker, subtype, typeId, metadata)
        VAR->>SBT: mint WORK SBT
    else Rejected or expired (resolveExpired)
        opt Appeal within 7 days
            W->>E: submitAppeal(engagementId, reason)
            E->>E: selectAppealJurors(appealId)
            J->>E: voteAppeal(appealId, approve)
        end
    end
    Note over E: When final, anyone calls finalizeVerification(engagementId)
```

- References: [ValuableActionRegistry](./contracts/ValuableActionRegistry.md), [Engagements](./contracts/Engagements.md), [VerifierManager](./contracts/VerifierManager.md), [VerifierPowerToken1155](./contracts/VerifierPowerToken1155.md), [VerifierElection](./contracts/VerifierElection.md), [ValuableActionSBT](./contracts/ValuableActionSBT.md), [MembershipTokenERC20Votes](./contracts/MembershipTokenERC20Votes.md).

---

## Verifier Elections: Building a Trusted Review Panel

Verifiers are the quality gatekeepers of a community. Unlike systems where anyone can stake tokens to become a validator, Shift requires verifiers to be elected by the community. This ensures that verification power reflects community trust, not just financial resources.

**Setting Up an Election**: The process begins with a governance proposal to create or update an election. The proposal calls `createElection(seats, applyWindow, voteWindow, termDuration, metadataCID)`: how many seats, how long candidates can apply, how long members can vote, an intended term length and a link to the election rules. Policy limits (maximum seats, minimum windows) come from ParamController. Once approved and executed through the Timelock, the VerifierElection contract opens for applications.

**Candidate Applications**: During the application period, community members who want to serve as verifiers submit their candidacy. They typically include their qualifications, past contributions, and platform—explaining how they would approach the verification role. This information helps voters make informed decisions.

**Community Voting**: Once applications close, the voting period begins. A member votes for one candidate and the vote weighs as much as the member's MembershipToken voting power at the election snapshot (delegated power included); an address with no voting power at the snapshot cannot vote. Voting is therefore token-weighted, not one member one vote, and governance tokens are earned through verified work rather than bought, with a holdings cap limiting any one holder.

**Finalizing Results and Granting Power**: When voting concludes, the election is finalized and the winning candidates are identified. Anyone can then call `finalize`, which mints VerifierPowerTokens (VPT) to the winners through the same effect as `setVerifierSet`. These tokens are non-transferable—they represent a community grant of trust, not a tradeable asset.

**Ongoing Accountability**: Verifiers are called to serve on verification panels based on their VPT balance. The term length is informational today: it is emitted when the election is finalized, but nothing expires a seat automatically, so governance refreshes the roster by running a new election or by editing it (`addVerifier`, `removeVerifier`, `adjustVerifierPower`, `setVerifierSet`). If a verifier violates community standards, governance can remove them, or ban them (`banVerifiers`), which burns their power and blocks further assignment. There is no staking and no automatic slashing.

> **Planned ([SHI-306](https://linear.app/phantom-cortex/issue/SHI-306)):** enforced verifier terms, re-election and activation guards (a seat that expires by itself).

```mermaid
sequenceDiagram
    participant SG as ShiftGovernor
    participant TL as Timelock
    participant VE as VerifierElection
    participant VPT as VPT1155
    participant C as Candidates
    participant V as Voters
    participant VM as VerifierManager

    SG->>TL: queue(createElection proposal)
    TL->>VE: createElection(seats, applyWindow, voteWindow, termDuration, metadataCID)
    
    loop Application Period
        C->>VE: applyAsCandidate(electionId, platformCID)
    end
    
    loop Voting Period
        V->>VE: vote(electionId, candidate)
    end
    
    Note over VE: anyone calls finalize(electionId) after the voting window
    VE->>VPT: mint VPT to winners (same effect as setVerifierSet)
    
    Note over VM,VPT: Juror selection uses VPT balances
    
    opt Removal or ban (governance)
        TL->>VE: removeVerifier(verifier, reasonCID) / banVerifiers(...)
        VE->>VPT: burn power
    end
```

- References: [VerifierElection](./contracts/VerifierElection.md), [VerifierPowerToken1155](./contracts/VerifierPowerToken1155.md), [VerifierManager](./contracts/VerifierManager.md).

---

## Positions and Credentials: Formalizing Roles and Skills

Beyond verifying individual work contributions, communities need ways to recognize ongoing roles (like "Community Moderator" or "Technical Lead") and certified skills (like "Completed Safety Training" or "Certified Instructor"). The Positions and Credentials systems address these needs.

**Positions: Assigning Community Roles**: The community's authority (governance, or the admin in Admin-managed mode) defines a position type with `definePositionType(roleTypeId, points, active)`. The `points` are the position's share of the worker pool in the RevenueRouter. Members apply with `applyForPosition(roleTypeId, evidence)` and can withdraw their own pending application.

Approval and rejection are restricted to the AccessManager `ADMIN` role, i.e. the community's authority (a course verifier has no power here). `approveApplication` mints a POSITION soulbound token carrying the points and registers it in the RevenueRouter in the same transaction, so the holder starts earning from the next sale and claims with `claimPosition`. `rejectApplication` closes an application with a reason. When the role ends, `closePosition(tokenId, outcome, evidence)` closes the token, unregisters it (what was earned stays claimable) and, for a SUCCESS outcome, issues a ROLE token as certified history.

**Credentials: Certifying Skills and Achievements**: For skills or certifications that don't represent ongoing roles, the Credentials system provides a path from learning to recognition. A community defines a course (`defineCourse(courseId, verifier, active)`) whose `verifier` is stored per course: a teacher, or a smart contract that auto-grades a test. Applicants call `applyForCredential(courseId, evidence)`.

The course verifier approves or rejects applications for its own course (`approveApplication`, `rejectApplication`) and can issue a credential directly (`grantCredential`); the general approver role acts as a fallback for every course, and an emergency closure of the contract stops the course verifier too. A rejected or withdrawn application lets the applicant apply again. Approval mints a CREDENTIAL-type soulbound token.

**Revocation**: Governance can revoke a credential (`revokeCredential`): the token stays soulbound but is closed (`endedAt` stamped) and the holder can apply again. This maintains the integrity of the credential system when fraud is discovered.

> **Planned ([SHI-307](https://linear.app/phantom-cortex/issue/SHI-307)):** credential validity periods and expiry, position terms and slot limits. None of these exist on-chain today: a credential or a position stays valid until it is revoked or closed.

```mermaid
sequenceDiagram
    participant G as Authority (governance/admin)
    participant PM as PositionManager
    participant CM as CredentialManager
    participant A as Applicant
    participant CV as Course verifier
    participant RR as RevenueRouter
    participant SBT as ValuableActionSBT

    rect rgb(230, 245, 255)
        Note over G,SBT: Position Flow
        G->>PM: definePositionType(roleTypeId, points, active)
        A->>PM: applyForPosition(roleTypeId, evidence)
        G->>PM: approveApplication(appId, metadata)
        PM->>SBT: mint POSITION token (points)
        PM->>RR: registerPosition(tokenId)
        G->>PM: closePosition(tokenId, outcome, evidence)
        PM->>RR: unregisterPosition(tokenId)
        PM->>SBT: mint ROLE token (SUCCESS only)
    end

    rect rgb(255, 245, 230)
        Note over G,SBT: Credential Flow
        G->>CM: defineCourse(courseId, verifier, active)
        A->>CM: applyForCredential(courseId, evidence)
        CV->>CM: approveApplication(appId) / rejectApplication(appId, reason)
        CM->>SBT: mint CREDENTIAL token
        opt Revocation
            G->>CM: revokeCredential(tokenId, courseId, reason)
            CM->>SBT: setEndedAt(tokenId)
        end
    end
```

- References: [PositionManager](./contracts/PositionManager.md), [CredentialManager](./contracts/CredentialManager.md), [ValuableActionSBT](./contracts/ValuableActionSBT.md).

---

## Investment and Revenue: Sustainable Community Economics

Shift provides an economic infrastructure for communities that want to accept investment and distribute revenue among workers, the community treasury, and investors.

> **Risk notice.** Investing in a community carries total risk: the capital can be lost in full. A cohort has a *recovery target*: the community routes a share of its future sales to the cohort until the target is reached. It is not a guaranteed return, not a yield, and not a loan. An investor cannot withdraw invested capital.

**Creating Investment Cohorts**: Investment in a Shift community is organized into cohorts: groups of investors who enter under the same terms. Through the community's authority (governance in Governance-managed communities), `InvestmentCohortManager.createCohort` defines the recovery target (`targetRoiBps`, at least 100% of the capital), a priority weight, a hash of the plain-language terms and risk statement, and an optional end date. Each cohort is tracked separately in the CohortRegistry.

**The Investment Process**: A direct cohort entry is one transaction: `invest(cohortId, amount, acceptedTermsHash, metadata)`. The investor passes the terms hash to confirm they accepted the stated terms, their USDC goes **straight to the community treasury (the Safe)** and they receive a soulbound Investment token whose `weight` equals the amount. The manager never holds the capital and the Investment token mints no governance tokens.

**Staged release (optional)**: For larger raises a plan can hold the capital in escrow and release it in tranches. Investors `commit` USDC into escrow (nothing is minted yet); when commitments close the first tranche goes to the treasury, and each next tranche is released only after its milestone is approved by the committed investors (weighted by commitment), by a designated attestor, or by both, depending on the plan. Each release activates that tranche's cohort and issues the investors' tokens. If a milestone fails or the plan deadline passes, governance can enable refunds of the unreleased part; capital already released is never refundable.

**Revenue Distribution**: As the community sells through its storefront, 100% of each sale flows into the RevenueRouter. The router consults ParamController for the revenue policy: a minimum share to the treasury, a minimum share to the worker pool (split among Position tokens by their points) and, with the rest, the investor pool for the active cohorts. Whatever the cohorts cannot absorb is the spillover and goes to positions, the treasury or both, per the policy. Nothing is pushed: workers claim with `claimPosition`, investors with `claimInvestment`, and the Safe pulls the treasury share with `withdrawTreasury`.

The investor share is not fixed. A cohort stops receiving revenue when it reaches its recovery target, and from then on its share spills over. If sales are insufficient the target is never reached.

**Treasury Spending**: The treasury is a Safe. The TreasuryAdapter holds the community's static spend policy (allowed tokens, destinations and registered calls) and builds Safe-ready payloads; the TreasuryPolicyGuard installed on the Safe enforces that policy on every transaction. Per-transaction and rolling-window limits are optional and off by default. Governance-managed communities spend through a proposal that the Timelock executes on the Safe. See the [Safe Treasury guide](./guides/Safe-Treasury.md).

```mermaid
sequenceDiagram
    participant TL as Authority (governance/admin)
    participant ICM as InvestmentCohortManager
    participant CR as CohortRegistry
    participant I as Investor
    participant SBT as ValuableActionSBT
    participant SAFE as Treasury (Safe)
    participant MK as Marketplace
    participant RR as RevenueRouter
    participant W as Worker (position holder)

    TL->>ICM: createCohort(targetRoiBps, priorityWeight, termsHash, startAt, endAt, active)
    ICM->>CR: createCohort(...)
    I->>ICM: invest(cohortId, amount, acceptedTermsHash, metadata)
    ICM->>SAFE: transferFrom(investor, safe, amount)
    ICM->>SBT: mint INVESTMENT token (weight = amount)
    ICM->>CR: addInvestment(cohortId, investor, amount, tokenId)

    loop Each sale
        MK->>RR: routeRevenue(token, amount, cohortTag)
        Note over RR: treasury minimum, positions minimum,<br/>investor pool, spillover
        RR->>CR: markRecovered(cohortId, paid)
    end

    W->>RR: claimPosition(tokenId, token, to)
    I->>RR: claimInvestment(tokenId, token, to)
    SAFE->>RR: withdrawTreasury(token, amount, to)

    alt Cohort reaches its recovery target
        CR->>CR: deactivate cohort (emits CohortCompleted)
    end
```

- References: [CohortRegistry](./contracts/CohortRegistry.md), [InvestmentCohortManager](./contracts/InvestmentCohortManager.md), [RevenueRouter](./contracts/RevenueRouter.md), [CommunityToken](./contracts/CommunityToken.md), [TreasuryAdapter](./contracts/TreasuryAdapter.md), [Safe Treasury guide](./guides/Safe-Treasury.md), [ParamController](./contracts/ParamController.md), [Tokenomics](./Tokenomics.md).

---

## Marketplace: The Community Storefront

The Marketplace is the community's own storefront, not a third-party marketplace. The community, through governance (or the admin in Admin-managed mode), creates the offers; there are no outside sellers, no seller commission and no platform fee. Every offer is paid in the one payment token of the community, the community token, which is always backed 1:1 by USDC. Rules are on-chain and enforced automatically.

**Creating Offers**: `createOffer(kind, productContract, productId, basePrice, cohortTag, operator, metadataURI)` is restricted to the community's authority. An offer is either GENERIC (a good or service priced at `basePrice`) or HOUSING (a unit of the HousingManager, priced by the module). The `operator` is the address that fulfils orders of the offer; it is never a payee. The optional `cohortTag` gives one investment cohort first claim on the investor-pool share of that offer's sales. The authority can also change or take down an offer (`updateOffer`) and set the offer's refund policy (`setRefundPolicy`).

**Purchasing**: A buyer holding community tokens calls `purchase(offerId, params)`. A buyer who only holds USDC calls `purchaseWithBacking(offerId, params, maxBackingAmount)`: the Marketplace pulls the USDC, mints community tokens 1:1 into its own escrow and creates the order in one transaction. In both cases the payment is held in escrow by the Marketplace contract, not by an operator or a third party.

**Fulfillment**: The offer's operator marks the order as fulfilled (`markOrderFulfilled`), which starts a 3-day dispute window. Housing orders are fulfilled by the guest's check-out (or by the operator).

**Settlement**: When the window passes with no dispute, anyone can call `settleOrder`; there is no keeper, so someone has to send the call. Settlement routes 100% of the order to the RevenueRouter: workers (by position points), treasury, and investors (by cohort). No one is paid directly.

**Refund policy**: Each offer has a refund policy set by the authority: `refundBps` is the share of the order the buyer may take back (`claimPolicyRefund`) inside the dispute window, with the remainder routed to the RevenueRouter, plus who funds an arbitration fee (buyer, community or split). This works with no arbitrator.

**Disputes**: A buyer can open a dispute inside the window only if the community has plugged in an external arbitrator. CommerceDisputes is a hook for an ERC-792-style arbitrator that the community's authority sets (`setArbitrator`); no provider is built in or recommended, and no community juror judges a commerce dispute, because the community is the seller. The arbitrator rules for the buyer (refund in full), for the community (the order settles and is routed), or refuses to rule, in which case the offer's refund policy applies. Fees are paid in the native token. **If no arbitrator is set, no dispute can be opened and the refund policy is the only remedy.** A governance escape hatch can finalize or cancel a stuck dispute.

```mermaid
sequenceDiagram
    participant G as Authority (governance/admin)
    participant OP as Operator
    participant B as Buyer
    participant M as Marketplace
    participant CT as CommunityToken
    participant CD as CommerceDisputes
    participant ARB as External arbitrator (optional)
    participant RR as RevenueRouter

    G->>M: createOffer(kind, productContract, productId, basePrice, cohortTag, operator, metadataURI)
    G->>M: setRefundPolicy(offerId, refundBps, feePayer, buyerFeeShareBps)
    alt Holds community tokens
        B->>M: purchase(offerId, params)
    else Holds USDC only
        B->>M: purchaseWithBacking(offerId, params, maxBackingAmount)
        M->>CT: mint(price) 1:1 into escrow
    end
    OP->>M: markOrderFulfilled(orderId)
    Note over M: 3-day dispute window

    alt No action, window passes
        B->>M: settleOrder(orderId) (anyone may call)
        M->>RR: routeRevenue(token, amount, cohortTag)
    else Buyer takes the refund policy
        B->>M: claimPolicyRefund(orderId)
        M->>B: refund (refundBps share)
        M->>RR: routeRevenue(remainder)
    else Dispute (an arbitrator is set)
        B->>M: openOrderDispute(orderId, evidenceURI)
        M->>CD: openDispute(MARKETPLACE_ORDER, ...)
        CD->>ARB: createDispute
        ARB->>CD: rule(disputeId, ruling)
        CD->>M: onDisputeResolved(disputeId, outcome)
        Note over M: buyer: refund; community: settle and route; refused: refund policy
    end
```

- References: [Marketplace](./contracts/Marketplace.md), [CommerceDisputes](./contracts/CommerceDisputes.md), [RevenueRouter](./contracts/RevenueRouter.md), [CommunityToken](./contracts/CommunityToken.md).

---

## Housing Bookings: Short-term Stays Through the Marketplace

For communities operating shared housing or co-living spaces, the HousingManager provides the units and the booking rules, and the Marketplace provides the payment. A reservation is a Marketplace order: Housing moves no stablecoin itself.

**Listing and Availability**: Units are created by the community's authority (`createUnit(metadataURI, basePrice, capacity, cancellationPolicyBps)`); the unit's owner is the community (the single unit token is minted to the community treasury). The authority then publishes a HOUSING offer in the Marketplace pointing at the unit. There are no individual hosts listing units. The module calculates the price from the dates, duration and the community's rules.

**The Booking Process**: The guest buys the HOUSING offer with `purchase` (community tokens) or `purchaseWithBacking` (USDC), passing the check-in and check-out dates. The Marketplace escrows the payment and asks the HousingManager to create the reservation and block the dates; payment goes to the community only after the stay.

**Cancellation**: Before check-in the guest can cancel (`cancelReservation`); the refund follows the community policy in ParamController (full refund before the cutoff, a configured percentage after it), falling back to the unit's own policy, and the remainder is routed to the RevenueRouter. The dates are freed.

**Check-in and Stay**: The guest checks in at the start of the reservation and checks out at the end; check-out fulfils the order, which starts the 3-day dispute window.

**Settlement and Disputes**: After the window, anyone can call `settleOrder` and the payment is routed to the RevenueRouter like any other sale. If something went wrong, the guest has the same remedies as any buyer: the offer's refund policy (`claimPolicyRefund`) and, if the community has plugged in an arbitrator, a dispute. HousingManager is not a dispute receiver; the Marketplace is.

> **Not supported:** fractional ownership or timeshare of units is not supported (`createUnit` mints exactly one unit token). Investing in a house goes through the same cohort flow as any project.

```mermaid
sequenceDiagram
    participant G as Authority (governance/admin)
    participant GU as Guest
    participant M as Marketplace
    participant HM as HousingManager
    participant RR as RevenueRouter

    G->>HM: createUnit(metadataURI, basePrice, capacity, cancellationPolicyBps)
    G->>M: createOffer(HOUSING, housingManager, unitId, basePrice, cohortTag, operator, metadataURI)
    GU->>M: purchase(offerId, abi.encode(checkIn, checkOut))
    M->>HM: consume(unitId, guest, params, amountPaid, orderId)
    HM-->>M: reservationId

    alt Guest cancels before check-in
        GU->>HM: cancelReservation(reservationId)
        HM->>M: cancelFromProduct(reservationId, refundBps)
        M->>GU: refund
        M->>RR: routeRevenue(remainder)
    else Stay
        GU->>HM: checkIn(reservationId)
        GU->>HM: checkOut(reservationId)
        HM->>M: fulfillFromProduct(reservationId)
        Note over M: 3-day dispute window
        GU->>M: settleOrder(orderId) (anyone may call)
        M->>RR: routeRevenue(token, amount, cohortTag)
    end
```

- References: [HousingManager](./contracts/HousingManager.md), [Marketplace](./contracts/Marketplace.md), [CommerceDisputes](./contracts/CommerceDisputes.md).

---

## Community Creation: From Deployment to Self-Governance

Creating a new Shift community involves deploying a complete suite of contracts and wiring them together correctly. This section explains what happens during community creation and how communities transition to full self-governance.

**Initial Deployment**: An administrator or automated backend system runs the deployment scripts, which deploy all the necessary contracts for a complete community: governance contracts, verification modules, economic infrastructure, and commerce systems. The deployment process writes all contract addresses to a structured JSON file, creating a single source of truth for the community's on-chain presence.

**Configuration and Wiring**: After factory deployment, the wizard registers the community in CommunityRegistry with metadata, initializes ParamController defaults (revenue policy, holdings cap, fees), wires module addresses, and applies AccessManager role grants. These initial settings bootstrap the community but can be changed through governance later.

**Deploy Wizard State Contract (staging)**: The Manager deploy flow follows a strict six-state sequence with no proposal-driven bootstrap branch:
1. `PRECHECKS`
2. `PROVISION_TREASURY_SAFE`
3. `DEPLOY_STACK`
4. `CONFIGURE_ACCESS_PERMISSIONS`
5. `FINALIZE_AUTHORITY_MODE`
6. `VERIFY_DEPLOYMENT`

The run is considered successful only after the selected authority mode is confirmed and verification checks pass.

Step semantics:
1. `PRECHECKS`: validate signer/network/shared infra/funding.
2. `PROVISION_TREASURY_SAFE`: create the community treasury Safe. There is no launch without the Safe: the treasury is always a Safe, and the wizard requires it.
3. `DEPLOY_STACK`: deploy contract bytecode through Governance/Verification/Economic/Commerce/Coordination layer factories.
4. `CONFIGURE_ACCESS_PERMISSIONS`: execute registry + ParamController + module wiring + role grants, and install the treasury guard on the Safe.
5. `FINALIZE_AUTHORITY_MODE`: either transfer admin rights to Timelock governance (`Governance-managed`, which also hands the Safe to the Timelock) or leave the deployer as acting admin for staging (`Admin-managed`).
6. `VERIFY_DEPLOYMENT`: parity checks against the expected staged deployment state for the selected authority mode; a check that cannot be read fails closed.

**Founder Token Distribution**: To enable initial decision-making, the deployment process mints MembershipTokens to the founding members in one `batchMint` (see the [Deploy Wizard founders guide](./guides/Deploy-Wizard-Founders.md)); founders are self-delegated on first receipt. This gives them the voting power to begin governance operations, elect initial verifiers, and define the community's first ValuableActions. Over time, as more members contribute verified work, governance power naturally distributes more broadly.

**Authority After Deploy**: In `Governance-managed` communities, subsequent privileged changes go through ShiftGovernor and Timelock. In `Admin-managed` staging communities, the deployer keeps the acting admin surface so testing, QA, and contract validation can proceed without repeated governance round-trips. The underlying contract state and role wiring remain on-chain and auditable in both modes.

**Integration Points**: External systems—frontends, indexers, mobile apps—should resolve community state from chain reads and emitted events first, with deployment JSON used as a convenience bootstrap artifact. Communities can self-host these integrations and are not required to depend on Shift-provided admin or indexing tooling.

```mermaid
sequenceDiagram
    participant A as Admin/Backend
    participant DS as Deploy Scripts
    participant CR as CommunityRegistry
    participant PC as ParamController
    participant MT as MembershipToken
    participant SG as ShiftGovernor
    participant TL as TimelockController
    participant FE as Frontend/Indexer

    A->>DS: run the staged deploy pipeline (Manager wizard or scripts)
    DS->>DS: provision the treasury Safe, deploy all contracts
    DS->>CR: registerCommunity(...) / bootstrapCommunity(...)
    DS->>CR: setModuleAddresses(communityId, modules)
    DS->>PC: initializeDefaultParameters(communityId, deployerAdmin)
    DS->>MT: batchMint(founders[], amounts[], reason)
    DS->>DS: write deployments/{network}.json

    FE->>DS: read addresses from JSON

    rect rgb(255, 240, 240)
        Note over A,TL: Post-Deployment Changes (Governance-managed)
        A->>SG: propose(setUint256(communityId, key, value))
        SG->>TL: queue(proposal)
        TL->>PC: setUint256(communityId, key, value)
    end
```

- References: [Architecture](./Architecture.md), [CommunityRegistry](./contracts/CommunityRegistry.md), [ParamController](./contracts/ParamController.md), [Deployments Guide](../../deployments/README.md), [Deployment Scripts](../../scripts/hardhat/deploy-shared-infra.ts).

---

## Defining ValuableAction Types: Establishing What Work the Community Values

Before workers can submit contributions for verification, the community must define what types of work it recognizes and rewards. This is done through ValuableAction type definitions—governance-approved templates that specify everything about a category of contribution.

**Why Governance Controls This**: ValuableAction types directly determine how governance tokens are minted. Since governance power flows from verified work, controlling what counts as valuable work is one of the most important powers a community has. No individual—not even administrators—can create new action types without community approval.

**Crafting the Proposal**: A community member identifies a type of contribution that should be recognized—perhaps "Code Review," "Community Event Organization," or "Translation Services." A member holding the member SBT can submit the definition on-chain (`proposeValuableAction`), where it waits as pending until the authority activates it, or the community's authority can propose it directly. The definition specifies what evidence workers must submit, how many verifiers review submissions (panel size and M-of-N approvals), how long the review window lasts, what MembershipTokens successful completion earns, and the cooldown between approved submissions and the concurrent-engagement limit.

**The Approval Process**: In Governance-managed communities the activation follows the standard governance flow: discussion in RequestHub, formalization in DraftsManager, voting through ShiftGovernor, and execution through the Timelock (`activateFromGovernance`). This ensures the entire community has input on what work gets recognized. In Admin-managed staging communities the admin activates it directly.

**Activation and Use**: Once the proposal is executed, the new ValuableAction type is active in ValuableActionRegistry and becomes available for workers to claim. From this point forward, anyone can submit evidence of completing this type of work and receive verification and rewards if approved.

**Modifying or Deprecating Actions**: Communities evolve, and so do their needs. Existing ValuableAction types can be modified (`update`) or deprecated (`deactivate`) through the same authority path. This might involve adjusting reward amounts, changing verification requirements, or retiring action types that are no longer relevant.

```mermaid
sequenceDiagram
    participant M as Member
    participant RH as RequestHub
    participant DM as DraftsManager
    participant SG as ShiftGovernor
    participant TL as Timelock
    participant VAR as ValuableActionRegistry
    participant W as Workers

    M->>RH: createRequest(communityId, "Add Code Review action type", cid, tags)
    Note over M,RH: Community discusses parameters
    M->>DM: createDraft(requestId, activateFromGovernance action, versionCID)
    Note over DM: The valuable action was first submitted with proposeValuableAction(params)
    M->>DM: escalateToProposal(draftId, false, description)
    DM->>SG: propose(...)

    loop Voting Period
        M->>SG: castVote(proposalId, support)
    end

    M->>SG: queue(...) then execute(...)
    SG->>TL: execute
    TL->>VAR: activateFromGovernance(valuableActionId, proposalRef)

    Note over VAR,W: Action type now available
    W->>VAR: getValuableAction(actionId)
    W->>W: Submit work via Engagements.submit(typeId, evidenceCID)
```

- References: [ValuableActionRegistry](./contracts/ValuableActionRegistry.md), [ShiftGovernor](./contracts/ShiftGovernor.md), [Engagements](./contracts/Engagements.md).

---

## Creating Investment Cohorts: Structuring Community Funding Rounds

When a community wants to accept investment, it creates cohorts: structured funding rounds with clear terms. Each cohort defines the conditions under which investors participate and the recovery target after which the cohort stops receiving revenue. Investing is risky and a cohort never guarantees a return.

**Planning the Cohort**: Before proposing a cohort, community members typically discuss the funding need: How much capital is required? What recovery target is realistic given the risk? What does the plain-language risk statement say? These discussions happen in RequestHub before formalization.

**The Governance Proposal**: A member creates a proposal to establish the cohort through `InvestmentCohortManager.createCohort(targetRoiBps, priorityWeight, termsHash, startAt, endAt, active)`. The recovery target is expressed in basis points of the invested capital (at least 10000, i.e. 100%), `termsHash` commits to the terms and risk statement that every investor must accept, and `endAt` optionally closes the cohort to new investors on a date. The number of cohorts that can be active at the same time is capped by a ParamController policy. This goes through the full governance process in Governance-managed communities; the admin calls it directly in Admin-managed communities.

**Timelock Execution**: Once approved and executed, the cohort exists in CohortRegistry (the manager creates it there) and, if active, is open for investment.

**Investor Onboarding**: Investors enter with `invest(cohortId, amount, acceptedTermsHash, metadata)`: their USDC goes straight to the community Safe and they receive an Investment SBT with a weight equal to the amount, so they share in the cohort's revenue in proportion to it. There are no per-investor caps on direct entry; caps belong to staged-release plans. The cohort closes to new investment once it has received its first revenue.

**Cohort Lifecycle**: As sales flow into the RevenueRouter, the cohort tracks the revenue it has received. When it reaches its recovery target, it is marked complete and stops receiving revenue. Governance can also activate or deactivate cohorts (`setCohortActive`).

```mermaid
sequenceDiagram
    participant M as Member
    participant RH as RequestHub
    participant DM as DraftsManager
    participant SG as ShiftGovernor
    participant TL as Timelock
    participant ICM as InvestmentCohortManager
    participant CR as CohortRegistry
    participant I as Investors

    M->>RH: createRequest(communityId, "Create Series A cohort", cid, tags)
    Note over M,RH: Discuss: recovery target, terms, risk statement
    M->>DM: createDraft(requestId, createCohort action, versionCID)
    M->>DM: escalateToProposal(draftId, false, description)
    DM->>SG: propose(...)

    loop Voting Period
        M->>SG: castVote(proposalId, support)
    end

    M->>SG: queue(...) then execute(...)
    SG->>TL: execute
    TL->>ICM: createCohort(targetRoiBps, priorityWeight, termsHash, startAt, endAt, active)
    ICM->>CR: createCohort(...)

    Note over CR,I: Cohort now open for investment

    loop Investment Window
        I->>ICM: invest(cohortId, amount, acceptedTermsHash, metadata)
        ICM->>CR: addInvestment(cohortId, investor, amount, tokenId)
    end

    Note over CR: Revenue sharing runs as sales are routed
```

- References: [CohortRegistry](./contracts/CohortRegistry.md), [InvestmentCohortManager](./contracts/InvestmentCohortManager.md), [RevenueRouter](./contracts/RevenueRouter.md), [Tokenomics](./Tokenomics.md).

---

## Publishing Courses and Credentials: Building a Learning Ecosystem

Communities can create structured learning paths where members earn credentials by completing courses and passing verification. This section covers how instructors and administrators publish credential programs.

**Designing the Credential Program**: An instructor or curriculum designer identifies knowledge or skills that should be certifiable within the community. They define what the credential represents, what evidence demonstrates competency, and who is qualified to verify submissions. This might be a safety certification, a technical skill badge, or completion of a training program. The descriptive material (name, description, evidence requirements) lives off-chain and is referenced by the course; on-chain a course is a `courseId`, its verifier and an active flag.

**The Publication Process**: `defineCourse(courseId, verifier, active)` is restricted to the community's authority: a governance proposal in Governance-managed communities, or the admin in Admin-managed communities. `setCourseVerifier` hands a course to a new verifier and `setCourseActive` closes or reopens it.

**Verifier Assignment**: Unlike general work verification which uses drawn juries from elected verifiers, each course names its own verifier at creation: the course instructor, a certified assessor, or a smart contract that grades a multiple-choice test. The verifier approves its own course's applications without needing the general approver role, which remains a fallback.

**Making the Credential Available**: Once the course is defined and active, applicants can apply for it. A member with a pending application cannot apply twice for the same course, and a member who already holds the credential cannot apply again.

**The Certification Flow**: Applicants complete the required learning or demonstrate the required skills, then call `applyForCredential` with their evidence reference. The course verifier approves or rejects it. Approved applicants receive a CREDENTIAL-type SBT documenting their achievement; a rejected applicant may apply again, and an applicant can withdraw a pending application.

```mermaid
sequenceDiagram
    participant G as Authority (governance/admin)
    participant CM as CredentialManager
    participant V as Course verifier
    participant A as Applicant
    participant SBT as ValuableActionSBT

    G->>CM: defineCourse(courseId, verifier, active)
    Note over CM: Course now published

    A->>CM: applyForCredential(courseId, evidence)

    alt Approved
        V->>CM: approveApplication(appId)
        CM->>SBT: mint CREDENTIAL token
        Note over A,SBT: Applicant now certified
    else Rejected
        V->>CM: rejectApplication(appId, reason)
        Note over A: May apply again
    else Withdrawn
        A->>CM: withdrawApplication(appId)
    end
```

- References: [CredentialManager](./contracts/CredentialManager.md), [ValuableActionSBT](./contracts/ValuableActionSBT.md), [PositionManager](./contracts/PositionManager.md).

---

## Creating Position Types: Defining Organizational Roles

Before anyone can apply for a position like "Community Moderator" or "Technical Lead," the community must first define what that position entails. This authority-controlled process ensures role definitions reflect community consensus.

**Why Positions Need Governance**: A position is more than a title: its points set a share of the revenue the community routes to its worker pool. Creating a position type is therefore a significant decision. In Governance-managed communities it goes through a proposal; in Admin-managed staging communities the admin calls it directly.

**Designing the Position**: A community member identifies an organizational need and drafts the role: its identifier (`roleTypeId`), its points and the responsibilities and qualifications, which are documented off-chain in the request and draft.

**The Governance Proposal**: The position definition is submitted as a governance proposal through the standard flow: RequestHub discussion, DraftsManager formalization, ShiftGovernor voting, and Timelock execution of `definePositionType`.

**Registration and Availability**: Once approved, the position type is stored in PositionManager and members can apply for it (`applyForPosition`). Multiple holders of the same position type can exist (e.g., several moderators); there is no slot limit on-chain.

**Position Instances vs Types**: Creating a position type doesn't fill the role. A position instance is the POSITION token minted when an application is approved, and it is registered in the RevenueRouter at the same moment.

> **Planned ([SHI-307](https://linear.app/phantom-cortex/issue/SHI-307)):** position terms and slot limits.

```mermaid
sequenceDiagram
    participant M as Member
    participant RH as RequestHub
    participant DM as DraftsManager
    participant SG as ShiftGovernor
    participant TL as Timelock
    participant PM as PositionManager
    participant A as Applicants

    M->>RH: createRequest(communityId, "Create Moderator position type", cid, tags)
    Note over M,RH: Discuss: responsibilities, qualifications, points
    M->>DM: createDraft(requestId, definePositionType action, versionCID)
    M->>DM: escalateToProposal(draftId, false, description)
    DM->>SG: propose(...)

    loop Voting Period
        M->>SG: castVote(proposalId, support)
    end

    M->>SG: queue(...) then execute(...)
    SG->>TL: execute
    TL->>PM: definePositionType(roleTypeId, points, active)

    Note over PM: Position type now defined

    A->>PM: applyForPosition(roleTypeId, evidence)
```

- References: [PositionManager](./contracts/PositionManager.md), [ValuableActionSBT](./contracts/ValuableActionSBT.md), [ShiftGovernor](./contracts/ShiftGovernor.md).

---

## Community Configuration: Adjusting Parameters Through Governance

After a community is created, all configuration changes must flow through governance. This section explains how communities modify their operational parameters—voting durations, economic splits, eligibility rules, and more.

**What Can Be Configured**: ParamController stores per-community parameters that other modules read: the revenue policy (minimum treasury and positions shares, spillover target), cohort limits, the redemption fee, the holdings cap, verifier panel and election limits, housing cancellation policy and similar module settings. Each parameter affects how the community operates. Voting settings (delay, period, threshold, quorum) are not ParamController values: they belong to ShiftGovernor and change through a proposal that calls the Governor's own setters.

**Proposing Changes**: A community member identifies a parameter that should be adjusted—perhaps voting periods are too short for thoughtful deliberation, or the treasury allocation should increase to fund new initiatives. They create a governance proposal specifying the parameter key, the new value (for example `ParamController.setUint256(communityId, key, value)` or a dedicated setter such as `setRevenuePolicy`), and justification for the change.

**Impact Assessment**: During the discussion and voting period, the community considers the implications. Changing voting duration affects all future proposals. Adjusting revenue splits affects worker compensation and investor returns. These discussions ensure changes are made thoughtfully.

**Execution and Effect**: Once approved and executed through the Timelock, ParamController updates the parameter. The change takes effect immediately for most parameters, though some changes (like governance timing) may only apply to proposals created after the change.

**One Rule for Every Change**: Every proposal passes through the same Governor settings and the Timelock's delay; there is no separate fast lane or supermajority class, and parameter writes are immediate once the Timelock executes them. Communities that need a different quorum or voting period change the Governor's settings by proposal.

**Audit Trail**: Every parameter change emits an on-chain event and is executed by the Timelock, so it can be traced to the proposal that authorized it. This creates a complete history of how the community's rules have evolved, enabling accountability and learning from past decisions.

```mermaid
sequenceDiagram
    participant M as Member
    participant RH as RequestHub
    participant DM as DraftsManager
    participant SG as ShiftGovernor
    participant TL as Timelock
    participant PC as ParamController
    participant Modules as Affected Modules

    M->>RH: createRequest(communityId, "Change the minimum treasury share", cid, tags)
    Note over M,RH: Discuss implications
    M->>DM: createDraft(requestId, setRevenuePolicy action, versionCID)
    M->>DM: escalateToProposal(draftId, false, description)
    DM->>SG: propose(...)

    loop Voting Period
        M->>SG: castVote(proposalId, support)
    end

    M->>SG: queue(...) then execute(...)
    Note over TL: Current timelock delay applies
    TL->>PC: setRevenuePolicy(communityId, minTreasuryBps, minPositionsBps, spilloverTarget, splitBps)

    Note over PC,Modules: Parameter updated
    Modules->>PC: getRevenuePolicy(communityId)
    PC-->>Modules: new policy

    Note over Modules: Later sales use the new policy
```

- References: [ParamController](./contracts/ParamController.md), [ShiftGovernor](./contracts/ShiftGovernor.md), [Architecture](./Architecture.md).

---

## Creating Marketplace Offers: Publishing the Storefront

The Marketplace is the community's storefront: the community decides what is offered, there are no outside sellers, and every sale pays the community through the RevenueRouter. This section explains who creates offers, what an offer contains, and what happens when offers go live.

**Who Creates Offers**: Only the community's authority: a governance proposal in Governance-managed communities, or the admin in Admin-managed staging communities. `createOffer` is restricted; members do not list their own goods, and there is no seller eligibility to configure. A member who wants something offered opens a request in RequestHub and the community decides.

**Creating an Offer**: An offer defines its kind (GENERIC, or HOUSING for a unit of the HousingManager), the product contract and id when it points at a module product, a base price in community tokens, an optional `cohortTag`, the `operator` and a metadata link describing the goods or service. The operator is only the address that fulfils and marks orders; it is never paid. The 3-day dispute window is a fixed rule of the contract, not an offer setting.

**Refund policy**: After creating an offer the authority sets its refund policy (`setRefundPolicy(offerId, refundBps, feePayer, buyerFeeShareBps)`): the share of the order the buyer can take back inside the dispute window, and who pays an arbitration fee if the community has plugged in an arbitrator. With no arbitrator the refund policy is the only remedy.

**Offer Visibility and Management**: Once created, offers are visible on chain and in the Manager. The authority can update an offer's price or take it down (`updateOffer(offerId, active, basePrice)`) and can pause the whole storefront (`setCommunityActive`, or the module `pause`). The operator cannot change or remove an offer. There are no categories on-chain.

**Revenue**: When a sale settles, 100% of the order amount is routed to the RevenueRouter and split by the community's revenue policy among workers, the treasury and investors. There is no platform fee and no seller commission. If the offer carries a `cohortTag`, that cohort has first claim on the investor-pool share.

```mermaid
sequenceDiagram
    participant G as Authority (governance/admin)
    participant M as Marketplace
    participant B as Buyers
    participant RR as RevenueRouter

    G->>M: createOffer(kind, productContract, productId, basePrice, cohortTag, operator, metadataURI)
    G->>M: setRefundPolicy(offerId, refundBps, feePayer, buyerFeeShareBps)
    Note over M: Offer now live

    B->>M: getOffer(offerId)
    B->>M: purchase(offerId, params) or purchaseWithBacking(offerId, params, maxBackingAmount)

    opt Update or take down
        G->>M: updateOffer(offerId, active, basePrice)
    end

    Note over M,RR: On settlement, 100% of the order is routed
    M->>RR: routeRevenue(token, amount, cohortTag)
```

- References: [Marketplace](./contracts/Marketplace.md), [RevenueRouter](./contracts/RevenueRouter.md), [CommerceDisputes](./contracts/CommerceDisputes.md).
