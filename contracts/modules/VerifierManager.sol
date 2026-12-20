// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {IVerifierManager} from "contracts/core/interfaces/IVerifierManager.sol";
import {IParamController} from "./interfaces/IParamController.sol";

/// @notice Interface for VerifierElection contract
interface IVerifierElection {
    function getEligibleVerifiers() external view returns (
        address[] memory eligibleVerifiers,
        uint256[] memory eligiblePowers
    );
    function getVerifierStatus(address verifier) external view returns (
        bool isVerifier,
        uint256 power,
        bool isBanned
    );
}

/// @title VerifierManager
/// @notice Manages VPT-based verifier selection and fraud reporting
/// @dev Integrates with VerifierElection and ParamController for community-specific settings
contract VerifierManager is IVerifierManager, AccessManaged {
    /// @notice Core contracts
    IVerifierElection public immutable verifierElection;
    IParamController public immutable paramController;
    uint256 public immutable communityId;
    
    /// @notice Parameter keys for community configuration
    bytes32 public constant USE_VPT_WEIGHTING = keccak256("USE_VPT_WEIGHTING");
    bytes32 public constant MAX_WEIGHT_PER_VERIFIER = keccak256("MAX_WEIGHT_PER_VERIFIER");
    bytes32 public constant VERIFIER_PANEL_SIZE = keccak256("VERIFIER_PANEL_SIZE");
    bytes32 public constant VERIFIER_MIN = keccak256("VERIFIER_MIN");
    
    /// @notice Juror selection tracking
    struct JurorSelection {
        address[] selectedJurors;
        uint256[] selectedPowers;
        uint256 seed;
        uint64 selectedAt;
        bool completed;
    }
    
    /// @dev A selection id is the engagement id for the first jury, or Engagements' APPEAL_SELECTION_BASE + appealId for
    ///      the jury of an appeal. Where this contract says `engagementId` it means a selection id; the name stays so
    ///      that the ABI does not change.
    mapping(uint256 => JurorSelection) public selections; // selection id => selection

    /// @notice What decides a jury, fixed before its random number is requested
    struct FrozenJury {
        address list;        // Contract whose code holds the eligible verifiers
        uint32 panelSize;
        bool weighted;
        uint256 maxWeight;   // Cap of a single weight (0 = no cap)
        uint256[3] excluded; // One bit per position of the list
    }

    /// @notice Longest list of eligible verifiers that can be frozen: what fits in the code of a contract (24,576
    ///         bytes), with 32 bytes per verifier
    uint256 public constant MAX_CANDIDATES = 767;

    mapping(uint256 => FrozenJury) public frozenJuries; // selection id => frozen jury
    /// @dev Hash of a list => contract that stores it. Each distinct list is stored once and shared by its juries
    mapping(bytes32 => address) internal lists;

    error TooManyCandidates(uint256 candidates, uint256 max);
    error ListNotStored();
    
    /// @notice Events
    event JurorsSelected(
        uint256 indexed engagementId,
        uint256 indexed communityId,
        address[] jurors,
        uint256[] powers,
        uint256 seed,
        bool weighted
    );
    event FraudReported(
        uint256 indexed engagementId,
        uint256 indexed communityId,
        address[] offenders,
        string evidenceCID
    );
    
    /// @notice Constructor
    /// @param manager AccessManager authority
    /// @param _verifierElection VerifierElection contract address
    /// @param _paramController ParamController contract address
    constructor(
        address manager,
        address _verifierElection,
        address _paramController,
        uint256 _communityId
    ) AccessManaged(manager) {
        if (manager == address(0)) revert Errors.ZeroAddress();
        if (_verifierElection == address(0)) revert Errors.ZeroAddress();
        if (_paramController == address(0)) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Invalid communityId");
        
        verifierElection = IVerifierElection(_verifierElection);
        paramController = IParamController(_paramController);
        communityId = _communityId;
    }
    
    /// @inheritdoc IVerifierManager
    function freezeJury(uint256 selectionId, uint256 panelSize, address[] calldata excluded)
        external
        restricted
        returns (uint256 candidates)
    {
        if (panelSize == 0) revert Errors.InvalidInput("Panel size cannot be zero");
        FrozenJury storage jury = frozenJuries[selectionId];
        if (jury.list != address(0)) revert Errors.InvalidInput("Jury already frozen");

        (address[] memory verifiers, uint256[] memory powers) = verifierElection.getEligibleVerifiers();
        candidates = verifiers.length;
        if (candidates > MAX_CANDIDATES) revert TooManyCandidates(candidates, MAX_CANDIDATES);

        uint256[3] memory mask;
        uint256 available = candidates;
        for (uint256 i = 0; i < candidates; i++) {
            for (uint256 j = 0; j < excluded.length; j++) {
                if (verifiers[i] == excluded[j]) {
                    mask[i / 256] |= 1 << (i % 256);
                    available--;
                    break;
                }
            }
        }
        if (panelSize > available) revert Errors.InsufficientVerifiers(available, panelSize);

        jury.list = _storeList(verifiers, powers);
        jury.panelSize = uint32(panelSize); // not above MAX_CANDIDATES
        if (paramController.getBool(communityId, USE_VPT_WEIGHTING)) {
            jury.weighted = true;
            jury.maxWeight = paramController.getUint256(communityId, MAX_WEIGHT_PER_VERIFIER);
        }
        for (uint256 i = 0; i < mask.length; i++) {
            if (mask[i] != 0) jury.excluded[i] = mask[i];
        }
    }

    /// @inheritdoc IVerifierManager
    function drawJury(uint256 selectionId, uint256 seed)
        external
        restricted
        returns (address[] memory selectedJurors)
    {
        if (selections[selectionId].completed) {
            revert Errors.InvalidInput("Jurors already selected for engagement");
        }
        FrozenJury storage jury = frozenJuries[selectionId];
        address list = jury.list;
        if (list == address(0)) revert Errors.InvalidInput("Jury not frozen");
        uint256 panelSize = jury.panelSize;
        bool weighted = jury.weighted;

        uint256[] memory candidates = _loadCandidates(list, jury.excluded);
        uint256 entropySeed = _deriveEntropySeed(seed, selectionId);
        uint256[] memory selectedPowers;
        (selectedJurors, selectedPowers) = weighted
            ? _weightedSelection(candidates, panelSize, entropySeed, jury.maxWeight)
            : _uniformSelection(candidates, panelSize, entropySeed);

        selections[selectionId] = JurorSelection({
            selectedJurors: selectedJurors,
            selectedPowers: selectedPowers,
            seed: entropySeed,
            selectedAt: uint64(block.timestamp),
            completed: true
        });

        emit JurorsSelected(selectionId, communityId, selectedJurors, selectedPowers, seed, weighted);
    }

    /// @dev Keeps the list as the code of a contract, with the address and the power of a verifier in each word. It
    ///      costs a third of storage to write, and reading it costs almost the same for one verifier or for hundreds.
    ///      Powers above 2^96 - 1 count as 2^96 - 1.
    function _storeList(address[] memory verifiers, uint256[] memory powers) internal returns (address list) {
        uint256[] memory words = new uint256[](verifiers.length);
        for (uint256 i = 0; i < words.length; i++) {
            uint256 power = powers[i] > type(uint96).max ? type(uint96).max : powers[i];
            words[i] = (uint256(uint160(verifiers[i])) << 96) | power;
        }
        bytes memory data = abi.encodePacked(words);
        bytes32 id = keccak256(data);
        list = lists[id];
        if (list != address(0)) return list;

        // Deploys the bytes after this prefix. The leading zero (STOP) keeps the list from running as code
        data = abi.encodePacked(hex"63", uint32(data.length + 1), hex"80600e6000396000f3", hex"00", data);
        assembly ("memory-safe") {
            list := create(0, add(data, 32), mload(data))
        }
        if (list == address(0)) revert ListNotStored();
        lists[id] = list;
    }

    /// @dev The frozen list without the excluded verifiers, each one packed as in `_storeList`
    function _loadCandidates(address list, uint256[3] storage excluded)
        internal
        view
        returns (uint256[] memory candidates)
    {
        uint256 total = list.code.length / 32; // the leading zero is the remainder
        candidates = new uint256[](total);
        assembly ("memory-safe") {
            extcodecopy(list, add(candidates, 32), 1, mul(total, 32))
        }
        uint256 kept;
        uint256 mask;
        unchecked {
            for (uint256 i = 0; i < total; i++) {
                if (i % 256 == 0) mask = excluded[i / 256];
                if ((mask >> (i % 256)) & 1 == 0) candidates[kept++] = candidates[i];
            }
        }
        assembly ("memory-safe") {
            mstore(candidates, kept)
        }
    }

    /// @notice Report fraud and initiate governance process for banning
    /// @dev This replaces the old bond slashing mechanism
    /// @param engagementId Selection id of the jury where fraud was detected
    /// @param offenders Array of juror addresses that voted incorrectly
    /// @param evidenceCID IPFS hash with fraud evidence
    function reportFraud(
        uint256 engagementId,
        address[] calldata offenders,
        string calldata evidenceCID
    ) external restricted {
        _reportFraud(engagementId, offenders, evidenceCID);
    }

    function _reportFraud(
        uint256 engagementId,
        address[] calldata offenders,
        string calldata evidenceCID
    ) internal {
        if (offenders.length == 0) revert Errors.InvalidInput("No offenders provided");
        if (!selections[engagementId].completed) {
            revert Errors.InvalidInput("No jury selection for engagement");
        }
        
        // Validate offenders were actually selected as jurors
        address[] memory selectedJurors = selections[engagementId].selectedJurors;
        for (uint256 i = 0; i < offenders.length; i++) {
            bool wasSelected = false;
            for (uint256 j = 0; j < selectedJurors.length; j++) {
                if (offenders[i] == selectedJurors[j]) {
                    wasSelected = true;
                    break;
                }
            }
            if (!wasSelected) {
                revert Errors.InvalidInput("Offender was not selected as juror");
            }
        }
        
        emit FraudReported(engagementId, communityId, offenders, evidenceCID);
        
        // NOTE: In the old system, this would slash bonds immediately.
        // In the new VPT system, fraud reports trigger governance proposals
        // to ban verifiers via VerifierElection.banVerifiers()
        // The governance process ensures due process before punishment.
    }
    
    /// @notice Check if address has verifier power for community
    /// @param verifier Address to check
    /// @return True if verifier has power > 0 and is not banned
    function hasVerifierPower(address verifier) external view returns (bool) {
        return _hasVerifierPower(verifier);
    }

    function _hasVerifierPower(address verifier) internal view returns (bool) {
        (bool isVerifier, , bool isBanned) = verifierElection.getVerifierStatus(verifier);
        return isVerifier && !isBanned;
    }
    
    /// @notice Get eligible verifier count for a community
    /// @return Number of eligible verifiers (power > 0, not banned)
    function getEligibleVerifierCount() external view returns (uint256) {
        return _getEligibleVerifierCount();
    }

    function _getEligibleVerifierCount() internal view returns (uint256) {
        (address[] memory eligibleVerifiers, ) = verifierElection.getEligibleVerifiers();
        return eligibleVerifiers.length;
    }
    
    /// @notice Get verifier power amount
    /// @param verifier Address to check
    /// @return power Amount of verifier power tokens
    function getVerifierPower(address verifier) external view returns (uint256 power) {
        return _getVerifierPower(verifier);
    }

    function _getVerifierPower(address verifier) internal view returns (uint256 power) {
        (, power, ) = verifierElection.getVerifierStatus(verifier);
        return power;
    }
    
    /// @notice Get juror selection details
    /// @param engagementId Selection id of the jury
    /// @return selection JurorSelection struct
    function getJurorSelection(uint256 engagementId) external view returns (JurorSelection memory selection) {
        return selections[engagementId];
    }
    
    /// @notice Get the jurors selected for an engagement or an appeal
    /// @param engagementId Selection id of the jury
    /// @return jurors Array of selected juror addresses
    /// @return powers Array of corresponding verifier powers
    function getSelectedJurors(uint256 engagementId) external view returns (
        address[] memory jurors,
        uint256[] memory powers
    ) {
        JurorSelection memory selection = selections[engagementId];
        return (selection.selectedJurors, selection.selectedPowers);
    }


    /// @notice Weighted selection based on VPT amounts
    /// @param candidates Verifiers packed as in `_storeList`
    /// @param maxWeight Cap of a single weight (0 = no cap)
    function _weightedSelection(
        uint256[] memory candidates,
        uint256 panelSize,
        uint256 seed,
        uint256 maxWeight
    ) internal pure returns (address[] memory selected, uint256[] memory selectedPowers) {
        selected = new address[](panelSize);
        selectedPowers = new uint256[](panelSize);
        uint256 total = candidates.length;
        uint256[] memory weights = new uint256[](total);
        uint256 totalWeight = 0;
        if (maxWeight == 0) maxWeight = type(uint256).max;

        // A weight fits in 96 bits and a list in a contract: the sums cannot overflow
        unchecked {
            for (uint256 i = 0; i < total; i++) {
                uint256 weight = uint96(candidates[i]);
                // Cap individual weights at maxWeight
                if (weight > maxWeight) weight = maxWeight;
                if (weight == 0) weight = 1; // Minimum weight
                weights[i] = weight;
                totalWeight += weight;
            }

            // Select without replacement: a selected verifier is left with no weight
            for (uint256 j = 0; j < panelSize; j++) {
                uint256 randomValue = uint256(keccak256(abi.encode(seed, j, "weighted"))) % totalWeight;
                uint256 currentWeight = 0;

                for (uint256 k = 0; k < total; k++) {
                    currentWeight += weights[k];
                    if (randomValue < currentWeight) {
                        (selected[j], selectedPowers[j]) = _unpack(candidates[k]);
                        totalWeight -= weights[k];
                        weights[k] = 0;
                        break;
                    }
                }
            }
        }
    }

    /// @notice Uniform selection (all verifiers have equal probability)
    /// @param candidates Verifiers packed as in `_storeList`; their order changes
    function _uniformSelection(uint256[] memory candidates, uint256 panelSize, uint256 seed)
        internal
        pure
        returns (address[] memory selected, uint256[] memory selectedPowers)
    {
        selected = new address[](panelSize);
        selectedPowers = new uint256[](panelSize);
        uint256 remaining = candidates.length;

        for (uint256 j = 0; j < panelSize; j++) {
            // Select random index from remaining
            uint256 randomIndex = uint256(keccak256(abi.encode(seed, j, "uniform"))) % remaining;
            (selected[j], selectedPowers[j]) = _unpack(candidates[randomIndex]);

            // Remove the selected one by replacing it with the last
            candidates[randomIndex] = candidates[remaining - 1];
            remaining--;
        }
    }

    function _unpack(uint256 candidate) internal pure returns (address verifier, uint256 power) {
        return (address(uint160(candidate >> 96)), uint96(candidate));
    }

    /// @notice Domain-separate the caller-provided seed
    /// @dev The seed is the random number requested after the jury was frozen. Mixing current-block data here would
    ///      let whoever finishes a pending draw choose its result by choosing when to execute it.
    function _deriveEntropySeed(uint256 seed, uint256 engagementId) internal view returns (uint256) {
        return uint256(keccak256(abi.encode(seed, engagementId, communityId, address(this))));
    }

}
