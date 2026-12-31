# ShiftGovernor Contract

ShiftGovernor is Shift DeSoc's production-ready governance contract that extends OpenZeppelin's Governor with multi-choice voting capabilities. It provides both traditional binary voting and innovative multi-option preference voting for nuanced community decision-making.

## 🎯 Purpose & Role

ShiftGovernor serves as the **democratic decision-making engine** of Shift DeSoc communities by:

- Managing proposal creation, voting, and secure execution through timelock
- Supporting both binary (yes/no) and multi-choice (preference distribution) voting
- Counting multi-choice votes natively (no external counter contract)
- Coordinating with MembershipTokenERC20Votes for merit-based voting power
- Providing clean interfaces for frontend governance applications

**Production Focus**: Delivers essential governance functionality with proven OpenZeppelin security foundations rather than experimental features.

## 🏗️ Core Architecture

### Dual Voting System

ShiftGovernor supports two voting modes within the same governance infrastructure:

**Binary Voting** (Traditional):

```solidity
// Standard OpenZeppelin Governor voting
function castVote(uint256 proposalId, uint8 support) external
// support: 0=Against, 1=For, 2=Abstain
```

**Multi-Choice Voting** (Innovation):

```solidity
// Distribute voting power across multiple options
function castVoteMultiChoice(
    uint256 proposalId,
    uint256[] calldata weights,
    string calldata reason
) external
```

### Multi-Choice Implementation

Multi-choice is native to `ShiftGovernor`: there is no external counter contract and no wizard flag. Each proposal chooses its type at creation.

#### Proposal Creation

```solidity
function proposeMultiChoice(
    address[][] calldata targets,   // one action bundle per option (2..10 options)
    uint256[][] calldata values,
    bytes[][] calldata calldatas,
    string calldata description
) external returns (uint256 proposalId);
```

**Key Features**:

- The OpenZeppelin proposal is a single non-executable envelope action `multiChoiceEnvelope(bytes32 optionsHash)` targeting the Governor, so the standard lifecycle, timelock and indexing keep working.
- Option bundles are stored on-chain and committed by `optionsHash`; self-targeted bundles are rejected.
- The winner is frozen when the proposal is queued; only the winning bundle is scheduled and executed through the timelock.

## ⚙️ Governance Workflow

### 1. Proposal Lifecycle

```solidity
// Binary proposal (inherited from OpenZeppelin)
uint256 proposalId = propose(targets, values, calldatas, "Simple decision");

// Multi-choice proposal (Shift innovation)
// Each option is a complete action bundle: targets[i], values[i], calldatas[i] (2..10 options)
uint256 multiId = proposeMultiChoice(
    targets, values, calldatas,
    "Complex decision with options"
);
```

### 2. Voting Process

**Binary Voting**:

```solidity
// Standard OpenZeppelin voting
castVote(proposalId, 1); // For
castVote(proposalId, 0); // Against
castVote(proposalId, 2); // Abstain
```

**Multi-Choice Voting**:

```solidity
// Distribute 100% of voting power across options
uint256[] memory weights = new uint256[](4);
weights[0] = 0.5e18;  // 50% to Option A
weights[1] = 0.3e18;  // 30% to Option B
weights[2] = 0.2e18;  // 20% to Option C
weights[3] = 0;       // 0% to Option D

castVoteMultiChoice(proposalId, weights, "My reasoning");
```

### 3. Execution & Security

**Timelock Integration**:

```solidity
// All proposals execute through timelock for security
function _executor() internal view override returns (address) {
    return address(timelock);
}
```

**Execution Flow**: `Vote Passes → Timelock Queue → Delay Period → Execute`

**Roles and caller identity**: the community `TimelockController` is the Governor executor, so it is the effective `msg.sender` on every target. In the wizard, `BootstrapCoordinator.finishGovernanceManaged` (not the factory) grants the Governor `PROPOSER_ROLE`, `EXECUTOR_ROLE` and `CANCELLER_ROLE` on the timelock, grants the timelock AccessManager `ADMIN_ROLE`, and takes it from the deployer and the coordinator, in one transaction. `getMinDelay()` is the only execution delay.

**Security Benefits**: Timelock delay allows community to review and potentially cancel malicious proposals even after they pass voting.

## 🗳️ Voting System

### Multi-Choice Voting Implementation

`castVoteMultiChoice()` distributes the voter's snapshot power across options:

```solidity
function castVoteMultiChoice(
    uint256 proposalId,
    uint256[] calldata weights,   // one weight per option, must sum to exactly 1e18
    string calldata reason
) external;
```

- Weights are scaled to the voter's power at the proposal snapshot; rounding remainder goes to the largest weight (lowest index on ties), so credited weight equals voting power.
- A voter can vote once; participation counts once toward quorum.
- Binary `castVote` on a multi-choice proposal (and the reverse) reverts with `WrongVotingMode`.
- Winner: highest total weight, lowest index on ties; reverts `NoMultiChoiceWinner` with no participation.

### Voting Power Source

