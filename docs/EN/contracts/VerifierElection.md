# VerifierElection Contract

## 🎯 Purpose & Role

The VerifierElection contract manages **who holds verifier power** in one community. It does not stake or bond anything: governance (through the AccessManager) sets, adds, removes, adjusts and bans verifiers, and the community can also run token-weighted elections whose winners join the roster. The verifiers it manages are the **engagement verifiers**: they are drawn into engagement juries and appeal panels by VerifierManager. They are not used for credential or position approvals (CredentialManager has per-course verifiers; PositionManager is governance-gated).

One instance serves one community: `communityId` is an immutable set at deployment, and every function reads and writes that community only.

## 🏗️ Core Architecture

### State and Wiring

```solidity
IVPT1155 public immutable vpt;                    // VerifierPowerToken1155 of this community
uint256 public immutable communityId;
IElectionParams public immutable paramController; // election rules (ELECTION_MAX_SEATS, ...)
address public immutable communityRegistry;       // resolves the membership token used for vote weight

struct VerifierSet { uint64 lastUpdated; string lastReasonCID; }
VerifierSet public verifierSet;
// bans: bannedVerifiers(address), bannedTimestamp(address)
```

> **Single canonical roster (SHI-135).** The roster itself is **not** stored here. The `VerifierPowerToken1155` active roster is the one source of truth: `getVerifierSet()`, `getEligibleVerifiers()`, `getCommunityStats()` and juror selection (`VerifierManager`) all read it, so totals always equal the token's `totalSupply()`. This holds for every path that changes a balance: `setVerifierSet`, `addVerifier`, `removeVerifier`, `adjustVerifierPower`, `banVerifiers`, `finalize`, and direct token calls by the token's authorized roles. Bans are election state and are filtered out of eligibility. Election events are emitted only by this contract; a direct token mint emits only the token's `VerifierGranted`/`VerifierRevoked`.

### Authority Model

All management functions are `restricted` by the community AccessManager, and the matrix in `apps/web/lib/deploy/access-matrix.json` maps them to `ADMIN` (governance, or the deployer admin before handoff). VerifierElection itself holds the token role (`VPT_ELECTION_POWER_ROLE`) that lets it mint and burn verifier power, and it is the only holder: no other path mints verifier power. There is **no default roster** and no "every member is a verifier" mode; a verifier exists only because governance or an election gave that address power.

## ⚙️ Key Functions & Logic

### Roster Management

| Function | What it does |
|----------|--------------|
| `setVerifierSet(address[] addrs, uint256[] weights, string reasonCID)` | Replaces the whole roster: mints or burns to match the target weights and burns every token-roster member not in the new set. Rejects an empty set, zero weights, repeated addresses, and banned addresses. |
| `addVerifier(address verifier, uint256 power, string reasonCID)` | Adds ONE verifier without touching the rest of the roster. Reverts if the address already has power, has zero power, or is banned. Emits `VerifierAdded`. |
| `removeVerifier(address verifier, string reasonCID)` | Removes ONE verifier by burning their whole power; does not ban. Reverts if the address is not a verifier. Emits `VerifierRemoved`. |
| `adjustVerifierPower(address verifier, uint256 newPower, string reasonCID)` | Mints or burns to reach `newPower` for one verifier (0 removes). Not allowed for banned addresses. Emits `VerifierPowerAdjusted`. |

`reasonCID` is an IPFS pointer to the rationale and is stored as the last reason (all roster functions except `adjustVerifierPower`) and in the token's events.

### Discipline (sanction without staking)

- `banVerifiers(address[] offenders, string reasonCID)`: marks each offender banned, records the timestamp, and burns all their power. Emits `VerifiersBanned`.
- `unbanVerifier(address verifier, string reasonCID)`: lifts the ban (the address must be given power again to serve). Emits `VerifierUnbanned`.

Sanctions are decided by governance on evidence. `Engagements.finalizeVerification` reports jurors whose vote differed from the final outcome (see Engagements), and governance then chooses between doing nothing, `removeVerifier` (lose the token) or `banVerifiers`. There is no staking, bonding or automatic slashing.

### Election Lifecycle (SHI-225)

`createElection(seats, applyWindow, voteWindow, metadataCID)` (restricted) opens an election and snapshots the membership token clock (a Unix timestamp in seconds). Rules live in ParamController (`ELECTION_MAX_SEATS`, `ELECTION_MIN_WINDOW`, `ELECTION_MIN_CANDIDATE_VOTES`; `0` disables each rule).

- `applyAsCandidate(electionId, platformCID)`: inside the application window, once per address, not banned, and at least `ELECTION_MIN_CANDIDATE_VOTES` membership votes at the snapshot when that rule is set (in units with 18 decimals: `10e18` is 10 votes). With that rule set, applying in the same second the election was created reverts, because the power of that second is not final yet; it works from the next second.
- `vote(electionId, candidate)`: after applications close and before `voteEnd`; one vote per voter. The weight is the voter's **membership token votes** at the snapshot, so the election is token-weighted, not one member one vote, and members must delegate to count.
- `finalize(electionId)`: anyone, after `voteEnd`. The top `seats` candidates by tally (banned and zero-vote candidates skipped) receive power `1` each through the same effect as `setVerifierSet`, **which replaces the whole roster**. With no eligible winner the roster is unchanged. Emits `ElectionFinalized`.

