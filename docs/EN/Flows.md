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
3. Review diffs in `apps/web/lib/actions/allowlists/timelock-v1.json` and `apps/web/lib/actions/allowlists/timelock-v1.meta.json`.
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

## Work Verification: How Contributions Become Recognized Value

At the heart of Shift is the principle that governance power should flow from demonstrated contribution, not capital. The Verifier Power System (VPS) makes this real by providing a transparent, community-controlled process for validating work.

**Defining What Counts as Valuable Work**: Before anyone can submit work for verification, the community must first define what types of contributions it values. A community member holding the member SBT can propose a ValuableAction (`proposeValuableAction`); it stays pending until governance (or the admin in Admin-managed mode) activates it (`activateFromGovernance`), and the authority itself can propose directly. A definition specifies what evidence is required, how many verifiers must review it (panel size and approvals needed), how long the review window lasts, and what rewards successful completion earns. Definitions are stored in the ValuableActionRegistry and can only be modified through the community's authority path.

In the web app Valuable Actions admin flow, maintainers no longer need to provide an external CID manually for `evidenceSpecCID`. Instead, they fill a structured Evidence Spec section (summary, required evidence, verifier checklist, reference links), and the app uploads that JSON payload to IPFS automatically before creating the governance proposal. This keeps protocol evidence requirements explicit while removing an error-prone off-app step.

**Submitting Work for Review**: When a worker completes a task, they call `submit(typeId, evidenceCID)` on the Engagements contract with a link to their evidence (typically IPFS) and pay the draw of the jury in the same transaction. The contract checks that the action is active, the cooldown set by a previous approval has passed and the worker is under the action's concurrent-engagement limit. Submission is open to any address; the member-SBT gate applies to proposing new ValuableActions, not to submitting work.

**The Verification Panel**: The jury is drawn with a random number from Chainlink VRF, so nobody can choose or predict it. When the work is submitted, the VerifierManager fixes the candidates (verifiers holding VerifierPowerTokens, VPT) and the contract requests the number. When the number arrives, the jury is drawn and assigned with no other transaction from the worker. The draw can be uniform or weighted by verifier power, as the community decides, and the worker can never sit on their own panel.

**Paying the Draw**: Whoever submits work or an appeal pays the draw in the network's native currency, in the same transaction. Nobody needs LINK. The Manager shows the price before signing and sends a margin; the excess comes back. A contract wallet that cannot receive the excess must send the exact price.

**When the Number Is Late**: The work waits. If the number arrived but the jury was not assigned, anyone can finish it with `finishAssignment`, and the Manager shows a button for it. If the number never arrives, the work ends rejected when its time passes, and the worker has to appeal and pay again. See [JuryRandomness](./contracts/JuryRandomness.md).

**Review and Resolution**: Each assigned juror has a time window, of at least 1 hour from the moment the jury is assigned, to cast one vote (`verify(engagementId, approve)`); every vote is recorded in an `EngagementVerified` event. The engagement resolves as soon as the approvals reach the action's M threshold (approved) or enough rejections make approval impossible (rejected). If the window expires without a result, anyone can call `resolveExpired` and the engagement is rejected, with the jurors who stayed silent recorded.

**Outcomes**: If approved, the worker receives the action's rewards automatically: a WORK ValuableActionSBT documenting the contribution and the configured MembershipTokens that increase their voting power (subject to the holdings cap; a skipped mint emits `MembershipRewardSkipped`), and the action's cooldown starts. Worker pay comes from Position SBTs through the RevenueRouter. If rejected, the outcome is recorded and no cooldown is set, so the worker may resubmit (limited by the concurrent-engagement cap). Any rejected engagement can be appealed once within 7 days (`submitAppeal`); the worker pays the draw of a new panel, which excludes the worker and the original jurors and decides with `voteAppeal`, or `resolveExpiredAppeal` closes it after its deadline. If no panel was assigned, anyone can close the appeal with `resolveExpiredAppeal` once 7 days have passed since it was submitted, and the rejection stands.

**Verifier Accountability**: Verifier power comes from governance and elections, never from staking. Once an outcome is final (appeal window over or appeal resolved), anyone can call `finalizeVerification` to report jurors whose vote differed from the final outcome; the report is informational and governance decides any sanction (it can remove a verifier or ban them). A juror whose vote matches the final outcome can claim a verification credit (`claimVerificationCredit`): a WORK SBT plus the membership reward of the community's designated verification action. Both are in the engagement detail of the Manager. Credits are recognition; paying verifiers is done through a position.