**Merit-Based Voting**: Voting power comes from MembershipTokenERC20Votes, which is minted through verified work contributions rather than sold by the protocol. The token is a standard transferable ERC20Votes token (see [MembershipTokenERC20Votes](./MembershipTokenERC20Votes.md)), so it can move between wallets; the holdings cap below limits how much one wallet can acquire.

**Delegation Support**: Full OpenZeppelin delegation support allows liquid democracy where token holders can delegate to trusted members. A holder is self-delegated automatically on the first receipt of tokens, so a newly minted member can vote and propose without a separate `delegate` transaction. Delegated power counts in full at vote time: the holdings cap applies to balances, not to delegated votes.

**Holdings cap (SHI-285)**: the membership token rejects any mint or transfer that would leave a recipient above the cap (default 33.33% of total supply once at least 4 members hold tokens). It limits acquisition only; it does not clamp votes, and passive overshoot (burns, supply changes) is tolerated. Sybil resistance is only what the member-credential gate provides.

### Vote Counting Integration

ShiftGovernor counts both binary and multi-choice votes itself, keeping one source of truth for proposal state, quorum and outcome. Binary proposals use the standard OpenZeppelin `GovernorCountingSimple`: vote weight equals voting power, and the proposal succeeds when For beats Against. There is no custom counting module and no minimum-distinct-voters rule.

### Quorum (51%, SHI-285)

Quorum is `quorumNumerator` percent of `getPastTotalSupply(snapshot)`, measured by voting power that took part, not by the number of voters:

- Binary proposals: `forVotes + abstainVotes >= quorum(snapshot)` (OpenZeppelin 5.x). Against votes do not count towards quorum.
- Multi-choice proposals: total participating power (every ballot counts once) must reach `quorum(snapshot)`.
- A proposal that misses quorum simply fails; "nobody voted" is not "against".

With the 51% quorum and the holdings cap, and without delegation, at least two holders are needed to pass a proposal.

## 🔧 Configuration & Parameters

### Constructor Parameters

```solidity
constructor(address token, TimelockController communityTimelock)
    Governor("ShiftGovernor")
    // votingDelay (1 day), votingPeriod (5 days), both in seconds; proposalThreshold
    GovernorSettings(GovernanceTiming.VOTING_DELAY, GovernanceTiming.VOTING_PERIOD, 0)
    GovernorVotes(IVotes(token))          // MembershipTokenERC20Votes
    Quorum(51)                            // 51% of total supply, by participation
    GovernorTimelockControl(communityTimelock)
{}
```

### Current Settings

- **Voting Delay**: 1 day (prevents flash governance attacks)
- **Voting Period**: 5 days (sufficient time for participation)
- **Clock**: seconds. `CLOCK_MODE()` returns `mode=timestamp` and `clock()` is `block.timestamp`, both taken from the membership token
- **Proposal Threshold**: 0 (inclusive participation)
- **Quorum**: 51% of the total supply at the proposal snapshot (new deployments; see "Quorum" above)
- **Timelock Integration**: All proposals execute through timelock; the timelock `getMinDelay()` is the only execution delay

There is no tiered proposal threshold: the threshold is one value (0 at deployment). The Governor does not read these settings from ParamController, and the ParamController governance windows are not consumed by the Governor.

### Time Is Counted in Seconds

The Governor uses OpenZeppelin's timestamp mode, so a vote opens 1 day after the proposal is created and closes 5 days later on any network, whatever its block time. `proposalSnapshot` and `proposalDeadline` return Unix timestamps, and the Manager shows them as dates on the proposal page. Both starting values live in `contracts/libs/GovernanceTiming.sol`; the deploy scripts and the deploy wizard read them from the deployed Governor.

Voting power is read at the end of the snapshot second. Tokens borrowed and returned within that second add no votes.

Communities deployed before SHI-347 count blocks (`mode=blocknumber&from=default`) and cannot change it: a live token would mix block numbers and timestamps in its history. Their governance can only adjust the durations, in blocks, with the setters below. The Manager shows no voting dates for them.

### Changing Governor Settings

Settings change through the Governor's own OpenZeppelin setters, which are `onlyGovernance`: they can only be called by the timelock after a passed proposal.

```solidity
setVotingDelay(uint48 newVotingDelay)      // seconds
setVotingPeriod(uint32 newVotingPeriod)    // seconds
setProposalThreshold(uint256 newProposalThreshold)
updateQuorumNumerator(uint256 newQuorumNumerator)   // communities deployed with the former 4% quorum move to 51% this way
```

### Multi-Choice State

```solidity
uint256 public constant MAX_OPTIONS = 10;
mapping(uint256 => MultiChoice) private _multi;  // bundles, hash, totals, frozen winner
```

Views: `isMultiChoice`, `numOptionsOf`, `optionsHashOf`, `multiChoiceOption`, `getMultiChoiceTotals`, `getVoterMultiChoiceWeights`, `getWinningOption`.
Events: `MultiChoiceProposalCreated`, `MultiChoiceOptionsCommitted`, `MultiChoiceVoteCast`, `MultiChoiceWinnerSelected`.

