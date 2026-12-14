// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice Interface for VerifierPowerToken1155 contract
interface IVPT1155 {
    function mint(address to, uint256 amount, string calldata reasonCID) external;
    function burn(address from, uint256 amount, string calldata reasonCID) external;
    function batchMint(address[] calldata to, uint256[] calldata amounts, string calldata reasonCID) external;
    function batchBurn(address[] calldata from, uint256[] calldata amounts, string calldata reasonCID) external;
    function balanceOf(address account, uint256 id) external view returns (uint256);
    function hasVerifierPower(address account) external view returns (bool);
    function totalSupply() external view returns (uint256);
    function getCommunityVerifiers(uint256 startIndex, uint256 maxResults) external view returns (
        address[] memory verifiers,
        uint256[] memory powers,
        bool hasMore
    );
    function getCommunityStats() external view returns (
        uint256 totalVerifiers,
        uint256 totalPower,
        uint256 averagePower
    );
}

/// @notice Minimal ERC5805 view used for membership vote snapshots
interface IElectionVotes {
    function clock() external view returns (uint48);
    function getPastVotes(address account, uint256 timepoint) external view returns (uint256);
}

/// @notice Policy source for election rules (ParamController)
interface IElectionParams {
    function getUint256(uint256 communityId, bytes32 key) external view returns (uint256);
}

