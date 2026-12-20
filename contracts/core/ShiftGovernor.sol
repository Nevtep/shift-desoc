// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IVotes} from "@openzeppelin/contracts/governance/utils/IVotes.sol";
import {Governor} from "@openzeppelin/contracts/governance/Governor.sol";
import {GovernorSettings} from "@openzeppelin/contracts/governance/extensions/GovernorSettings.sol";
import {GovernorCountingSimple} from "@openzeppelin/contracts/governance/extensions/GovernorCountingSimple.sol";
import {GovernorVotes} from "@openzeppelin/contracts/governance/extensions/GovernorVotes.sol";
// solhint-disable-next-line max-line-length
import {GovernorVotesQuorumFraction as Quorum} from "@openzeppelin/contracts/governance/extensions/GovernorVotesQuorumFraction.sol";
import {GovernorTimelockControl} from "@openzeppelin/contracts/governance/extensions/GovernorTimelockControl.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {IGovernor} from "@openzeppelin/contracts/governance/IGovernor.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {GovernanceTiming} from "contracts/libs/GovernanceTiming.sol";

/// @title ShiftGovernor
/// @notice Governance contract with multi-choice voting support for Shift DeSoc platform
/// @dev Extends OpenZeppelin Governor with custom multi-choice voting capability
contract ShiftGovernor is
    Governor, GovernorSettings, GovernorCountingSimple,
    GovernorVotes, Quorum, GovernorTimelockControl
{
    uint8 public constant MAX_OPTIONS = 10;
    uint256 private constant WEIGHT_SCALE = 1e18;

    /// @dev One complete, mutually exclusive action bundle of a multi-choice proposal.
    struct Bundle {
        address[] targets;
        uint256[] values;
        bytes[] calldatas;
    }

    /// @dev Multi-choice state of a proposal, kept inside the Governor (no external counter).
    struct MultiChoice {
        bytes32 optionsHash;
        uint256 participation;
        bool winnerFrozen;
        uint8 winnerIndex;
        uint256[] totals;
        Bundle[] bundles;
        mapping(address => bool) voted;
        mapping(address => uint256[]) ballots;
    }

    mapping(uint256 => MultiChoice) private _multi;

    /// @notice Emitted when a multi-choice proposal is created.
    event MultiChoiceProposalCreated(
        uint256 indexed proposalId,
        address indexed proposer,
        uint8 numOptions,
        string description
    );

    /// @notice Exposes the immutable nested option bundles for indexers and the Manager.
    event MultiChoiceOptionsCommitted(
        uint256 indexed proposalId,
        bytes32 indexed optionsHash,
        address[][] targets,
        uint256[][] values,
        bytes[][] calldatas
    );

    /// @notice Emitted when a multi-choice vote is cast.
    event MultiChoiceVoteCast(
        uint256 indexed proposalId,
        address indexed voter,
        uint256[] weights,
        uint256 totalWeight,
        string reason
    );

    /// @notice Emitted when the winning option is frozen at queue time.
    event MultiChoiceWinnerSelected(uint256 indexed proposalId, uint256 winnerIndex, uint256 winnerWeight);

    /// @param token Membership token used for voting power
    /// @param communityTimelock Community TimelockController that queues and executes proposals.
    ///        Its `getMinDelay()` is the only execution delay; the Governor keeps no delay of its own.
    constructor(address token, TimelockController communityTimelock)
        Governor("ShiftGovernor")
        // Seconds, because the membership token's clock counts seconds. Proposal threshold: 0.
        GovernorSettings(GovernanceTiming.VOTING_DELAY, GovernanceTiming.VOTING_PERIOD, 0)
        GovernorVotes(IVotes(_nonZero(token)))
        Quorum(51)  // 51% of total voting supply, by participation (For + Abstain); SHI-285
        GovernorTimelockControl(TimelockController(payable(_nonZero(address(communityTimelock)))))
    {}

    /// @dev Evaluated as a base-constructor argument so a zero address fails with `ZeroAddress`
    ///      before any base constructor touches it.
    function _nonZero(address account) private pure returns (address) {
        if (account == address(0)) revert Errors.ZeroAddress();
        return account;
    }

    // ------------------------------------------------------------------ views

    /// @notice Number of options of a multi-choice proposal (0 if binary).
    function numOptionsOf(uint256 proposalId) external view returns (uint8) {
        return uint8(_multi[proposalId].bundles.length);
    }

    /// @notice True if the proposal was created through `proposeMultiChoice`.
    function isMultiChoice(uint256 proposalId) public view returns (bool) {
        return _multi[proposalId].bundles.length > 0;
    }

    /// @notice Immutable commitment to every option bundle.
    function optionsHashOf(uint256 proposalId) external view returns (bytes32) {
        return _multi[proposalId].optionsHash;
    }

    /// @notice The action bundle of one option.
    function multiChoiceOption(uint256 proposalId, uint256 option)
        external
        view
        returns (address[] memory, uint256[] memory, bytes[] memory)
    {
        Bundle storage b = _multi[proposalId].bundles[option];
        return (b.targets, b.values, b.calldatas);
    }

    /// @notice The OZ envelope (targets, values, calldatas) the Manager passes to queue/execute/cancel.
    function envelopeOf(bytes32 optionsHash)
        public
        view
        returns (address[] memory targets, uint256[] memory values, bytes[] memory calldatas)
    {
        targets = new address[](1);
        values = new uint256[](1);
        calldatas = new bytes[](1);
        targets[0] = address(this);
        calldatas[0] = abi.encodeCall(this.multiChoiceEnvelope, (optionsHash));
    }

    /// @notice Weighted totals per option.
    function getMultiChoiceTotals(uint256 proposalId) external view returns (uint256[] memory) {
        return _multi[proposalId].totals;
    }

    /// @notice A voter's ballot (weights allocated per option, scaled to 1e18).
    function getVoterMultiChoiceWeights(uint256 proposalId, address voter) external view returns (uint256[] memory) {
        return _multi[proposalId].ballots[voter];
    }

    /// @notice Winning option: highest weighted tally, lowest index on a tie. Reverts with no participation.
    function getWinningOption(uint256 proposalId) public view returns (uint256 index, uint256 weight) {
        MultiChoice storage m = _multi[proposalId];
        if (m.participation == 0) revert Errors.NoMultiChoiceWinner(proposalId);
        if (m.winnerFrozen) return (m.winnerIndex, m.totals[m.winnerIndex]);
        for (uint256 i = 0; i < m.totals.length; i++) {
            if (m.totals[i] > weight) {
                weight = m.totals[i];
                index = i;
            }
        }
    }

    // ----------------------------------------------------------------- proposal

    /// @notice Marker action of a multi-choice envelope. It can never execute anything.
    function multiChoiceEnvelope(bytes32) external pure {
        revert Errors.MultiChoiceEnvelopeNotExecutable();
    }

    /// @notice Create a multi-choice proposal: each option is a complete action bundle and only the
    ///         winning bundle is queued and executed.
    function proposeMultiChoice(
        address[][] calldata targets,
        uint256[][] calldata values,
        bytes[][] calldata calldatas,
        string calldata description
    ) external returns (uint256 proposalId) {
        uint256 n = targets.length;
        if (n < 2 || n > MAX_OPTIONS) revert Errors.InvalidOptionsCount(uint8(n > type(uint8).max ? type(uint8).max : n));
        if (values.length != n || calldatas.length != n) revert Errors.InvalidMultiChoiceBundle(0);

        bytes32 optionsHash = keccak256(abi.encode(targets, values, calldatas));
        (address[] memory et, uint256[] memory ev, bytes[] memory ec) = envelopeOf(optionsHash);
        proposalId = propose(et, ev, ec, description);

        MultiChoice storage m = _multi[proposalId];
        m.optionsHash = optionsHash;
        for (uint256 i = 0; i < n; i++) {
            uint256 len = targets[i].length;
            if (len == 0 || values[i].length != len || calldatas[i].length != len) {
                revert Errors.InvalidMultiChoiceBundle(i);
            }
            for (uint256 j = 0; j < len; j++) {
                if (targets[i][j] == address(0)) revert Errors.InvalidMultiChoiceBundle(i);
                if (targets[i][j] == address(this)) revert Errors.MultiChoiceSelfTarget(i);
            }
            m.bundles.push(Bundle({targets: targets[i], values: values[i], calldatas: calldatas[i]}));
            m.totals.push(0);
        }

        emit MultiChoiceProposalCreated(proposalId, _msgSender(), uint8(n), description);
        emit MultiChoiceOptionsCommitted(proposalId, optionsHash, targets, values, calldatas);
    }

    // ------------------------------------------------------------------- voting

    /// @notice Split the snapshot voting power among the options.
    /// @param weights One weight per option, summing to exactly 1e18.
    function castVoteMultiChoice(uint256 proposalId, uint256[] calldata weights, string calldata reason) external {
        MultiChoice storage m = _multi[proposalId];
        if (m.bundles.length == 0) revert Errors.MultiChoiceNotEnabled(proposalId);
        ProposalState current = state(proposalId);
        if (current != ProposalState.Active) revert Errors.ProposalNotActive(proposalId, uint8(current));
        address voter = _msgSender();
        if (m.voted[voter]) revert Errors.MultiChoiceAlreadyVoted(proposalId, voter);
        if (weights.length != m.bundles.length) {
            revert Errors.InvalidWeightsLength(weights.length, uint8(m.bundles.length));
        }

        uint256 power = getVotes(voter, proposalSnapshot(proposalId));
        if (power == 0) revert Errors.InsufficientVotingPower(voter, 1, 0);

        uint256 sum;
        uint256 largest;
        for (uint256 i = 0; i < weights.length; i++) {
            sum += weights[i];
            if (weights[i] > weights[largest]) largest = i;
        }
        if (sum != WEIGHT_SCALE) revert Errors.InvalidWeightsSum(sum);

        uint256 credited;
        for (uint256 i = 0; i < weights.length; i++) {
            uint256 part = (power * weights[i]) / WEIGHT_SCALE;
            m.totals[i] += part;
            credited += part;
        }
        // Rounding dust goes to the largest weight (lowest index on a tie) so credited == power.
        m.totals[largest] += power - credited;

        m.voted[voter] = true;
        m.ballots[voter] = weights;
        m.participation += power;
        emit MultiChoiceVoteCast(proposalId, voter, weights, power, reason);
    }

    // ------------------------------------------------- counting overrides (OZ 5.x)

    function hasVoted(uint256 proposalId, address account) public view override(IGovernor, GovernorCountingSimple) returns (bool) {
        if (isMultiChoice(proposalId)) return _multi[proposalId].voted[account];
        return super.hasVoted(proposalId, account);
    }

    function _countVote(uint256 proposalId, address account, uint8 support, uint256 totalWeight, bytes memory params)
        internal
        override(Governor, GovernorCountingSimple)
        returns (uint256)
    {
        if (isMultiChoice(proposalId)) revert Errors.WrongVotingMode(proposalId);
        return super._countVote(proposalId, account, support, totalWeight, params);
    }

    function _quorumReached(uint256 proposalId) internal view override(Governor, GovernorCountingSimple) returns (bool) {
        if (isMultiChoice(proposalId)) {
            return quorum(proposalSnapshot(proposalId)) <= _multi[proposalId].participation;
        }
        return super._quorumReached(proposalId);
    }

    function _voteSucceeded(uint256 proposalId) internal view override(Governor, GovernorCountingSimple) returns (bool) {
        if (isMultiChoice(proposalId)) return _multi[proposalId].participation > 0;
        return super._voteSucceeded(proposalId);
    }

    // Required overrides for OpenZeppelin 5.x
    function quorum(uint256 timepoint) public view override(Governor, Quorum) returns (uint256) {
        return super.quorum(timepoint);
    }
    
    function state(uint256 proposalId)
        public
        view
        override(Governor, GovernorTimelockControl)
        returns (ProposalState)
    {
        return super.state(proposalId);
    }

    function proposalThreshold() public view override(Governor, GovernorSettings) returns (uint256) {
        return super.proposalThreshold();
    }

    function proposalNeedsQueuing(uint256 proposalId)
        public
        view
        override(Governor, GovernorTimelockControl)
        returns (bool)
    {
        return super.proposalNeedsQueuing(proposalId);
    }

    function _queueOperations(
        uint256 proposalId,
        address[] memory targets,
        uint256[] memory values,
        bytes[] memory calldatas,
        bytes32 descriptionHash
    ) internal override(Governor, GovernorTimelockControl) returns (uint48) {
        if (!isMultiChoice(proposalId)) {
            return super._queueOperations(proposalId, targets, values, calldatas, descriptionHash);
        }
        MultiChoice storage m = _multi[proposalId];
        (uint256 index, uint256 weight) = getWinningOption(proposalId);
        m.winnerFrozen = true;
        m.winnerIndex = uint8(index);
        Bundle storage b = m.bundles[index];
        emit MultiChoiceWinnerSelected(proposalId, index, weight);
        return super._queueOperations(proposalId, b.targets, b.values, b.calldatas, descriptionHash);
    }

    function _executeOperations(
        uint256 proposalId,
        address[] memory targets,
        uint256[] memory values,
        bytes[] memory calldatas,
        bytes32 descriptionHash
    ) internal override(Governor, GovernorTimelockControl) {
        if (!isMultiChoice(proposalId)) {
            super._executeOperations(proposalId, targets, values, calldatas, descriptionHash);
            return;
        }
        MultiChoice storage m = _multi[proposalId];
        Bundle storage b = m.bundles[m.winnerIndex];
        super._executeOperations(proposalId, b.targets, b.values, b.calldatas, descriptionHash);
    }

    function _cancel(
        address[] memory targets,
        uint256[] memory values,
        bytes[] memory calldatas,
        bytes32 descriptionHash
    ) internal override(Governor, GovernorTimelockControl) returns (uint256) {
        return super._cancel(targets, values, calldatas, descriptionHash);
    }

    /// @dev The community timelock is the effective `msg.sender` on every executed target.
    function _executor() internal view override(Governor, GovernorTimelockControl) returns (address) {
        return super._executor();
    }
}