Seats do not expire: replacing or removing verifiers is a governance action or a new election.

Events: `ElectionCreated`, `CandidateApplied`, `ElectionVoteCast`, `ElectionFinalized`. Views: `getElection`, `getCandidates`, `tally`, `hasVoted`, `electionCount`. The constructor takes `(manager, vpt, communityId, paramController, communityRegistry)`; the membership token is read from the registry.

### Views

- `getVerifierSet()`: roster, powers, total power, last update timestamp and reason CID
- `getVerifierStatus(address)`: `(isVerifier, power, isBanned)`
- `getEligibleVerifiers()`: roster members with power and not banned (what VerifierManager draws from)
- `getBanInfo(address)`, `bannedVerifiers(address)`, `bannedTimestamp(address)`
- `getCommunityStats()`: total verifiers, active verifiers (equal), total power, average power

## 🛡️ Security Features

- Every state-changing function except `applyAsCandidate`, `vote` and `finalize` is restricted through the AccessManager; those three are open but bounded by the election windows, one vote per voter, snapshot weights and the minimum-votes rule.
- A banned address cannot be given power by `setVerifierSet`, `addVerifier`, `adjustVerifierPower` or an election win.
- Verifier power is non-transferable by holders; only the token's restricted `adminTransfer` can move it (see VerifierPowerToken1155).
- Governance powers are limited to the verifier roster; they do not touch engagement outcomes directly.

## 🔗 Integration Points

- **VerifierPowerToken1155**: mint/burn authority and the canonical roster.
- **VerifierManager**: reads `getEligibleVerifiers()` and `getVerifierStatus()` for juror draws. It reads the list when work or an appeal is submitted: a verifier who is added, removed or banned later does not change a jury that was already requested. The number of verifiers limits the size of the panels, see [JuryRandomness](JuryRandomness.md#accepted-limits).
- **ParamController**: `ELECTION_MAX_SEATS`, `ELECTION_MIN_WINDOW`, `ELECTION_MIN_CANDIDATE_VOTES` (read with `getUint256`; `0` disables a rule). These three are the only keys this contract reads. The panel-size and minimum keys `VERIFIER_PANEL_SIZE` and `VERIFIER_MIN` are not consumed by any contract: the panel size and quorum come from each ValuableAction (`panelSize`, `jurorsMin`).
- **CommunityRegistry**: resolves the membership token whose votes weight elections.

## 📊 Economic Model

Verifier power is not an economic asset: it cannot be bought, sold or staked, and holding it pays nothing by itself. Incentives for verifying are separate:

- **Credit and pay**: governance can designate a ValuableAction as "verify engagements" so jurors who match the final outcome claim a verification credit; paying verifiers money is done by giving them a POSITION in PositionManager (RevenueRouter pays positions).
- **Sanction**: remove or ban, decided by governance.

> **Verifier accuracy reputation:** computed by the indexer and shown in the Manager roster. It is independent of engagement-worker reputation ([SHI-279](https://linear.app/phantom-cortex/issue/SHI-279), still planned).

> **Cross-community profile:** the Manager public profile aggregates what a wallet earned in each community. "Portable" reputation means that what a wallet earned in one community is publicly readable and verifiable from any other (soulbound tokens are readable on-chain); it is not a protocol change and not a shared on-chain score.

## 🎛️ Configuration Examples

```solidity
// Bootstrap: governance seeds founding verifiers in one call
verifierElection.setVerifierSet(founders, powers, "QmFoundingSet...");

// Grow the roster one verifier at a time (no resend of the whole set)
verifierElection.addVerifier(newVerifier, 1, "QmAdmission...");

// Quality response
verifierElection.adjustVerifierPower(verifier, 1, "QmAdjustment...");
verifierElection.removeVerifier(verifier, "QmRemoval...");
verifierElection.banVerifiers(offenders, "QmDisciplinaryAction...");
```

## QA: how to test (Base Sepolia)

1. As admin/timelock call `addVerifier(newWallet, 1, "qm...")` (or `adjustVerifierPower(newWallet, 100, "qm...")`).
2. `getVerifierSet()`, `getEligibleVerifiers()`, `getCommunityStats()` here and `getCommunityVerifiers(0,50)` on the VPT all list `newWallet`; totals equal `vpt.totalSupply()`.
3. Submit engagements until the wallet is selected as juror (or panel size equals the eligible count). Each submission pays its draw in the native currency.
4. `removeVerifier(newWallet, "qm...")` removes it from all views; ban then unban then re-grant restores it only after the re-grant.

---

VerifierElection keeps verifier power under community control without bonding: governance and elections decide who verifies, and governance decides what happens to those who verify incorrectly.