/// @title VerifierElection
/// @notice Manages verifier election and governance for a single community verifier power token instance
/// @dev Only timelock can execute verifier management functions.
/// The VPT token's active roster is the single canonical verifier roster: eligibility, `getVerifierSet`
/// and `getCommunityStats` are all derived from it, so any path that changes a balance (this contract,
/// direct `mint`/`batchMint`, `adminTransfer`) is reflected without a second hand-maintained list.
/// Bans remain Election state and are filtered out of eligibility.
contract VerifierElection is AccessManaged {
    /// @notice Verifier power token contract
    IVPT1155 public immutable vpt;

    /// @notice Immutable community scope for this module instance.
    uint256 public immutable communityId;

    /// @notice ParamController: policy source for election rules (keyed by communityId)
    IElectionParams public immutable paramController;

    /// @notice CommunityRegistry: resolves the membership token used for vote weight
    address public immutable communityRegistry;

    /// @notice ParamController keys (0 = rule disabled)
    bytes32 public constant ELECTION_MAX_SEATS = keccak256("ELECTION_MAX_SEATS");
    bytes32 public constant ELECTION_MIN_WINDOW = keccak256("ELECTION_MIN_WINDOW");
    bytes32 public constant ELECTION_MIN_CANDIDATE_VOTES = keccak256("ELECTION_MIN_CANDIDATE_VOTES");

    struct Election {
        uint8 seats;
        uint64 applyEnd;
        uint64 voteEnd;
        uint64 termDuration;
        uint256 snapshot;
        bool finalized;
        string metadataCID;
    }

    uint256 public electionCount;
    mapping(uint256 => Election) internal _elections;
    mapping(uint256 => address[]) internal _candidates;
    mapping(uint256 => mapping(address => string)) internal _platformCID;
    mapping(uint256 => mapping(address => bool)) internal _isCandidate;
    mapping(uint256 => mapping(address => bool)) public hasVoted;
    mapping(uint256 => mapping(address => uint256)) public tally;
    mapping(uint256 => address[]) internal _winners;

    event ElectionCreated(
        uint256 indexed communityId,
        uint256 indexed electionId,
        uint8 seats,
        uint64 applyEnd,
        uint64 voteEnd,
        uint64 termDuration,
        uint256 snapshot,
        string metadataCID
    );
    event CandidateApplied(uint256 indexed communityId, uint256 indexed electionId, address indexed candidate, string platformCID);
    event ElectionVoteCast(uint256 indexed communityId, uint256 indexed electionId, address indexed voter, address candidate, uint256 weight);
    event ElectionFinalized(uint256 indexed communityId, uint256 indexed electionId, address[] winners, uint64 termEnd);

    /// @notice Page size used when reading the token roster
    uint256 internal constant ROSTER_PAGE = 100;

    /// @notice Verifier set metadata (the roster itself lives in the VPT token)
    struct VerifierSet {
        uint64 lastUpdated;
        string lastReasonCID;
    }

    VerifierSet internal verifierSet;
    mapping(address => bool) internal _bannedVerifiers;
    mapping(address => uint64) internal _bannedTimestamp;

    /// @notice Events for verifier management
    event VerifierSetUpdated(
        uint256 indexed communityId,
        uint256 verifierCount,
        uint256 totalPower,
        string reasonCID
    );
    event VerifiersBanned(
        uint256 indexed communityId,
        address[] offenders,
        string reasonCID
    );
    event VerifierUnbanned(
        uint256 indexed communityId,
        address verifier,
        string reasonCID
    );
    event VerifierAdded(uint256 indexed communityId, address indexed verifier, uint256 power, string reasonCID);
    event VerifierRemoved(uint256 indexed communityId, address indexed verifier, uint256 powerBurned, string reasonCID);
    event VerifierPowerAdjusted(
        uint256 indexed communityId,
        address indexed verifier,
        uint256 oldPower,
        uint256 newPower,
        string reasonCID
    );

    /// @notice Constructor
    /// @param manager AccessManager authority
    /// @param _vpt VerifierPowerToken1155 contract address
    /// @param _communityId Immutable community scope for this module instance
    /// @param _paramController ParamController holding the election rules
    /// @param _communityRegistry CommunityRegistry used to resolve the membership token
    constructor(
        address manager,
        address _vpt,
        uint256 _communityId,
        address _paramController,
        address _communityRegistry
    ) AccessManaged(manager) {
        if (manager == address(0)) revert Errors.ZeroAddress();
        if (_vpt == address(0)) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Invalid communityId");
        if (_paramController == address(0)) revert Errors.ZeroAddress();
        if (_communityRegistry == address(0)) revert Errors.ZeroAddress();

        vpt = IVPT1155(_vpt);
        communityId = _communityId;
        paramController = IElectionParams(_paramController);
        communityRegistry = _communityRegistry;
    }

    /// @notice Set complete verifier set for a community
    /// @dev Mints missing power, burns excess power to match target weights
    /// @param addrs Array of verifier addresses
    /// @param weights Array of corresponding power amounts
    /// @param reasonCID IPFS hash explaining the verifier set change
    function setVerifierSet(
        address[] calldata addrs,
        uint256[] calldata weights,
        string calldata reasonCID
    ) external restricted {
        _setVerifierSet(addrs, weights, reasonCID);
    }

    function _setVerifierSet(
        address[] memory addrs,
        uint256[] memory weights,
        string memory reasonCID
    ) internal {
        if (addrs.length != weights.length) {
            revert Errors.InvalidInput("Array length mismatch");
        }
        if (addrs.length == 0) {
            revert Errors.InvalidInput("Empty verifier set");
        }

        // Snapshot the canonical roster before minting so directly-minted holders are also replaced
        (address[] memory oldVerifiers,) = _roster();

        uint256 newTotalPower = 0;

        for (uint256 i = 0; i < addrs.length; i++) {
            if (addrs[i] == address(0)) revert Errors.ZeroAddress();
            if (weights[i] == 0) revert Errors.InvalidInput("Zero power not allowed");
            if (_bannedVerifiers[addrs[i]]) {
                revert Errors.InvalidInput("Cannot assign power to banned verifier");
            }

            uint256 currentPower = vpt.balanceOf(addrs[i], communityId);
            uint256 targetPower = weights[i];

            if (targetPower > currentPower) {
                vpt.mint(addrs[i], targetPower - currentPower, reasonCID);
            } else if (targetPower < currentPower) {
                vpt.burn(addrs[i], currentPower - targetPower, reasonCID);
            }

            newTotalPower += targetPower;
        }

        for (uint256 i = 0; i < oldVerifiers.length; i++) {
            address oldVerifier = oldVerifiers[i];
            bool stillInSet = false;

            for (uint256 j = 0; j < addrs.length; j++) {
                if (addrs[j] == oldVerifier) {
                    stillInSet = true;
                    break;
                }
            }

            if (!stillInSet) {
                uint256 currentPower = vpt.balanceOf(oldVerifier, communityId);
                if (currentPower > 0) {
                    vpt.burn(oldVerifier, currentPower, reasonCID);
                }
            }
        }

        verifierSet.lastUpdated = uint64(block.timestamp);
        verifierSet.lastReasonCID = reasonCID;

        emit VerifierSetUpdated(communityId, addrs.length, newTotalPower, reasonCID);
    }

    // ---------------------------------------------------------------------
    // Election lifecycle
    // ---------------------------------------------------------------------

    /// @notice Open an election. Restricted (governance/timelock).
    /// @param seats Number of verifier seats
    /// @param applyWindow Seconds candidates can apply
    /// @param voteWindow Seconds members can vote after applications close
    /// @param termDuration Intended verifier term in seconds (informational, emitted at finalize)
    /// @param metadataCID IPFS CID describing the election rules
    function createElection(
        uint8 seats,
        uint64 applyWindow,
        uint64 voteWindow,
        uint64 termDuration,
        string calldata metadataCID
    ) external restricted returns (uint256 electionId) {
        if (seats == 0) revert Errors.InvalidInput("Seats required");
        if (applyWindow == 0 || voteWindow == 0) revert Errors.InvalidInput("Windows required");

        uint256 maxSeats = paramController.getUint256(communityId, ELECTION_MAX_SEATS);
        if (maxSeats != 0 && seats > maxSeats) revert Errors.InvalidInput("Seats above policy");
        uint256 minWindow = paramController.getUint256(communityId, ELECTION_MIN_WINDOW);
        if (applyWindow < minWindow || voteWindow < minWindow) revert Errors.InvalidInput("Window below policy");

        electionId = ++electionCount;
        Election storage e = _elections[electionId];
        e.seats = seats;
        e.applyEnd = uint64(block.timestamp) + applyWindow;
        e.voteEnd = e.applyEnd + voteWindow;
        e.termDuration = termDuration;
        e.snapshot = IElectionVotes(_membershipToken()).clock();
        e.metadataCID = metadataCID;

        emit ElectionCreated(communityId, electionId, seats, e.applyEnd, e.voteEnd, termDuration, e.snapshot, metadataCID);
    }

    /// @notice Candidate application during the application window
    function applyAsCandidate(uint256 electionId, string calldata platformCID) external {
        Election storage e = _requireElection(electionId);
        if (block.timestamp > e.applyEnd) revert Errors.InvalidInput("Application window closed");
        if (bytes(platformCID).length == 0) revert Errors.InvalidInput("Platform CID required");
        if (_isCandidate[electionId][msg.sender]) revert Errors.InvalidInput("Already applied");
        if (_bannedVerifiers[msg.sender]) revert Errors.InvalidInput("Banned verifier");

        uint256 minVotes = paramController.getUint256(communityId, ELECTION_MIN_CANDIDATE_VOTES);
        if (minVotes != 0 && IElectionVotes(_membershipToken()).getPastVotes(msg.sender, e.snapshot) < minVotes) {
            revert Errors.InvalidInput("Below minimum membership votes");
        }

        _isCandidate[electionId][msg.sender] = true;
        _candidates[electionId].push(msg.sender);
        _platformCID[electionId][msg.sender] = platformCID;

        emit CandidateApplied(communityId, electionId, msg.sender, platformCID);
    }

    /// @notice Cast the voter's single vote; weight = membership votes at the election snapshot
    function vote(uint256 electionId, address candidate) external {
        Election storage e = _requireElection(electionId);
        if (block.timestamp <= e.applyEnd) revert Errors.InvalidInput("Voting not open");
        if (block.timestamp > e.voteEnd) revert Errors.InvalidInput("Voting closed");
        if (!_isCandidate[electionId][candidate]) revert Errors.InvalidInput("Not a candidate");
        if (hasVoted[electionId][msg.sender]) revert Errors.InvalidInput("Already voted");

        uint256 weight = IElectionVotes(_membershipToken()).getPastVotes(msg.sender, e.snapshot);
        if (weight == 0) revert Errors.InvalidInput("No voting power at snapshot");

        hasVoted[electionId][msg.sender] = true;
        tally[electionId][candidate] += weight;

        emit ElectionVoteCast(communityId, electionId, msg.sender, candidate, weight);
    }

    /// @notice Finalize after the voting window. Anyone may call. Winners are applied through
    ///         the same effect as `setVerifierSet` (mint VPT, replace the roster).
    ///         With no eligible winner the roster is left untouched.
    function finalize(uint256 electionId) external {
        Election storage e = _requireElection(electionId);
        if (block.timestamp <= e.voteEnd) revert Errors.InvalidInput("Voting still open");
        if (e.finalized) revert Errors.InvalidInput("Already finalized");
        e.finalized = true;

        address[] memory cands = _candidates[electionId];
        uint256 n = cands.length;
        bool[] memory taken = new bool[](n);
        address[] memory picked = new address[](e.seats);
        uint256 count;

        while (count < e.seats) {
            uint256 best = type(uint256).max;
            uint256 bestVotes;
            for (uint256 i = 0; i < n; i++) {
                if (taken[i] || _bannedVerifiers[cands[i]]) continue;
                uint256 t = tally[electionId][cands[i]];
                if (t == 0) continue;
                if (best == type(uint256).max || t > bestVotes) {
                    best = i;
                    bestVotes = t;
                }
            }
            if (best == type(uint256).max) break;
            taken[best] = true;
            picked[count++] = cands[best];
        }

        address[] memory winners = new address[](count);
        uint256[] memory weights = new uint256[](count);
        for (uint256 i = 0; i < count; i++) {
            winners[i] = picked[i];
            weights[i] = 1;
            _winners[electionId].push(picked[i]);
        }

        if (count > 0) {
            _setVerifierSet(winners, weights, e.metadataCID);
        }

        emit ElectionFinalized(communityId, electionId, winners, uint64(block.timestamp) + e.termDuration);
    }

    function getElection(uint256 electionId) external view returns (
        uint8 seats,
        uint64 applyEnd,
        uint64 voteEnd,
        uint64 termDuration,
        uint256 snapshot,
        bool finalized,
        address[] memory winners,
        string memory metadataCID
    ) {
        Election storage e = _requireElection(electionId);
        return (e.seats, e.applyEnd, e.voteEnd, e.termDuration, e.snapshot, e.finalized, _winners[electionId], e.metadataCID);
    }

    function getCandidates(uint256 electionId) external view returns (address[] memory candidates, string[] memory platformCIDs) {
        _requireElection(electionId);
        candidates = _candidates[electionId];
        platformCIDs = new string[](candidates.length);
        for (uint256 i = 0; i < candidates.length; i++) {
            platformCIDs[i] = _platformCID[electionId][candidates[i]];
        }
    }

    function _requireElection(uint256 electionId) internal view returns (Election storage e) {
        e = _elections[electionId];
        if (electionId == 0 || electionId > electionCount) revert Errors.InvalidInput("Unknown election");
    }

    /// @dev Membership token for the community, read from the registry (first two words of ModuleAddresses).
    function _membershipToken() internal view returns (address token) {
        (bool ok, bytes memory data) = communityRegistry.staticcall(
            abi.encodeWithSignature("getCommunityModules(uint256)", communityId)
        );
        if (!ok || data.length < 64) revert Errors.InvalidInput("Registry lookup failed");
        (, token) = abi.decode(data, (address, address));
        if (token == address(0)) revert Errors.ZeroAddress();
    }

    /// @notice Ban verifiers and burn all their power
    /// @param offenders Array of verifier addresses to ban
    /// @param reasonCID IPFS hash explaining the ban reason
    function banVerifiers(
        address[] calldata offenders,
        string calldata reasonCID
    ) external restricted {
        if (offenders.length == 0) revert Errors.InvalidInput("No offenders provided");

        for (uint256 i = 0; i < offenders.length; i++) {
            address offender = offenders[i];
            if (offender == address(0)) revert Errors.ZeroAddress();

            _bannedVerifiers[offender] = true;
            _bannedTimestamp[offender] = uint64(block.timestamp);

            uint256 currentPower = vpt.balanceOf(offender, communityId);
            if (currentPower > 0) {
                vpt.burn(offender, currentPower, reasonCID);
            }
        }

        emit VerifiersBanned(communityId, offenders, reasonCID);
    }

    /// @notice Unban a verifier (allows them to be elected again)
    /// @param verifier Verifier address to unban
    /// @param reasonCID IPFS hash explaining the unban reason
    function unbanVerifier(
        address verifier,
        string calldata reasonCID
    ) external restricted {
        if (verifier == address(0)) revert Errors.ZeroAddress();
        if (!_bannedVerifiers[verifier]) {
            revert Errors.InvalidInput("Verifier not banned");
        }

        _bannedVerifiers[verifier] = false;
        _bannedTimestamp[verifier] = 0;

        emit VerifierUnbanned(communityId, verifier, reasonCID);
    }

    /// @notice Adjust individual verifier power without changing the full set
    /// @param verifier Verifier address
    /// @param newPower New power amount
    /// @param reasonCID IPFS hash explaining the adjustment
    function adjustVerifierPower(
        address verifier,
        uint256 newPower,
        string calldata reasonCID
    ) external restricted {
        if (verifier == address(0)) revert Errors.ZeroAddress();
        if (_bannedVerifiers[verifier]) {
            revert Errors.InvalidInput("Cannot adjust power of banned verifier");
        }

        uint256 currentPower = vpt.balanceOf(verifier, communityId);

        if (newPower > currentPower) {
            vpt.mint(verifier, newPower - currentPower, reasonCID);
        } else if (newPower < currentPower) {
            vpt.burn(verifier, currentPower - newPower, reasonCID);
        }

        verifierSet.lastUpdated = uint64(block.timestamp);

        emit VerifierPowerAdjusted(communityId, verifier, currentPower, newPower, reasonCID);
    }

    /// @notice Add ONE verifier without touching the rest of the roster (explicit; there is no default roster)
    /// @dev Use `adjustVerifierPower` to change the power of an existing verifier.
    function addVerifier(address verifier, uint256 power, string calldata reasonCID) external restricted {
        if (verifier == address(0)) revert Errors.ZeroAddress();
        if (power == 0) revert Errors.InvalidInput("Zero power not allowed");
        if (_bannedVerifiers[verifier]) revert Errors.InvalidInput("Cannot assign power to banned verifier");
        if (vpt.balanceOf(verifier, communityId) > 0) revert Errors.InvalidInput("Already a verifier");

        vpt.mint(verifier, power, reasonCID);

        verifierSet.lastUpdated = uint64(block.timestamp);
        verifierSet.lastReasonCID = reasonCID;
        emit VerifierAdded(communityId, verifier, power, reasonCID);
    }

    /// @notice Remove ONE verifier by burning their whole power; does not ban (sanction level 2)
    function removeVerifier(address verifier, string calldata reasonCID) external restricted {
        if (verifier == address(0)) revert Errors.ZeroAddress();
        uint256 power = vpt.balanceOf(verifier, communityId);
        if (power == 0) revert Errors.InvalidInput("Not a verifier");

        vpt.burn(verifier, power, reasonCID);

        verifierSet.lastUpdated = uint64(block.timestamp);
        verifierSet.lastReasonCID = reasonCID;
        emit VerifierRemoved(communityId, verifier, power, reasonCID);
    }

    /// @notice Get verifier set information for a community
    /// @return verifiers Array of current verifier addresses
    /// @return powers Array of corresponding power amounts
    /// @return totalPower Total power distributed
    /// @return lastUpdated Last update timestamp
    /// @return lastReasonCID Last reason CID
    function getVerifierSet() external view returns (
        address[] memory verifiers,
        uint256[] memory powers,
        uint256 totalPower,
        uint64 lastUpdated,
        string memory lastReasonCID
    ) {
        (verifiers, powers) = _roster();
        totalPower = vpt.totalSupply();
        lastUpdated = verifierSet.lastUpdated;
        lastReasonCID = verifierSet.lastReasonCID;
    }

    /// @notice Check if address is a verifier for community
    /// @param verifier Address to check
    /// @return isVerifier True if address has verifier power
    /// @return power Amount of verifier power
    /// @return isBanned True if verifier is banned
    function getVerifierStatus(
        address verifier
    ) external view returns (
        bool isVerifier,
        uint256 power,
        bool isBanned
    ) {
        power = vpt.balanceOf(verifier, communityId);
        isVerifier = power > 0;
        isBanned = _bannedVerifiers[verifier];
    }

    /// @notice Get eligible verifiers for panel selection (has power + not banned)
    /// @return eligibleVerifiers Array of eligible verifier addresses
    /// @return eligiblePowers Array of corresponding power amounts
    function getEligibleVerifiers() external view returns (
        address[] memory eligibleVerifiers,
        uint256[] memory eligiblePowers
    ) {
        (address[] memory allVerifiers, uint256[] memory allPowers) = _roster();

        uint256 eligibleCount = 0;
        for (uint256 i = 0; i < allVerifiers.length; i++) {
            if (allPowers[i] > 0 && !_bannedVerifiers[allVerifiers[i]]) {
                eligibleCount++;
            }
        }

        eligibleVerifiers = new address[](eligibleCount);
        eligiblePowers = new uint256[](eligibleCount);

        uint256 index = 0;
        for (uint256 i = 0; i < allVerifiers.length; i++) {
            if (allPowers[i] > 0 && !_bannedVerifiers[allVerifiers[i]]) {
                eligibleVerifiers[index] = allVerifiers[i];
                eligiblePowers[index] = allPowers[i];
                index++;
            }
        }
    }

    /// @notice Get ban information for a verifier
    /// @param verifier Verifier address
    /// @return isBanned True if banned
    /// @return bannedAt Timestamp when banned (0 if not banned)
    function getBanInfo(
        address verifier
    ) external view returns (bool isBanned, uint64 bannedAt) {
        isBanned = _bannedVerifiers[verifier];
        bannedAt = _bannedTimestamp[verifier];
    }

    /// @notice Get community verifier statistics
    /// @return totalVerifiers Number of verifiers in the token roster
    /// @return activeVerifiers Number of verifiers with power > 0 (equal to totalVerifiers)
    /// @return totalPower Total power distributed
    /// @return averagePower Average power per active verifier
    function getCommunityStats() external view returns (
        uint256 totalVerifiers,
        uint256 activeVerifiers,
        uint256 totalPower,
        uint256 averagePower
    ) {
        // Token roster members always hold power > 0, so total == active.
        (totalVerifiers, totalPower, averagePower) = vpt.getCommunityStats();
        activeVerifiers = totalVerifiers;
    }

    /// @dev Reads the full active roster from the VPT token in bounded pages.
    function _roster() internal view returns (address[] memory verifiers, uint256[] memory powers) {
        (uint256 count,,) = vpt.getCommunityStats();
        verifiers = new address[](count);
        powers = new uint256[](count);

        uint256 filled = 0;
        bool hasMore = count > 0;
        while (hasMore) {
            (address[] memory pageV, uint256[] memory pageP, bool more) =
                vpt.getCommunityVerifiers(filled, ROSTER_PAGE);
            for (uint256 i = 0; i < pageV.length; i++) {
                verifiers[filled + i] = pageV[i];
                powers[filled + i] = pageP[i];
            }
            filled += pageV.length;
            hasMore = more && pageV.length > 0;
        }
    }

    function bannedVerifiers(address verifier) external view returns (bool) {
        return _bannedVerifiers[verifier];
    }

    function bannedTimestamp(address verifier) external view returns (uint64) {
        return _bannedTimestamp[verifier];
    }
}