## 🛡️ Security Features

### Access Control

Multi-choice has no privileged setter: there is no counter address to swap. Governor settings (`setVotingDelay`, `setVotingPeriod`, `setProposalThreshold`, `updateQuorumNumerator`) are governance-only through the timelock.

### Input Validation

- `proposeMultiChoice` requires 2 to 10 options with aligned, non-empty bundles, no zero targets and no self-targeted calls.
- `castVoteMultiChoice` requires an active proposal, non-zero snapshot power and weights summing to exactly 1e18.

### Inherited Security

- **Snapshot-based voting**: Prevents vote manipulation after proposal creation
- **Timelock execution**: Delays provide security against malicious proposals
- **OpenZeppelin proven patterns**: Built on battle-tested governance infrastructure
- **Custom error handling**: Clear error messages for debugging and user experience (for example `WrongVotingMode`, `NoMultiChoiceWinner`, `InvalidWeightsSum`, `MultiChoiceAlreadyVoted`)

## 📊 Frontend Integration

### Essential Getters

```solidity
// Check if proposal supports multi-choice
function isMultiChoice(uint256 proposalId) external view returns (bool)
function numOptionsOf(uint256 proposalId) external view returns (uint8)

// Get voting results
function getMultiChoiceTotals(uint256 proposalId) external view returns (uint256[] memory)
function getVoterMultiChoiceWeights(uint256 proposalId, address voter) external view returns (uint256[] memory)
```

### Event Tracking

```solidity
event MultiChoiceProposalCreated(uint256 indexed proposalId, address indexed proposer, uint8 numOptions, string description);
event MultiChoiceOptionsCommitted(uint256 indexed proposalId, bytes32 indexed optionsHash, address[][] targets, uint256[][] values, bytes[][] calldatas);
event MultiChoiceVoteCast(uint256 indexed proposalId, address indexed voter, uint256[] weights, uint256 totalWeight, string reason);
event MultiChoiceWinnerSelected(uint256 indexed proposalId, uint256 winnerIndex, uint256 winnerWeight);
```

### Data Access Patterns

- **Proposal Discovery**: Use `isMultiChoice()` to determine UI rendering approach
- **Vote Tallying**: `getMultiChoiceTotals()` provides real-time results for each option
- **User History**: `getVoterMultiChoiceWeights()` shows how individual users voted
- **Event Logs**: Standard Governor events plus multi-choice specific events for complete audit trail

## 🔗 Integration Architecture

### Multi-Choice Counting

Counting is internal to `ShiftGovernor` (`_countVote`, `_quorumReached` and `_voteSucceeded` are overridden for multi-choice proposals). No separate counter is deployed and `CommunityRegistry.countingMultiChoice` stays zero.

### MembershipToken Integration

```solidity
// Voting power is the delegated ERC20Votes power at the proposal snapshot
// (GovernorVotes._getVotes -> token.getPastVotes(account, timepoint))
function getVotes(address account, uint256 timepoint) public view returns (uint256);
```

### Timelock Integration

```solidity
// All governance execution goes through timelock
function _executor() internal view override returns (address) {
    return super._executor(); // Returns timelock address
}
```

**Clean Separation**: Each contract has focused responsibilities:

- **ShiftGovernor**: Proposal lifecycle and OpenZeppelin compatibility
- **MembershipToken**: Merit-based voting power distribution
- **TimelockController**: Secure execution with delays

## 📝 Usage Examples

### Binary Proposal (Traditional)

```solidity
// Community creates a simple yes/no proposal; the timelock executes the call if it passes
uint256 proposalId = propose(
    [targetContract],            // target the timelock will call
    [0],                         // ETH value
    [encodedCall],               // calldata
    "Adjust a community setting" // description
);

// Members vote normally
castVote(proposalId, 1); // For
```

### Multi-Choice Proposal (Innovation)

```solidity
// One complete action bundle per option (here: 2 options)
address[][] memory targets = new address[][](2);
uint256[][] memory values = new uint256[][](2);
bytes[][] memory calldatas = new bytes[][](2);
// ... fill bundle 0 (e.g. pay the full feature) and bundle 1 (e.g. pay the MVP) ...

uint256 multiId = proposeMultiChoice(
    targets, values, calldatas,
    "Allocate development budget: Option A=Full feature, Option B=MVP"
);

// Members distribute their voting power
uint256[] memory weights = new uint256[](2);
weights[0] = 0.7e18;  // 70% prefer the full feature
weights[1] = 0.3e18;  // 30% prefer the MVP

castVoteMultiChoice(multiId, weights, "Prefer the ambitious approach with a fallback");
```

**Production Ready**: ShiftGovernor provides essential multi-choice governance functionality with proven OpenZeppelin security patterns, enabling communities to make nuanced decisions while maintaining democratic legitimacy and execution safety.

---

_This documentation reflects the actual implementation rather than theoretical capabilities, ensuring developers can build reliable governance applications on the production-ready Shift DeSoc infrastructure._