> **Verifier accuracy reputation:** the indexer computes a cumulative accuracy per verifier and community (votes cast, matches with the final outcome, missed votes), counting engagement and appeal panels, and the Manager shows it in the verifier roster. It is an off-chain read model, not an on-chain score, and it is independent of engagement-worker reputation ([SHI-279](https://linear.app/phantom-cortex/issue/SHI-279), still planned).

```mermaid
sequenceDiagram
    participant G as Authority (governance/admin)
    participant VAR as ValuableActionRegistry
    participant W as Worker
    participant E as Engagements
    participant VM as VerifierManager
    participant JR as JuryRandomness
    participant J as Jurors
    participant SBT as ValuableActionSBT
    participant MT as MembershipToken

    G->>VAR: activateFromGovernance(valuableActionId, proposalRef)
    W->>E: submit(typeId, evidenceCID) with the payment of the draw
    E->>VM: freezeJury(engagementId, panelSize, participant)
    E->>JR: request(selectionId, callbackGas) with the price
    E-->>W: excess of the payment
    Note over JR: Chainlink VRF delivers the number
    JR->>E: assignJury(selectionId, number)
    E->>VM: drawJury(selectionId, number)
    VM-->>E: jurors

    loop Verify Window
        J->>E: verify(engagementId, approve)
    end

    alt Approved (M approvals)
        E->>MT: mint(worker, membershipTokenReward * 1e18, reason)
        E->>VAR: issueVerifiedEngagement(worker, subtype, typeId, metadata)
        VAR->>SBT: mint WORK SBT
    else Rejected or expired (resolveExpired)
        opt Appeal within 7 days
            W->>E: submitAppeal(engagementId, reason) with the payment of the draw
            Note over E,JR: a new panel is drawn in the same way
            J->>E: voteAppeal(appealId, approve)
        end
    end
    Note over E: When final, anyone calls finalizeVerification(engagementId)
```

- References: [ValuableActionRegistry](./contracts/ValuableActionRegistry.md), [Engagements](./contracts/Engagements.md), [VerifierManager](./contracts/VerifierManager.md), [JuryRandomness](./contracts/JuryRandomness.md), [VerifierPowerToken1155](./contracts/VerifierPowerToken1155.md), [VerifierElection](./contracts/VerifierElection.md), [ValuableActionSBT](./contracts/ValuableActionSBT.md), [MembershipTokenERC20Votes](./contracts/MembershipTokenERC20Votes.md).

---

## Work Offers: Paying for One-Off Tasks

The community, or a member, can offer a task with its payment. The [WorkOffers](./contracts/WorkOffers.md) contract holds the money from the moment the offer is published, and the usual engagement jury verifies the work.

**Publishing**: The community treasury or a member approves the currency and calls `publish` with the action type, the amount, the time to deliver (1 to 365 days), a description and, if they want, the worker who can take it. The currency must be one the TreasuryAdapter allows, and an arbitrator must be configured.

**Taking and delivering**: Any member can take an open offer, or only the chosen worker if there is one. A person holds one taken task at a time. The worker submits a normal engagement and links it with `deliver` before the deadline. They can also give the task back (`giveBack`). If they miss the deadline, anyone can open the offer again (`reopen`) and the funder can cancel it.

**Review**: Once the jury's decision is final, anyone calls `startReview`. The side that lost has a review period (7 days by default, `WORK_OFFER_REVIEW_PERIOD` in ParamController) to take the work to the external arbitrator with evidence, paying the fee: the funder after an approval (`object`), the worker after a rejection (`disputeRejection`). If they do nothing, approved work is paid and rejected work can be reopened or cancelled. The funder can also accept approved work earlier (`accept`).

**The arbitrator**: It pays the worker or returns the money. If it refuses to rule, or does not rule within `ARBITRATION_TIMEOUT`, the jury's decision stands. Anyone then calls `settle` to send the money.

**Treasury offers**: Choosing the worker, accepting, objecting and cancelling belong to the position governance chose in SBTPermissions, or to the authority. Refunds go to the current treasury.

```mermaid
sequenceDiagram
    participant F as Funder (treasury or member)
    participant WO as WorkOffers
    participant W as Worker
    participant E as Engagements
    participant ARB as External arbitrator

    F->>WO: publish(actionTypeId, currency, amount, ...)
    Note over WO: payment held in escrow
    W->>WO: take(offerId)
    W->>E: submit(typeId, evidenceCID)
    W->>WO: deliver(offerId, engagementId)
    Note over E: the jury decides, with its appeal
    W->>WO: startReview(offerId) (anyone may call)

    alt Approved and accepted, or the review ends
        F->>WO: accept(offerId, positionTokenId)
        WO->>W: payment
    else Approved and the funder objects
        F->>WO: object(offerId, evidenceURI, positionTokenId)
        WO->>ARB: createDispute
        ARB->>WO: rule(disputeId, ruling)
        Note over WO: settle pays the worker or returns the money
    else Rejected and the worker disputes
        W->>WO: disputeRejection(offerId, evidenceURI)
        WO->>ARB: createDispute
        ARB->>WO: rule(disputeId, ruling)
        Note over WO: settle pays the worker or returns the money
    else Rejected and the review ends
        F->>WO: cancel(offerId, positionTokenId)
        WO->>F: refund
    end
```

- References: [WorkOffers](./contracts/WorkOffers.md), [Engagements](./contracts/Engagements.md), [TreasuryAdapter](./contracts/TreasuryAdapter.md), [ParamController](./contracts/ParamController.md).

---

## Verifier Elections: Building a Trusted Review Panel

Verifiers are the quality gatekeepers of a community. Unlike systems where anyone can stake tokens to become a validator, Shift requires verifiers to be elected by the community. This ensures that verification power reflects community trust, not just financial resources.

**Setting Up an Election**: The process begins with a governance proposal to create or update an election. The proposal calls `createElection(seats, applyWindow, voteWindow, metadataCID)`: how many seats, how long candidates can apply, how long members can vote and a link to the election rules. Policy limits (maximum seats, minimum windows) come from ParamController. Once approved and executed through the Timelock, the VerifierElection contract opens for applications.

**Candidate Applications**: During the application period, community members who want to serve as verifiers submit their candidacy. They typically include their qualifications, past contributions, and platform—explaining how they would approach the verification role. This information helps voters make informed decisions.

**Community Voting**: Once applications close, the voting period begins. A member votes for one candidate and the vote weighs as much as the member's MembershipToken voting power at the election snapshot (delegated power included); an address with no voting power at the snapshot cannot vote. Voting is therefore token-weighted, not one member one vote, and governance tokens are earned through verified work rather than bought, with a holdings cap limiting any one holder.

**Finalizing Results and Granting Power**: When voting concludes, the election is finalized and the winning candidates are identified. Anyone can then call `finalize`, which mints VerifierPowerTokens (VPT) to the winners through the same effect as `setVerifierSet`. These tokens are non-transferable—they represent a community grant of trust, not a tradeable asset.

**Ongoing Accountability**: Verifiers are called to serve on verification panels based on their VPT balance. A seat lasts until governance changes it: governance refreshes the roster by running a new election or by editing it (`addVerifier`, `removeVerifier`, `adjustVerifierPower`, `setVerifierSet`). If a verifier violates community standards, governance can remove them, or ban them (`banVerifiers`), which burns their power and blocks further assignment. There is no staking and no automatic slashing.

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
    TL->>VE: createElection(seats, applyWindow, voteWindow, metadataCID)
    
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

**Positions: Assigning Community Roles**: The community's authority (governance, or the admin in Admin-managed mode) defines a position type with `definePositionType(roleTypeId, points, active, membershipGrant)`. The `points` are the position's share of the worker pool in the RevenueRouter. `membershipGrant` is the MembershipTokens the holder receives when the position is assigned, so the people who hold a position can govern without first doing engagements; the default is none. Members apply with `applyForPosition(roleTypeId, evidence)` and can withdraw their own pending application.

Approval and rejection are restricted to the AccessManager `ADMIN` role, i.e. the community's authority (a course verifier has no power here). `approveApplication` mints a POSITION soulbound token carrying the points and registers it in the RevenueRouter in the same transaction, so the holder starts earning from the next sale and claims with `claimPosition`. `rejectApplication` closes an application with a reason. When the role ends, `closePosition(tokenId, outcome, evidence)` closes the token, unregisters it (what was earned stays claimable) and, for a SUCCESS outcome, issues a ROLE token as certified history.

**Credentials: Certifying Skills and Achievements**: For skills or certifications that don't represent ongoing roles, the Credentials system provides a path from learning to recognition. A community defines a course (`defineCourse(courseId, verifier, active)`) whose `verifier` is stored per course: a teacher, or a smart contract that auto-grades a test. Applicants call `applyForCredential(courseId, evidence)`.

The course verifier approves or rejects applications for its own course (`approveApplication`, `rejectApplication`) and can issue a credential directly (`grantCredential`); the general approver role acts as a fallback for every course, and an emergency closure of the contract stops the course verifier too. A rejected or withdrawn application lets the applicant apply again. Approval mints a CREDENTIAL-type soulbound token.

**Revocation**: Governance can revoke a credential (`revokeCredential`): the token stays soulbound but is closed (`endedAt` stamped) and the holder can apply again. This maintains the integrity of the credential system when fraud is discovered.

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
        G->>PM: definePositionType(roleTypeId, points, active, membershipGrant)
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

> **Risk notice.** Investing in a community carries total risk: the capital can be lost in full. This is revenue-based financing: a cohort takes a fixed share of the community's future sales until it reaches its *return target*. It is not a guaranteed return, not a yield, and not a loan. An investor can only withdraw money that is still in the round's escrow.

**Opening an Investment Round**: Investment in a Shift community is organized into cohorts. A cohort is one raise round: one set of terms, one or more milestones. Through the community's authority (governance in Governance-managed communities), `InvestmentCohortManager.createRound` defines the project it finances (or none, for the whole venture), the share of sales for a fully raised target, the return target (`targetRoiBps`, at least 100% of the capital), the target and minimum amounts, the deadline, the objection window, the tranches with their due dates and milestone hashes, and a hash of the plain-language terms and risk statement. A round with milestones needs an arbitrator. Each cohort is tracked in the CohortRegistry.

**The Investment Process**: Investing is one transaction: `invest(cohortId, amount, acceptedTermsHash, metadata)`. The investor passes the terms hash to confirm they accepted the stated terms; their money is held in the round's **escrow** and they receive a soulbound Investment token whose `weight` equals the amount. Nobody can invest above the target. Anyone closes the round once the target is reached or the deadline has passed: below the minimum the round fails and investors withdraw everything; otherwise the first tranche goes to the treasury (the Safe) and the cohort starts collecting.

**Milestones and the jury**: Each later tranche is released by a milestone. The community submits the milestone with its evidence; during the objection window investors may object. Without a majority objection (by money raised), anyone finalizes the milestone and the tranche goes to the Safe. With a majority objection, an objector takes it to the arbitrator and pays the fee. A ruling for the investors, or a milestone not submitted by its due date, stops releases and lets investors withdraw what was not released; capital already released is never refundable. Kleros V2 is not yet live on Base, so the arbitrator a community configures today is not an external jury.

**Revenue Distribution**: As the community sells through its storefront, 100% of each sale flows into the RevenueRouter with the offer's project. Investors are paid first, only from sales in the investment currency: each collecting cohort, general or of that project, takes its share, up to what it may be paid now. The total investors take from one sale is capped by the community's `INVESTOR_SHARE_CAP_BPS`. The rest is split by `WORK_SHARE_BPS`: that part to the worker pool (split among Position tokens by their points) and the remainder to the treasury; with no positions the work part goes to the treasury. Nothing is pushed: workers claim with `claimPosition`, investors with `claimInvestment`, and the Safe pulls the treasury share with `withdrawTreasury`.

A cohort's share is proportional to the money raised and is collected only on the money released. It ends when the cohort reaches its return target, and from then on its share goes back to work and treasury. If sales are insufficient the target is never reached.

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

    TL->>ICM: createRound(RoundTerms)
    ICM->>CR: createCohort(projectId, shareBps, targetRoiBps, targetAmount, minAmount, termsHash)
    I->>ICM: invest(cohortId, amount, acceptedTermsHash, metadata)
    Note over ICM: money held in escrow
    ICM->>SBT: mint INVESTMENT token (weight = amount)
    ICM->>CR: addInvestment(cohortId, investor, amount, tokenId)
    I->>ICM: closeRound(cohortId) (anyone)
    ICM->>SAFE: tranche 0
    ICM->>CR: closeRound + release

    loop Each milestone
        TL->>ICM: submitMilestone(cohortId, evidenceHash)
        alt No majority objection
            I->>ICM: finalizeMilestone(cohortId) (anyone)
            ICM->>SAFE: next tranche
        else Majority objection
            I->>ICM: requestArbitration(cohortId) (pays the fee)
            Note over ICM: the arbitrator rules; for the investors,<br/>releases stop and they withdraw the rest
        end
    end

    loop Each sale
        MK->>RR: routeRevenue(token, amount, projectId)
        Note over RR: investors first (investment currency),<br/>then WORK_SHARE_BPS to positions, rest to treasury
        RR->>CR: markRecovered(cohortId, paid)
    end

    W->>RR: claimPosition(tokenId, token, to)
    I->>RR: claimInvestment(tokenId, token, to)
    SAFE->>RR: withdrawTreasury(token, amount, to)

    alt Cohort reaches its return target
        CR->>CR: cohort ends (emits CohortCompleted)
    end
```

- References: [CohortRegistry](./contracts/CohortRegistry.md), [InvestmentCohortManager](./contracts/InvestmentCohortManager.md), [InvestorApproval](./contracts/InvestorApproval.md), [RevenueRouter](./contracts/RevenueRouter.md), [TreasuryAdapter](./contracts/TreasuryAdapter.md), [Safe Treasury guide](./guides/Safe-Treasury.md), [ParamController](./contracts/ParamController.md), [Tokenomics](./Tokenomics.md).

---

## The Community Store: Buying, Delivery and Claims

The store is the community's own: the community decides what it offers, there are no outside sellers, no seller commission and no platform fee. Every offer is paid in its accepted currency (the investment currency, USDC by default, or another currency the community added) and every payment is held in escrow by the Marketplace until the order is delivered and its claim window has passed. The StoreCatalog holds what is sold (offers, prices, stock); the Marketplace holds the money and the orders; CommerceDisputes holds claims. Rules are on-chain and enforced automatically.

**Buying**: The buyer approves the offer's currency for the Marketplace and calls `purchase(offerId, params, maxPrice)`. The Marketplace takes one unit from the catalog, pulls the price into escrow and creates the order; `maxPrice` protects the buyer from a price change between reading and sending. Offers with counted stock sell out; services have unlimited stock; offers backed by a stock provider (housing) ask the provider for availability and price.

**Delivery by the shopkeeper**: Each offer names the position type that delivers it. Any current holder of that position (the shopkeeper) calls `markOrderDelivered(orderId, positionTokenId)`; there is no per-offer operator wallet. The Marketplace records who delivered, which starts the claim window (3 days by default). The AccessManager authority can always deliver as a fallback. A reservation (housing) cannot be marked delivered before its start date, so the buyer keeps the cancellation until then.

**If nobody delivers**: The community has a delivery period (14 days by default, configurable in ParamController). When it ends with the order still undelivered, anyone can call `cancelUndeliveredOrder`: the full payment goes back to the buyer, never to the caller, and the unit returns to stock. The buyer does it from My orders and the community from the store manager. Housing keeps its own cancellation rules.

**Settlement**: When the claim window passes with no claim, anyone can call `settleOrder`; there is no keeper, so someone has to send the call. Settlement routes 100% of the order to the RevenueRouter: workers (by position points), treasury and investors (by cohort). No one is paid directly.

**Refunds**: a buyer cannot take money back alone once the order is delivered. Before delivery they can cancel (after the delivery period, or under the reservation rules); afterwards only a claim remains, which the community answers and which can reach the jury. With no arbitrator configured there are no claims, and the store says so before the purchase.

**Claims**: The buyer claims an amount with evidence (`claimOrder(orderId, amount, evidenceURI)`) inside the claim window. This needs an external arbitrator plugged in by governance (`setArbitrator`); without one no order can be claimed and the store says so before the purchase. While claimed, the Marketplace holds the order and pays what CommerceDisputes decides. The community answers through a holder of the position governance chose in SBTPermissions (or the authority): it accepts the claim (`acceptClaim`), offers a smaller amount (`offerClaim`) or sends the claim to the jury with evidence (`sendClaimToJury`, and the community pays the arbitration). The buyer then accepts the offer (`acceptClaimOffer`) or sends it to the jury (`rejectClaimOffer`, and the buyer pays the arbitration). A community that stays silent past its deadline pays the claim; a buyer that stays silent takes the offer; anyone closes the expired claim with `closeExpiredClaim`. The deadlines are 3 days by default and are governance settings in ParamController. The jury only picks one of the two amounts (the claim, or the community's offer, zero without one) and never another; if it refuses to rule, the outcome is what silence would have been. Community jurors never judge a commerce claim, because the community is the seller. A governance escape hatch can finalize a dispute after the arbitrator had 90 days to rule, or cancel it and reopen the claim.

```mermaid
sequenceDiagram
    participant B as Buyer
    participant M as Marketplace
    participant SC as StoreCatalog
    participant S as Shopkeeper (position holder)
    participant CD as CommerceDisputes
    participant ARB as External arbitrator
    participant RR as RevenueRouter

    B->>M: purchase(offerId, params, maxPrice)
    M->>SC: takeUnit(offerId)
    Note over M: payment held in escrow

    alt Delivered
        S->>M: markOrderDelivered(orderId, positionTokenId)
        Note over M: Claim window (3 days by default)
    else Not delivered in the delivery period
        Note over B,M: anyone can call, the buyer is paid
        B->>M: cancelUndeliveredOrder(orderId)
        M->>B: full refund
        M->>SC: restoreUnit(offerId)
    end

    alt No claim, window passes
        B->>M: settleOrder(orderId) (anyone may call)
        M->>RR: routeRevenue(token, amount, projectId)
    else Claim
        B->>CD: claimOrder(orderId, amount, evidenceURI)
        CD->>M: holdOrder(orderId)
        alt Community accepts or stays silent
            S->>CD: acceptClaim(orderId, positionTokenId)
        else Community offers less
            S->>CD: offerClaim(orderId, offer, positionTokenId)
            B->>CD: acceptClaimOffer(orderId)
        else Jury
            S->>CD: sendClaimToJury(orderId, evidenceURI, positionTokenId)
            CD->>ARB: createDispute
            ARB->>CD: rule(disputeId, ruling)
        end
        CD->>M: onDisputeResolved(orderId, refundAmount)
        M->>RR: routeRevenue(remainder)
    end
```

- References: [Marketplace](./contracts/Marketplace.md), [CommerceDisputes](./contracts/CommerceDisputes.md), [RevenueRouter](./contracts/RevenueRouter.md), [ParamController](./contracts/ParamController.md).

---

## Housing Bookings: Short-term Stays Through the Store

For communities operating shared housing or co-living spaces, the HousingManager provides the units and the booking rules, and the store provides the payment. HousingManager is a stock provider of the StoreCatalog; a reservation is a Marketplace order, and Housing moves no money itself.

**Listing and Availability**: Units are created by the community's authority (`createUnit(metadataURI, basePrice, capacity, cancellationPolicyBps)`); the unit's owner is the community (the single unit token is minted to the community treasury). The store manager then publishes an offer with the provider stock type, pointing at the housing module and the unit. There are no individual hosts listing units. The module calculates the price from the dates, duration and the community's rules.

**The Booking Process**: The guest buys the offer with `purchase(offerId, abi.encode(checkIn, checkOut), maxPrice)`. The Marketplace escrows the payment and asks the HousingManager to create the reservation and block the dates; payment goes to the community only after the stay.

**Cancellation**: Before check-in the guest can cancel (`cancelReservation`); the refund follows the community policy in ParamController (full refund before the cutoff, a configured percentage after it), falling back to the unit's own policy, and the remainder is routed to the RevenueRouter. The dates are freed.

**Check-in and Stay**: The guest checks in at the start of the reservation and checks out at the end; check-out fulfils the order. The claim window of a housing order runs from the start date of the reservation until 3 days after its end, whether or not anyone marked check-in or check-out. A stay nobody marked counts as done on the reserved date, with the same rights.

**Settlement and Claims**: After the window, anyone can call `settleOrder` and the payment is routed to the RevenueRouter like any other sale. If something went wrong, the guest can raise a claim, which needs an arbitrator plugged in; there is no self-service refund for a reservation. HousingManager is not a dispute receiver; the Marketplace is.

> **Not supported:** fractional ownership or timeshare of units is not supported (`createUnit` mints exactly one unit token). Investing in a house goes through the same cohort flow as any project.

```mermaid
sequenceDiagram
    participant G as Authority (governance/admin)
    participant SM as Store manager
    participant GU as Guest
    participant M as Marketplace
    participant HM as HousingManager
    participant RR as RevenueRouter

    G->>HM: createUnit(metadataURI, basePrice, capacity, cancellationPolicyBps)
    SM->>M: createOffer(provider offer for the unit)
    GU->>M: purchase(offerId, abi.encode(checkIn, checkOut), maxPrice)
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
        Note over M: Claim window
        GU->>M: settleOrder(orderId) (anyone may call)
        M->>RR: routeRevenue(token, amount, projectId)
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
2. `PROVISION_TREASURY_SAFE`: create the AccessManager and the community treasury Safe in one transaction. There is no launch without the Safe: the treasury is always a Safe, and the wizard requires it.
3. `DEPLOY_STACK`: six transactions that deploy contract bytecode through Governance/Verification/Economic/Commerce/Coordination layer factories.
4. `CONFIGURE_ACCESS_PERMISSIONS`: three transactions: register the community with its ParamController settings; install the treasury guard on the Safe; and set up role grants, founders, initial members and module connections.
5. `FINALIZE_AUTHORITY_MODE`: either transfer admin rights to Timelock governance in one transaction (`Governance-managed`; the Safe already belongs to the Timelock since its guard was installed) or confirm that the setup left the deployer as acting admin for staging (`Admin-managed`, no transaction).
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
    DS->>PC: initializeDefaultParameters(communityId)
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

When a community wants to accept investment, it opens a round: one cohort with clear terms and one or more milestones. Each round defines the conditions under which investors participate, the share of sales they receive, and the return target after which the cohort stops receiving revenue. Investing is risky and a cohort never guarantees a return.

**Planning the Cohort**: Before proposing a cohort, community members typically discuss the funding need: How much capital is required, and what is the minimum that still makes sense? Which project does it finance, or is it for the whole venture? What share of sales and what return target are realistic given the risk? Which milestones release each tranche? What does the plain-language risk statement say? These discussions happen in RequestHub before formalization.

**The Governance Proposal**: A member creates a proposal to open the round through `InvestmentCohortManager.createRound(RoundTerms)`: the project (`projectId`, 0 for the whole venture), the share of sales for a fully raised target (`shareBps`), the return target in basis points of the invested capital (at least 10000, i.e. 100%), the target and minimum amounts, the deadline, the objection window, the tranches (tranche 0 is released at close) with one due date and milestone hash per later tranche, and the hash of the terms and risk statement that every investor must accept. The share is checked against the investor cap per sale (`INVESTOR_SHARE_CAP_BPS`), and the number of active cohorts is capped by a ParamController policy. A round with milestones needs the community arbitrator to be set. This goes through the full governance process in Governance-managed communities; the admin calls it directly in Admin-managed communities.

**Timelock Execution**: Once approved and executed, the cohort exists in CohortRegistry (the manager creates it there) and the round is open for investment.

**Investor Onboarding**: Investors enter with `invest(cohortId, amount, acceptedTermsHash, metadata)`: their money is held in the round's escrow and they receive an Investment SBT with a weight equal to the amount, so they share in the cohort's revenue in proportion to it. Nobody can invest above the target. Anyone closes the round once the target is reached or the deadline has passed; below the minimum it fails and investors withdraw everything.

**Cohort Lifecycle**: After close, tranche 0 reaches the Safe and the cohort collects its share on the money released. Each milestone releases the next tranche unless a majority of investors object and the jury rules for them. When the cohort reaches its return target it is marked complete and stops receiving revenue. There is no manual activation switch, and replacing the contracts that pay a cohort needs the approval of its investors ([InvestorApproval](./contracts/InvestorApproval.md)).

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
    Note over M,RH: Discuss: share, return target, milestones, risk statement
    M->>DM: createDraft(requestId, createRound action, versionCID)
    M->>DM: escalateToProposal(draftId, false, description)
    DM->>SG: propose(...)

    loop Voting Period
        M->>SG: castVote(proposalId, support)
    end

    M->>SG: queue(...) then execute(...)
    SG->>TL: execute
    TL->>ICM: createRound(RoundTerms)
    ICM->>CR: createCohort(...)

    Note over CR,I: Round now open for investment (escrow)

    loop Investment Window
        I->>ICM: invest(cohortId, amount, acceptedTermsHash, metadata)
        ICM->>CR: addInvestment(cohortId, investor, amount, tokenId)
    end

    I->>ICM: closeRound(cohortId) (anyone)
    Note over CR: Tranche 0 released; revenue sharing runs as sales are routed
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

**Registration and Availability**: Once approved, the position type is stored in PositionManager and members can apply for it (`applyForPosition`). Multiple holders of the same position type can exist (e.g., several moderators). The community can cap them with `setPositionTypeCap`; a full type takes no new applications or assignments.

**Position Instances vs Types**: Creating a position type doesn't fill the role. A position instance is the POSITION token minted when an application is approved, and it is registered in the RevenueRouter at the same moment.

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
    TL->>PM: definePositionType(roleTypeId, points, active, membershipGrant)

    Note over PM: Position type now defined

    A->>PM: applyForPosition(roleTypeId, evidence)
```

- References: [PositionManager](./contracts/PositionManager.md), [ValuableActionSBT](./contracts/ValuableActionSBT.md), [ShiftGovernor](./contracts/ShiftGovernor.md).

---

## Community Configuration: Adjusting Parameters Through Governance

After a community is created, all configuration changes must flow through governance. This section explains how communities modify their operational parameters—voting durations, economic splits, eligibility rules, and more.

**What Can Be Configured**: ParamController stores per-community parameters that other modules read: the revenue policy (investor cap and work share), the currency objection window, cohort limits, the redemption fee, the holdings cap, verifier panel and election limits, housing cancellation policy and similar module settings. Each parameter affects how the community operates. Voting settings (delay, period, threshold, quorum) are not ParamController values: they belong to ShiftGovernor and change through a proposal that calls the Governor's own setters.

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

    M->>RH: createRequest(communityId, "Change the work share", cid, tags)
    Note over M,RH: Discuss implications
    M->>DM: createDraft(requestId, setRevenuePolicy action, versionCID)
    M->>DM: escalateToProposal(draftId, false, description)
    DM->>SG: propose(...)

    loop Voting Period
        M->>SG: castVote(proposalId, support)
    end

    M->>SG: queue(...) then execute(...)
    Note over TL: Current timelock delay applies
    TL->>PC: setRevenuePolicy(communityId, investorShareCapBps, workShareBps)

    Note over PC,Modules: Parameter updated
    Modules->>PC: getRevenuePolicy(communityId)
    PC-->>Modules: new policy

    Note over Modules: Later sales use the new policy
```

- References: [ParamController](./contracts/ParamController.md), [ShiftGovernor](./contracts/ShiftGovernor.md), [Architecture](./Architecture.md).

---

## Running the Store: Store Manager and Shopkeeper Flows

The store is run by members, not by a company. Two position types do the daily work, and governance decides which positions they are: the **store manager** position, whose holders keep the catalog, and the **shopkeeper** (delivery) position each offer names. The AccessManager authority (a governance proposal in Governance-managed communities, the admin in Admin-managed staging communities) can always do the same, so nobody is locked out. A member who wants something offered opens a request in RequestHub and the community decides.

**Store manager: the catalog**: A store manager holds a position token and passes its id with each call (`positionTokenId`; 0 when acting as the authority). They can:

- Create an offer (`createOffer`): stock type (counted, unlimited, or a stock provider such as housing), base price (never zero) in an accepted currency (`currency`, 0 = the investment currency), initial stock, an optional `projectId`, the position type that delivers it and a metadata link describing the goods or service.
- Change its price or take it down (`updateOffer(offerId, active, basePrice, positionTokenId)`).
- Add or remove units (`addStock`, `removeStock`) for counted offers.

Only the authority sets the list of allowed stock providers (`setStockProvider`) and the opening and closing of the whole store (`setCommunityActive`, or `pause`).

**Shopkeeper: deliveries**: The shopkeeper watches the orders of the offers their position delivers and calls `markOrderDelivered(orderId, positionTokenId)` once the goods or service are delivered. This must happen before the delivery period ends; after it anyone can trigger the refund, which always goes to the buyer. The order records who delivered it.

**Claims desk**: Governance picks, in SBTPermissions, the position whose holders answer claims, and its holders answer them: accept, offer a smaller amount, or send the claim to the jury (see the store flow above). Sanctions, when needed, are separate (see Position Sanctions below).

**Revenue**: When a sale settles, 100% of the order amount is routed to the RevenueRouter and split by the community's revenue policy among workers, the treasury and investors. There is no platform fee and no seller commission. Investors are paid first, only from sales in the investment currency; if the offer carries a `projectId`, that project's cohorts are paid along with the general ones.

```mermaid
sequenceDiagram
    participant G as Authority (governance/admin)
    participant SM as Store manager (position holder)
    participant SC as StoreCatalog
    participant B as Buyers
    participant S as Shopkeeper (position holder)
    participant M as Marketplace

    G->>SC: setStockProvider(provider, true) (only for provider offers)
    SM->>SC: createOffer(params, positionTokenId)
    Note over SC: Offer now live

    opt Update, restock or take down
        SM->>SC: updateOffer(offerId, active, basePrice, positionTokenId)
        SM->>SC: addStock(offerId, units, positionTokenId)
    end

    B->>M: purchase(offerId, params, maxPrice)
    S->>M: markOrderDelivered(orderId, positionTokenId)
```

- References: [Marketplace](./contracts/Marketplace.md), [CommerceDisputes](./contracts/CommerceDisputes.md), [RevenueRouter](./contracts/RevenueRouter.md), [Access Role Matrix](./guides/Access-Role-Matrix.md).

---

## Position Sanctions: Suspending a Position's Revenue

A position pays its holder a share of the community's revenue. When a holder acts against the community, the member holding the coordination position (as configured in SBTPermissions), or the authority, can sanction the position token (`sanction(positionTokenId, reason, tokenId)`; nobody sanctions their own position). The sanction applies at once: there is no notice, grace period or duration.

**What it touches**: Only that position's share of revenue. While the position is suspended, its share goes to the community treasury, never to other positions. Investors, investments and amounts the holder already earned are untouched, and the RevenueRouter keeps those claimable.

**How it ends**: The sanction lasts until governance lifts it (`lift`, restricted to the authority, which in Governance-managed communities is a governance proposal) or the position is revoked. The only appeal is that proposal; any compensation is an ordinary treasury spend proposal. Revoking a position is always a separate governance decision.

```mermaid
sequenceDiagram
    participant C as Coordination position holder (or authority)
    participant PS as PositionSanctions
    participant RR as RevenueRouter
    participant GV as Governance

    C->>PS: sanction(positionTokenId, reason, tokenId)
    PS->>RR: suspend the position's share
    Note over RR: Its share goes to the treasury
    GV->>PS: lift(positionTokenId) (appeal)
    PS->>RR: resume the position's share
```

- References: [RevenueRouter](./contracts/RevenueRouter.md), [PositionManager](./contracts/PositionManager.md), [Architecture](./Architecture.md).
