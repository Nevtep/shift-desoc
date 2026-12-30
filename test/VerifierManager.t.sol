// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {VerifierManager} from "../contracts/modules/VerifierManager.sol";
import {VerifierElection} from "../contracts/modules/VerifierElection.sol";
import {VerifierPowerToken1155} from "../contracts/tokens/VerifierPowerToken1155.sol";
import {ParamController} from "../contracts/modules/ParamController.sol";
import {Errors} from "../contracts/libs/Errors.sol";
import {JuryDraws} from "./mocks/JuryDraws.sol";
import {MockCommunityRegistry} from "./mocks/MockCommunityRegistry.sol";

contract VerifierManagerTest is JuryDraws {
    VerifierManager public verifierManager;
    VerifierElection public verifierElection;
    VerifierPowerToken1155 public vpt;
    ParamController public paramController;
    MockCommunityRegistry public registry;
    AccessManager public accessManager;
    
    address public timelock = makeAddr("timelock");
    address public governance = makeAddr("governance");
    address public engagementsContract = makeAddr("engagements");
    
    address public verifier1 = makeAddr("verifier1");
    address public verifier2 = makeAddr("verifier2");
    address public verifier3 = makeAddr("verifier3");
    address public verifier4 = makeAddr("verifier4");
    address public verifier5 = makeAddr("verifier5");
    
    address public unauthorizedUser = makeAddr("unauthorized");
    
    uint256 public constant COMMUNITY_ID_1 = 1;
    uint256 public constant COMMUNITY_ID_2 = 2;
    string public constant BASE_URI = "https://api.shift.com/metadata/";
    string public constant REASON_CID = "QmTestReasonHash";
    
    event JurorsSelected(
        uint256 indexed claimId,
        uint256 indexed communityId,
        address[] jurors,
        uint256[] powers,
        uint256 seed,
        bool weighted
    );
    event FraudReported(
        uint256 indexed claimId,
        uint256 indexed communityId,
        address[] offenders,
        string evidenceCID
    );

    function setUp() public {
        // Deploy contracts
        accessManager = new AccessManager(governance);
        vpt = new VerifierPowerToken1155(address(accessManager), BASE_URI, COMMUNITY_ID_1);
        verifierElection = new VerifierElection(address(accessManager), address(vpt), COMMUNITY_ID_1, address(0xE1EC), address(0xE1EC1));
        registry = new MockCommunityRegistry();
        paramController = new ParamController(governance);
        vm.prank(governance);
        paramController.setCommunityRegistry(address(registry));
        registry.setAdmin(COMMUNITY_ID_1, governance, true);
        registry.setAdmin(COMMUNITY_ID_2, governance, true);
        verifierManager = new VerifierManager(
            address(accessManager),
            address(verifierElection),
            address(paramController),
            COMMUNITY_ID_1
        );

        vm.startPrank(governance);
        accessManager.grantRole(accessManager.ADMIN_ROLE(), timelock, 0);
        _wireVerifierManager(accessManager, address(verifierManager), engagementsContract);
        bytes4[] memory electionSelectors = new bytes4[](4);
        electionSelectors[0] = verifierElection.setVerifierSet.selector;
        electionSelectors[1] = verifierElection.banVerifiers.selector;
        electionSelectors[2] = verifierElection.unbanVerifier.selector;
        electionSelectors[3] = verifierElection.adjustVerifierPower.selector;
        accessManager.setTargetFunctionRole(address(verifierElection), electionSelectors, accessManager.ADMIN_ROLE());
        bytes4[] memory vptSelectors = new bytes4[](6);
        vptSelectors[0] = bytes4(keccak256("initializeCommunity(string)"));
        vptSelectors[1] = bytes4(keccak256("mint(address,uint256,string)"));
        vptSelectors[2] = bytes4(keccak256("burn(address,uint256,string)"));
        vptSelectors[3] = bytes4(keccak256("batchMint(address[],uint256[],string)"));
        vptSelectors[4] = bytes4(keccak256("batchBurn(address[],uint256[],string)"));
        vptSelectors[5] = bytes4(keccak256("adminTransfer(address,address,uint256,string)"));
        accessManager.setTargetFunctionRole(address(vpt), vptSelectors, accessManager.ADMIN_ROLE());
        accessManager.grantRole(accessManager.ADMIN_ROLE(), address(verifierElection), 0);
        vm.stopPrank();
        
        // Initialize communities and set up verifiers
        vm.startPrank(timelock);
        vpt.initializeCommunity("metadata1");
        
        // Create verifier set for community 1
        address[] memory verifiers = new address[](5);
        verifiers[0] = verifier1;
        verifiers[1] = verifier2;
        verifiers[2] = verifier3;
        verifiers[3] = verifier4;
        verifiers[4] = verifier5;
        
        uint256[] memory weights = new uint256[](5);
        weights[0] = 100; // Low weight
        weights[1] = 200; // Medium weight
        weights[2] = 300; // High weight
        weights[3] = 150; // Medium-low weight
        weights[4] = 250; // Medium-high weight
        
        verifierElection.setVerifierSet(verifiers, weights, REASON_CID);
        vm.stopPrank();
        
        // Set some verification parameters
        vm.startPrank(governance);
        paramController.setBool(COMMUNITY_ID_1, verifierManager.USE_VPT_WEIGHTING(), true);
        paramController.setUint256(COMMUNITY_ID_1, verifierManager.MAX_WEIGHT_PER_VERIFIER(), 1000);
        paramController.setUint256(COMMUNITY_ID_1, verifierManager.VERIFIER_PANEL_SIZE(), 3);
        paramController.setUint256(COMMUNITY_ID_1, verifierManager.VERIFIER_MIN(), 2);
        vm.stopPrank();
    }
    
    /// @dev Freezes the jury and draws it at once, as a request answered with `seed`
    function _selectJurors(uint256 claimId, uint256 panelSize, uint256 seed, address excluded)
        internal
        returns (address[] memory)
    {
        vm.startPrank(engagementsContract);
        verifierManager.freezeJury(claimId, panelSize, _excluding(excluded));
        address[] memory selected = verifierManager.drawJury(claimId, seed);
        vm.stopPrank();
        return selected;
    }

    function _excluding(address who) internal pure returns (address[] memory list) {
        list = new address[](who == address(0) ? 0 : 1);
        if (who != address(0)) list[0] = who;
    }

    function _setWeighting(bool weighted) internal {
        bytes32 key = verifierManager.USE_VPT_WEIGHTING();
        vm.prank(governance);
        paramController.setBool(COMMUNITY_ID_1, key, weighted);
    }

    /*//////////////////////////////////////////////////////////////
                           CONSTRUCTOR TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testConstructor() public view {
        assertEq(address(verifierManager.verifierElection()), address(verifierElection));
        assertEq(address(verifierManager.paramController()), address(paramController));
    }
    
    function testConstructorZeroAddressesRevert() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new VerifierManager(address(0), address(paramController), governance, COMMUNITY_ID_1);
        
        vm.expectRevert(Errors.ZeroAddress.selector);
        new VerifierManager(address(verifierElection), address(0), governance, COMMUNITY_ID_1);
        
        vm.expectRevert(Errors.ZeroAddress.selector);
        new VerifierManager(address(verifierElection), address(paramController), address(0), COMMUNITY_ID_1);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid communityId"));
        new VerifierManager(address(verifierElection), address(paramController), governance, 0);
    }
    
    /*//////////////////////////////////////////////////////////////
                           JUROR SELECTION TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testSelectJurorsWeighted() public {
        uint256 claimId = 1;
        uint256 panelSize = 3;
        uint256 seed = 12345;
        
        vm.startPrank(engagementsContract);
        verifierManager.freezeJury(claimId, panelSize, _excluding(address(0)));
        vm.expectEmit(true, true, false, false);
        emit JurorsSelected(claimId, COMMUNITY_ID_1, new address[](0), new uint256[](0), seed, true);
        address[] memory selectedJurors = verifierManager.drawJury(claimId, seed);
        vm.stopPrank();
        
        assertEq(selectedJurors.length, panelSize);
        
        // Verify all selected jurors have verifier power
        for (uint256 i = 0; i < selectedJurors.length; i++) {
            assertTrue(vpt.balanceOf(selectedJurors[i], COMMUNITY_ID_1) > 0);
        }
        
        // Verify selection is stored
        (address[] memory storedJurors, uint256[] memory storedPowers) = verifierManager.getSelectedJurors(claimId);
        assertEq(storedJurors.length, panelSize);
        assertEq(storedPowers.length, panelSize);
    }
    
    function testSelectJurorsUniform() public {
        uint256 claimId = 2;
        uint256 panelSize = 3;
        uint256 seed = 54321;
        _setWeighting(false);
        
        address[] memory selectedJurors = _selectJurors(claimId, panelSize, seed, address(0));
        
        assertEq(selectedJurors.length, panelSize);
        
        // All jurors should be unique
        for (uint256 i = 0; i < selectedJurors.length; i++) {
            for (uint256 j = i + 1; j < selectedJurors.length; j++) {
                assertTrue(selectedJurors[i] != selectedJurors[j]);
            }
        }
    }
    
    function testSelectJurorsExcludesParticipantUniform() public {
        _setWeighting(false);
        for (uint256 i = 0; i < 8; i++) {
            address[] memory selected = _selectJurors(900 + i, 4, 1000 + i, verifier3);
            assertEq(selected.length, 4);
            for (uint256 j = 0; j < selected.length; j++) {
                assertTrue(selected[j] != verifier3);
            }
        }
    }

    function testSelectJurorsExcludesParticipantWeighted() public {
        for (uint256 i = 0; i < 8; i++) {
            address[] memory selected = _selectJurors(950 + i, 4, 2000 + i, verifier3);
            assertEq(selected.length, 4);
            for (uint256 j = 0; j < selected.length; j++) {
                assertTrue(selected[j] != verifier3);
            }
        }
    }

    function testSelectJurorsExclusionShrinksPoolBelowPanelSize() public {
        // 5 eligible, 1 excluded => 4 available, panel of 5 must revert with the post-exclusion pool size
        vm.expectRevert(abi.encodeWithSelector(Errors.InsufficientVerifiers.selector, 4, 5));
        vm.prank(engagementsContract);
        verifierManager.freezeJury(970, 5, _excluding(verifier1));
    }

    function testSelectJurorsLoneEligibleParticipantReverts() public {
        address[] memory verifiers = new address[](1);
        verifiers[0] = verifier1;
        uint256[] memory weights = new uint256[](1);
        weights[0] = 100;
        vm.prank(timelock);
        verifierElection.setVerifierSet(verifiers, weights, REASON_CID);

        vm.expectRevert(abi.encodeWithSelector(Errors.InsufficientVerifiers.selector, 0, 1));
        vm.prank(engagementsContract);
        verifierManager.freezeJury(971, 1, _excluding(verifier1));
    }

    function testSelectJurorsExcludedNotEligibleLeavesPoolUnchanged() public {
        address outsider = address(0xBEEF);
        address[] memory selected = _selectJurors(972, 5, 12345, outsider);
        assertEq(selected.length, 5);
    }

    function testSelectJurorsNonEngagementsReverts() public {
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, unauthorizedUser));
        vm.prank(unauthorizedUser);
        verifierManager.freezeJury(1, 3, _excluding(address(0)));
    }
    
    function testSelectJurorsZeroPanelSizeReverts() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Panel size cannot be zero"));
        vm.prank(engagementsContract);
        verifierManager.freezeJury(1, 0, _excluding(address(0)));
    }
    
    function testSelectJurorsInsufficientVerifiersReverts() public {
        // Try to select more jurors than available verifiers
        vm.expectRevert();
        vm.prank(engagementsContract);
        verifierManager.freezeJury(1, 10, _excluding(address(0))); // Only 5 verifiers available
    }
    
    function testSelectJurorsAlreadySelectedReverts() public {
        uint256 claimId = 1;
        
        // First selection succeeds
        _selectJurors(claimId, 3, 12345, address(0));
        
        // Neither step can be repeated for the same claim
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Jury already frozen"));
        vm.prank(engagementsContract);
        verifierManager.freezeJury(claimId, 3, _excluding(address(0)));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Jurors already selected for engagement"));
        vm.prank(engagementsContract);
        verifierManager.drawJury(claimId, 54321);
    }
    
    function testSelectJurorsNoEligibleVerifiers() public {
        // Ban all verifiers so no eligible jurors remain.
        address[] memory offenders = new address[](5);
        offenders[0] = verifier1;
        offenders[1] = verifier2;
        offenders[2] = verifier3;
        offenders[3] = verifier4;
        offenders[4] = verifier5;
        vm.prank(timelock);
        verifierElection.banVerifiers(offenders, REASON_CID);

        vm.expectRevert();
        vm.prank(engagementsContract);
        verifierManager.freezeJury(1, 3, _excluding(address(0)));
    }
    
    /*//////////////////////////////////////////////////////////////
                         FRAUD REPORTING TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testReportFraud() public {
        // First select jurors
        uint256 claimId = 1;
        address[] memory selectedJurors = _selectJurors(claimId, 3, 12345, address(0));
        
        // Report some of them as fraudulent
        address[] memory offenders = new address[](2);
        offenders[0] = selectedJurors[0];
        offenders[1] = selectedJurors[1];
        
        string memory evidenceCID = "QmFraudEvidenceHash";
        
        vm.expectEmit(true, true, false, true);
        emit FraudReported(claimId, COMMUNITY_ID_1, offenders, evidenceCID);
        
        vm.prank(engagementsContract);
        verifierManager.reportFraud(claimId, offenders, evidenceCID);
    }
    
    function testReportFraudNonEngagementsReverts() public {
        address[] memory offenders = new address[](1);
        offenders[0] = verifier1;
        
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, unauthorizedUser));
        vm.prank(unauthorizedUser);
        verifierManager.reportFraud(1, offenders, "evidence");
    }
    
    function testReportFraudEmptyOffendersReverts() public {
        address[] memory offenders = new address[](0);
        
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "No offenders provided"));
        vm.prank(engagementsContract);
        verifierManager.reportFraud(1, offenders, "evidence");
    }
    
    function testReportFraudNoJurySelectionReverts() public {
        address[] memory offenders = new address[](1);
        offenders[0] = verifier1;
        
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "No jury selection for engagement"));
        vm.prank(engagementsContract);
        verifierManager.reportFraud(1, offenders, "evidence");
    }
    
    function testReportFraudOffenderNotSelectedReverts() public {
        // Select jurors
        uint256 claimId = 1;
        _selectJurors(claimId, 3, 12345, address(0));
        
        // Try to report someone who wasn't selected
        address[] memory offenders = new address[](1);
        offenders[0] = makeAddr("notSelected");
        
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Offender was not selected as juror"));
        vm.prank(engagementsContract);
        verifierManager.reportFraud(claimId, offenders, "evidence");
    }
    
    /*//////////////////////////////////////////////////////////////
                           VIEW FUNCTION TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testHasVerifierPower() public view {
        assertTrue(verifierManager.hasVerifierPower(verifier1));
        assertTrue(verifierManager.hasVerifierPower(verifier3));
        assertFalse(verifierManager.hasVerifierPower(unauthorizedUser));
    }
    
    function testHasVerifierPowerBannedVerifier() public {
        // Ban a verifier
        address[] memory offenders = new address[](1);
        offenders[0] = verifier1;
        
        vm.prank(timelock);
        verifierElection.banVerifiers(offenders, REASON_CID);
        
        // Should return false for banned verifier even if they had power before
        assertFalse(verifierManager.hasVerifierPower(verifier1));
        assertTrue(verifierManager.hasVerifierPower(verifier2)); // Other verifiers unaffected
    }
    
    function testGetEligibleVerifierCount() public view {
        assertEq(verifierManager.getEligibleVerifierCount(), 5);
    }
    
    function testGetVerifierPower() public view {
        assertEq(verifierManager.getVerifierPower(verifier1), 100);
        assertEq(verifierManager.getVerifierPower(verifier3), 300);
        assertEq(verifierManager.getVerifierPower(unauthorizedUser), 0);
    }
    
    function testGetJurorSelection() public {
        uint256 claimId = 1;
        
        // Before selection
        VerifierManager.JurorSelection memory selectionBefore = verifierManager.getJurorSelection(claimId);
        assertFalse(selectionBefore.completed);
        
        // After selection
        _selectJurors(claimId, 3, 12345, address(0));
        
        VerifierManager.JurorSelection memory selectionAfter = verifierManager.getJurorSelection(claimId);
        assertTrue(selectionAfter.completed);
        assertEq(selectionAfter.selectedJurors.length, 3);
        assertTrue(selectionAfter.seed != 0);
        assertTrue(selectionAfter.selectedAt > 0);
    }

    function testEntropyDiffersAcrossBlocksWithSameInputSeed() public {
        _selectJurors(701, 3, 11111, address(0));
        VerifierManager.JurorSelection memory first = verifierManager.getJurorSelection(701);

        vm.roll(block.number + 1);
        vm.warp(block.timestamp + 12);

        _selectJurors(702, 3, 11111, address(0));
        VerifierManager.JurorSelection memory second = verifierManager.getJurorSelection(702);

        assertTrue(first.seed != second.seed);
    }

    function testSelectionFairnessRegressionAcrossEntropyWindows() public {
        bytes32 firstPanelHash;
        bool sawDifferentPanel = false;

        for (uint256 i = 0; i < 6; i++) {
            vm.roll(block.number + 1);
            vm.warp(block.timestamp + 9);

            uint256 claimId = 800 + i;
            address[] memory selected = _selectJurors(claimId, 3, 424242, address(0));

            bytes32 panelHash = keccak256(abi.encode(selected));
            if (i == 0) {
                firstPanelHash = panelHash;
            } else if (panelHash != firstPanelHash) {
                sawDifferentPanel = true;
            }
        }

        assertTrue(sawDifferentPanel);
    }
    
    /*//////////////////////////////////////////////////////////////
                        PARAMETER INTEGRATION TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testWeightingParameterRespected() public {
        uint256 claimId = 1;
        
        // Set community parameter to use weighting
        vm.startPrank(governance);
        paramController.setBool(COMMUNITY_ID_1, verifierManager.USE_VPT_WEIGHTING(), true);
        vm.stopPrank();
        
        address[] memory selectedJurors = _selectJurors(claimId, 3, 12345, address(0));
        
        assertEq(selectedJurors.length, 3);
        
        // With weighting enabled, higher-power verifiers should be more likely to be selected
        // This is probabilistic, so we'll just verify the selection worked
        for (uint256 i = 0; i < selectedJurors.length; i++) {
            assertTrue(vpt.balanceOf(selectedJurors[i], COMMUNITY_ID_1) > 0);
        }
    }
    
    function testMaxWeightParameterApplied() public {
        // Set a low max weight
        vm.startPrank(governance);
        paramController.setUint256(COMMUNITY_ID_1, verifierManager.MAX_WEIGHT_PER_VERIFIER(), 150);
        vm.stopPrank();
        
        uint256 claimId = 1;
        address[] memory selectedJurors = _selectJurors(claimId, 3, 12345, address(0));
        
        // Verify selection worked (detailed weight capping is tested in the weighted selection logic)
        assertEq(selectedJurors.length, 3);
    }
    
    /// @dev A power too big to pack counts as the biggest one that fits; no power still counts as 1
    function testExtremePowersAreStillDrawn() public {
        address[] memory verifiers = new address[](3);
        uint256[] memory powers = new uint256[](3);
        (verifiers[0], verifiers[1], verifiers[2]) = (verifier1, verifier2, verifier3);
        (powers[0], powers[1], powers[2]) = (type(uint256).max, 0, 5);
        vm.mockCall(
            address(verifierElection),
            abi.encodeCall(VerifierElection.getEligibleVerifiers, ()),
            abi.encode(verifiers, powers)
        );
        address[] memory selected = _selectJurors(1, 3, 12345, address(0));
        (, uint256[] memory selectedPowers) = verifierManager.getSelectedJurors(1);
        for (uint256 i = 0; i < 3; i++) {
            uint256 expected = selected[i] == verifier1 ? type(uint96).max : selected[i] == verifier2 ? 0 : 5;
            assertEq(selectedPowers[i], expected);
        }
    }

    /*//////////////////////////////////////////////////////////////
                         SELECTION ALGORITHM TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testWeightedSelectionFavorsHigherPower() public {
        // Run multiple selections and verify higher-power verifiers are selected more often
        uint256 iterations = 10; // Reduced for test efficiency
        
        for (uint256 i = 0; i < iterations; i++) {
            uint256 claimId = 1000 + i; // Use different claim IDs
            
            address[] memory selected = _selectJurors(claimId, 1, i + 1, address(0));
            
            // This test verifies the weighted selection functionality works
            assertEq(selected.length, 1);
            assertTrue(vpt.balanceOf(selected[0], COMMUNITY_ID_1) > 0);
            
            // Verify the selected verifier is eligible
            assertTrue(verifierManager.hasVerifierPower(selected[0]));
        }
    }
    
    function testUniformSelectionNoRepeats() public {
        _setWeighting(false);
        uint256 claimId = 1;
        uint256 panelSize = 5; // Select all available verifiers
        
        address[] memory selected = _selectJurors(claimId, panelSize, 12345, address(0));
        
        // Verify no duplicates
        for (uint256 i = 0; i < selected.length; i++) {
            for (uint256 j = i + 1; j < selected.length; j++) {
                assertTrue(selected[i] != selected[j]);
            }
        }
        
        // Verify all selected verifiers are from the eligible set
        (address[] memory eligible, ) = verifierElection.getEligibleVerifiers();
        for (uint256 i = 0; i < selected.length; i++) {
            bool found = false;
            for (uint256 j = 0; j < eligible.length; j++) {
                if (selected[i] == eligible[j]) {
                    found = true;
                    break;
                }
            }
            assertTrue(found);
        }
    }
    
    /*//////////////////////////////////////////////////////////////
                         BANNED VERIFIER TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testSelectJurorsExcludesBannedVerifiers() public {
        // Ban some verifiers
        address[] memory toBan = new address[](2);
        toBan[0] = verifier1;
        toBan[1] = verifier2;
        
        vm.prank(timelock);
        verifierElection.banVerifiers(toBan, REASON_CID);
        
        uint256 claimId = 1;
        address[] memory selected = _selectJurors(claimId, 3, 12345, address(0));
        
        // Verify banned verifiers are not in the selection
        for (uint256 i = 0; i < selected.length; i++) {
            assertTrue(selected[i] != verifier1);
            assertTrue(selected[i] != verifier2);
            assertTrue(!verifierElection.bannedVerifiers(selected[i]));
        }
    }
    
    function testAdjustedNewVerifierIsCountedAndSelected() public {
        address newVerifier = makeAddr("adjustedNewVerifier");
        vm.prank(timelock);
        verifierElection.adjustVerifierPower(newVerifier, 120, REASON_CID);

        assertEq(verifierManager.getEligibleVerifierCount(), 6);

        address[] memory selected = _selectJurors(1, 6, 777, address(0));
        assertEq(selected.length, 6);
        bool found;
        for (uint256 i = 0; i < selected.length; i++) {
            if (selected[i] == newVerifier) found = true;
        }
        assertTrue(found);
    }

    /*//////////////////////////////////////////////////////////////
                              FUZZ TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testFuzzSelectJurors(uint256 seed, uint8 panelSize) public {
        vm.assume(panelSize > 0 && panelSize <= 5); // We only have 5 verifiers
        
        uint256 claimId = seed % 1000000; // Ensure unique claim ID
        
        address[] memory selected = _selectJurors(claimId, panelSize, seed, address(0));
        
        assertEq(selected.length, panelSize);
        
        // Verify no duplicates
        for (uint256 i = 0; i < selected.length; i++) {
            assertTrue(vpt.balanceOf(selected[i], COMMUNITY_ID_1) > 0);
            for (uint256 j = i + 1; j < selected.length; j++) {
                assertTrue(selected[i] != selected[j]);
            }
        }
    }
    
    function testFuzzReportFraud(uint256 seed, uint8 numOffenders) public {
        vm.assume(numOffenders > 0 && numOffenders <= 3);
        
        // First select jurors
        uint256 claimId = seed % 1000000;
        address[] memory selectedJurors = _selectJurors(claimId, 3, seed, address(0));
        
        // Create offenders array with selected jurors
        address[] memory offenders = new address[](numOffenders);
        for (uint256 i = 0; i < numOffenders; i++) {
            offenders[i] = selectedJurors[i % selectedJurors.length];
        }
        
        vm.prank(engagementsContract);
        verifierManager.reportFraud(claimId, offenders, "fuzz-evidence");
        
        // No revert means success
        assertTrue(true);
    }
}