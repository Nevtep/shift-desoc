// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {MembershipTokenERC20Votes} from "contracts/tokens/MembershipTokenERC20Votes.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {MockCapParams} from "test/mocks/MockCapParams.sol";

contract MembershipTokenTest is Test {
    MockCapParams params;
    MembershipTokenERC20Votes token;
    AccessManager accessManager;
    
    address admin = makeAddr("admin");
    address founder = makeAddr("founder");
    address claimsContract = makeAddr("claims");
    address communityFactory = makeAddr("factory");
    address worker1 = makeAddr("worker1");
    address worker2 = makeAddr("worker2");
    address governance = makeAddr("governance");
    
    uint256 constant COMMUNITY_ID = 1;
    string constant TOKEN_NAME = "Test Community Membership";
    string constant TOKEN_SYMBOL = "MEMBER-1";

    function setUp() public {
        accessManager = new AccessManager(admin);
        params = new MockCapParams();
        vm.startPrank(admin, admin);
        // Deploy MembershipToken
        token = new MembershipTokenERC20Votes(
            TOKEN_NAME,
            TOKEN_SYMBOL,
            COMMUNITY_ID,
            address(accessManager),
            address(params)
        );

        bytes4[] memory minterSelectors = new bytes4[](2);
        minterSelectors[0] = token.mint.selector;
        minterSelectors[1] = token.batchMint.selector;
        accessManager.setTargetFunctionRole(address(token), minterSelectors, token.MINTER_ROLE());
        vm.stopPrank();
    }

    function _grantMinter(address minter) internal {
        vm.startPrank(admin, admin);
        accessManager.grantRole(token.MINTER_ROLE(), minter, 0);
        vm.stopPrank();
    }

    function test_Constructor() public view {
        assertEq(token.name(), TOKEN_NAME);
        assertEq(token.symbol(), TOKEN_SYMBOL);
        assertEq(token.communityId(), COMMUNITY_ID);
        assertEq(token.totalSupply(), 0); // No initial minting
        (bool isAdmin,) = accessManager.hasRole(accessManager.ADMIN_ROLE(), admin);
        assertTrue(isAdmin);
    }

    function test_Constructor_ZeroAddress() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new MembershipTokenERC20Votes(TOKEN_NAME, TOKEN_SYMBOL, COMMUNITY_ID, address(0), address(params));
    }

    function test_Constructor_ZeroCommunityId() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Community ID cannot be zero"));
        new MembershipTokenERC20Votes(TOKEN_NAME, TOKEN_SYMBOL, 0, admin, address(params));
    }

    function test_Mint() public {
        _grantMinter(claimsContract);

        vm.startPrank(claimsContract, claimsContract);
        
        uint256 mintAmount = 1000 ether;
        string memory reason = "ValuableAction completion";
        
        vm.expectEmit(true, true, false, true);
        emit MembershipTokenERC20Votes.MembershipTokenMinted(worker1, mintAmount, claimsContract, reason);
        
        token.mint(worker1, mintAmount, reason);
        
        assertEq(token.balanceOf(worker1), mintAmount);
        assertEq(token.totalSupply(), mintAmount);
        
        vm.stopPrank();
    }

    function test_Mint_OnlyMinter() public {
        
        vm.startPrank(worker1, worker1);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, worker1));
        token.mint(worker1, 1000 ether, "test");
        
        vm.stopPrank();
    }

    function test_Mint_ZeroAddress() public {
        _grantMinter(claimsContract);
        
        vm.startPrank(claimsContract, claimsContract);
        
        vm.expectRevert(Errors.ZeroAddress.selector);
        token.mint(address(0), 1000 ether, "test");
        
        vm.stopPrank();
    }

    function test_Mint_ZeroAmount() public {
        _grantMinter(claimsContract);
        
        vm.startPrank(claimsContract, claimsContract);
        
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Amount cannot be zero"));
        token.mint(worker1, 0, "test");
        
        vm.stopPrank();
    }

    function test_Mint_MaxSupplyCap() public {
        _grantMinter(claimsContract);
        
        vm.startPrank(claimsContract, claimsContract);
        
        // Mint up to max supply
        token.mint(worker1, token.MAX_SUPPLY(), "test");
        
        // Try to mint one more token
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Would exceed max supply"));
        token.mint(worker2, 1, "test");
        
        vm.stopPrank();
    }

    function test_BatchMint() public {
        _grantMinter(communityFactory);
        
        vm.startPrank(communityFactory, communityFactory);
        
        address[] memory recipients = new address[](2);
        recipients[0] = worker1;
        recipients[1] = worker2;
        
        uint256[] memory amounts = new uint256[](2);
        amounts[0] = 1000 ether;
        amounts[1] = 500 ether;
        
        string memory reason = "Founder bootstrap";
        
        token.batchMint(recipients, amounts, reason);
        
        assertEq(token.balanceOf(worker1), 1000 ether);
        assertEq(token.balanceOf(worker2), 500 ether);
        assertEq(token.totalSupply(), 1500 ether);
        
        vm.stopPrank();
    }

    function test_BatchMint_ArrayLengthMismatch() public {
        _grantMinter(communityFactory);

        vm.startPrank(communityFactory, communityFactory);
        
        address[] memory recipients = new address[](2);
        recipients[0] = worker1;
        recipients[1] = worker2;
        
        uint256[] memory amounts = new uint256[](1);
        amounts[0] = 1000 ether;
        
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Array length mismatch"));
        token.batchMint(recipients, amounts, "test");
        
        vm.stopPrank();
    }

    function test_BatchMint_EmptyArrays() public {
        _grantMinter(communityFactory);
        
        vm.startPrank(communityFactory, communityFactory);
        
        address[] memory recipients = new address[](0);
        uint256[] memory amounts = new uint256[](0);
        
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Empty arrays"));
        token.batchMint(recipients, amounts, "test");
        
        vm.stopPrank();
    }

    function test_GrantMinterRole() public {
        vm.startPrank(admin, admin);
        accessManager.grantRole(token.MINTER_ROLE(), governance, 0);
        (bool isMinter,) = accessManager.hasRole(token.MINTER_ROLE(), governance);
        assertTrue(isMinter);
        vm.stopPrank();
    }

    function test_RevokeMinterRole() public {
        vm.startPrank(admin, admin);
        accessManager.grantRole(token.MINTER_ROLE(), governance, 0);
        accessManager.revokeRole(token.MINTER_ROLE(), governance);
        (bool stillMinter,) = accessManager.hasRole(token.MINTER_ROLE(), governance);
        assertFalse(stillMinter);
        vm.stopPrank();
    }

    function test_EmergencyBurn() public {
        _grantMinter(claimsContract);
        
        // Mint some tokens first
        vm.prank(claimsContract);
        token.mint(worker1, 1000 ether, "test");
        
        vm.startPrank(admin, admin);
        
        token.emergencyBurn(worker1, 500 ether);
        
        assertEq(token.balanceOf(worker1), 500 ether);
        assertEq(token.totalSupply(), 500 ether);
        
        vm.stopPrank();
    }

    function test_EmergencyBurn_OnlyGovernance() public {
        _grantMinter(claimsContract);
        
        vm.prank(claimsContract);
        token.mint(worker1, 1000 ether, "test");
        
        vm.startPrank(worker1, worker1);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, worker1));
        token.emergencyBurn(worker1, 500 ether);
        
        vm.stopPrank();
    }

    function test_ViewFunctions() public {
        _grantMinter(claimsContract);
        
        // Test remainingSupply
        assertEq(token.remainingSupply(), token.MAX_SUPPLY());
        
        // Mint some tokens
        vm.prank(claimsContract);
        token.mint(worker1, 1000 ether, "test");
        
        assertEq(token.remainingSupply(), token.MAX_SUPPLY() - 1000 ether);
    }

    function test_VotingFunctionality() public {
        _grantMinter(claimsContract);
        
        // Mint tokens to worker
        vm.prank(claimsContract);
        token.mint(worker1, 1000 ether, "test");
        
        // Self-delegate to activate voting power
        vm.prank(worker1);
        token.delegate(worker1);
        
        // Check voting power (should equal balance after delegation)
        assertEq(token.getVotes(worker1), 1000 ether);
        
        // Test delegation to another user
        vm.startPrank(worker1, worker1);
        token.delegate(worker2);
        vm.stopPrank();
        
        // Voting power should transfer to delegate
        assertEq(token.getVotes(worker1), 0);
        assertEq(token.getVotes(worker2), 1000 ether);
    }

    function test_Constants() public view {
        assertEq(token.MAX_SUPPLY(), 100_000_000 ether);
        assertEq(token.MINTER_ROLE(), Roles.MEMBERSHIP_TOKEN_MINTER_ROLE);
        assertEq(token.GOVERNANCE_ROLE(), Roles.MEMBERSHIP_TOKEN_GOVERNANCE_ROLE);
    }

    function test_AuthorityBoundToLocalAccessManager() public view {
        assertEq(address(token.authority()), address(accessManager));
    }

    function test_CommunityIsolationAcrossTokenInstances() public {
        AccessManager secondaryManager = new AccessManager(admin);
        MembershipTokenERC20Votes tokenCommunity2 = new MembershipTokenERC20Votes(
            "Community Two Membership",
            "MEMBER-2",
            2,
            address(secondaryManager),
            address(params)
        );

        vm.startPrank(admin, admin);
        bytes4[] memory minterSelectors = new bytes4[](1);
        minterSelectors[0] = tokenCommunity2.mint.selector;
        secondaryManager.setTargetFunctionRole(address(tokenCommunity2), minterSelectors, tokenCommunity2.MINTER_ROLE());
        vm.stopPrank();

        _grantMinter(claimsContract);

        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, claimsContract));
        vm.prank(claimsContract);
        tokenCommunity2.mint(worker1, 1 ether, "cross-community mint");

        assertEq(token.communityId(), 1);
        assertEq(tokenCommunity2.communityId(), 2);
    }

    /*//////////////////////////////////////////////////////////////
                  SHI-285 T1: explicit delegation tracking
    //////////////////////////////////////////////////////////////*/

    function _mintTo(address to, uint256 amount) internal {
        _grantMinter(claimsContract);
        vm.prank(claimsContract, claimsContract);
        token.mint(to, amount, "test");
    }

    function test_FirstReceiptAutoDelegates() public {
        _mintTo(worker1, 100 ether);
        assertEq(token.delegates(worker1), worker1);
        assertEq(token.getVotes(worker1), 100 ether);
    }

    function test_ZeroValueTransferDoesNotRedelegateUndelegatedHolder() public {
        _mintTo(worker1, 100 ether);
        vm.prank(worker1);
        token.delegate(address(0));
        assertEq(token.delegates(worker1), address(0));

        _mintTo(worker2, 10 ether);
        vm.prank(worker2);
        token.transfer(worker1, 0);
        assertEq(token.delegates(worker1), address(0));
        assertEq(token.getVotes(worker1), 0);
    }

    function test_ZeroValueTransferFromDoesNotRedelegate() public {
        _mintTo(worker1, 100 ether);
        vm.prank(worker1);
        token.delegate(address(0));
        _mintTo(worker2, 10 ether);
        vm.prank(worker2);
        token.approve(address(this), 10 ether);
        token.transferFrom(worker2, worker1, 0);
        assertEq(token.delegates(worker1), address(0));
    }

    function test_RealReceiptAfterExplicitUndelegateDoesNotRedelegate() public {
        _mintTo(worker1, 100 ether);
        vm.prank(worker1);
        token.delegate(address(0));
        _mintTo(worker2, 10 ether);
        vm.prank(worker2);
        token.transfer(worker1, 5 ether);
        assertEq(token.delegates(worker1), address(0));
    }

    function test_ZeroValueTransferToFreshAccountDoesNotDelegate() public {
        _mintTo(worker1, 10 ether);
        vm.prank(worker1);
        token.transfer(worker2, 0);
        assertEq(token.delegates(worker2), address(0));
        // genuine first receipt afterwards still auto-delegates
        vm.prank(worker1);
        token.transfer(worker2, 1 ether);
        assertEq(token.delegates(worker2), worker2);
    }

    /*//////////////////////////////////////////////////////////////
                  SHI-285 T3: holdings cap (33%)
    //////////////////////////////////////////////////////////////*/

    address m1 = makeAddr("m1");
    address m2 = makeAddr("m2");
    address m3 = makeAddr("m3");
    address m4 = makeAddr("m4");
    address m5 = makeAddr("m5");

    function _batch(address[] memory to, uint256[] memory amt) internal {
        _grantMinter(claimsContract);
        vm.prank(claimsContract, claimsContract);
        token.batchMint(to, amt, "founders");
    }

    function _four(uint256 a, uint256 b, uint256 c, uint256 d) internal {
        address[] memory to = new address[](4);
        uint256[] memory amt = new uint256[](4);
        to[0] = m1; to[1] = m2; to[2] = m3; to[3] = m4;
        amt[0] = a; amt[1] = b; amt[2] = c; amt[3] = d;
        _batch(to, amt);
    }

    function test_DustHoldersDoNotActivateTheCap() public {
        _mintTo(m1, 500 ether);
        _mintTo(m2, 500 ether);
        vm.prank(m1);
        token.transfer(m3, 1);
        vm.prank(m2);
        token.transfer(m4, 1);
        // dust does not count as membership: founders keep moving funds freely
        assertEq(token.holderCount(), 2);
        vm.prank(m1);
        token.transfer(m2, 100 ether);
        _mintTo(m1, 10 ether);
    }

    function test_HolderCountsOnlyAtOrAboveMinimumBalance() public {
        _mintTo(m1, 1 ether);
        assertEq(token.holderCount(), 1);
        _mintTo(m2, 1 ether - 1);
        assertEq(token.holderCount(), 1);
        _mintTo(m2, 1); // now exactly the minimum
        assertEq(token.holderCount(), 2);
        vm.prank(m2);
        token.transfer(m3, 1); // drops m2 below the minimum
        assertEq(token.holderCount(), 1);
    }

    function test_ConstructorRejectsParamControllerWithoutCode() public {
        vm.expectRevert(abi.encodeWithSignature("InvalidInput(string)", "ParamController has no code"));
        new MembershipTokenERC20Votes("T", "T", COMMUNITY_ID, address(accessManager), address(0xdead));
    }

    function test_NoCapBelowMinMembers() public {
        _mintTo(m1, 1000 ether);
        _mintTo(m2, 1 ether);
        _mintTo(m3, 1 ether); // 3 holders: 99.8% holder is fine
        assertEq(token.holderCount(), 3);
    }

    function test_FoundersAtTheThresholdAreCheckedAfterWholeBatch() public {
        _four(25 ether, 25 ether, 25 ether, 25 ether);
        assertEq(token.holderCount(), 4);
    }

    function test_BatchBreakingCapRevertsRegardlessOfOrder() public {
        address[] memory to = new address[](4);
        uint256[] memory amt = new uint256[](4);
        to[0] = m1; to[1] = m2; to[2] = m3; to[3] = m4;
        amt[0] = 40 ether; amt[1] = 20 ether; amt[2] = 20 ether; amt[3] = 20 ether;
        _grantMinter(claimsContract);
        vm.prank(claimsContract, claimsContract);
        vm.expectRevert(
            abi.encodeWithSelector(MembershipTokenERC20Votes.HoldingCapExceeded.selector, m1, 40 ether, uint256(33.33 ether))
        );
        token.batchMint(to, amt, "x");
        // same holders reordered also reverts
        to[0] = m4; to[3] = m1; amt[0] = 20 ether; amt[3] = 40 ether;
        vm.prank(claimsContract, claimsContract);
        vm.expectRevert();
        token.batchMint(to, amt, "x");
    }

    function test_MintAboveCapRevertsOnceThresholdReached() public {
        _four(25 ether, 25 ether, 25 ether, 25 ether);
        // m1 -> 25 + 10 = 35 of 110 = 31.8% ok; 25 + 20 = 45/120 = 37.5% reverts
        _mintTo(m1, 10 ether);
        _grantMinter(claimsContract);
        vm.prank(claimsContract, claimsContract);
        vm.expectRevert();
        token.mint(m1, 20 ether, "too much");
    }

    function test_TransferAboveCapReverts() public {
        _four(25 ether, 25 ether, 25 ether, 25 ether);
        vm.prank(m2);
        vm.expectRevert();
        token.transfer(m1, 10 ether); // 35/100
        vm.prank(m2);
        token.transfer(m1, 8 ether); // 33/100 ok
        assertEq(token.balanceOf(m1), 33 ether);
    }

    function test_ExactlyAtCapPasses() public {
        // 4 holders, supply 3000: cap = 3333 bps -> max 999.9
        _four(999 ether, 667 ether, 667 ether, 667 ether);
        assertEq(token.balanceOf(m1), 999 ether);
    }

    function test_OverCapHolderCanSendOutButNotReceive_BurnNeverReverts() public {
        _four(25 ether, 25 ether, 25 ether, 25 ether);
        // burn from others -> m1 passively exceeds cap
        vm.startPrank(admin, admin);
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = token.emergencyBurn.selector;
        accessManager.setTargetFunctionRole(address(token), sel, token.GOVERNANCE_ROLE());
        accessManager.grantRole(token.GOVERNANCE_ROLE(), governance, 0);
        vm.stopPrank();
        vm.startPrank(governance, governance);
        token.emergencyBurn(m2, 24 ether);
        token.emergencyBurn(m3, 24 ether);
        vm.stopPrank();
        // supply 52; m1 holds 25 = 48%: passive overshoot tolerated
        assertEq(token.balanceOf(m1), 25 ether);
        vm.prank(m4);
        vm.expectRevert();
        token.transfer(m1, 1 ether); // cannot receive more
        vm.prank(m1);
        token.transfer(m2, 5 ether); // can send out
        assertEq(token.balanceOf(m1), 20 ether);
    }

    function test_SelfTransferAndZeroValueAreInertForCap() public {
        _four(25 ether, 25 ether, 25 ether, 25 ether);
        vm.prank(m1);
        token.transfer(m1, 5 ether);
        vm.prank(m1);
        token.transfer(m2, 0);
        assertEq(token.balanceOf(m1), 25 ether);
    }

    function test_CapPolicyReadFromParamControllerWithFailSafeDefaults() public {
        // uninitialized params -> defaults 3333 / 4 still enforced
        _four(25 ether, 25 ether, 25 ether, 25 ether);
        vm.prank(m2);
        vm.expectRevert();
        token.transfer(m1, 10 ether);

        // governance relaxes the cap to 49.99%
        params.setUint(COMMUNITY_ID, keccak256("MAX_VOTING_SHARE_BPS"), 4999);
        vm.prank(m2);
        token.transfer(m1, 10 ether);
        assertEq(token.balanceOf(m1), 35 ether);

        // and raises the member threshold so the cap stops applying
        params.setUint(COMMUNITY_ID, keccak256("MAX_VOTING_SHARE_BPS"), 3333);
        params.setUint(COMMUNITY_ID, keccak256("CAP_MIN_MEMBERS"), 5);
        _mintTo(m1, 100 ether);
        assertEq(token.balanceOf(m1), 135 ether);
    }

    function test_HolderCountStaysConsistent() public {
        _four(25 ether, 25 ether, 25 ether, 25 ether);
        assertEq(token.holderCount(), 4);
        vm.prank(m1);
        token.transfer(m5, 25 ether); // m1 -> 0, m5 0 -> 25
        assertEq(token.holderCount(), 4);
        assertEq(token.balanceOf(m1), 0);
    }

    function test_ConsolidatingBelowThresholdIsStillCapped() public {
        _four(25 ether, 25 ether, 25 ether, 25 ether);
        // m2 sends everything to m3: holder count drops to 3 but the pre-transfer count was 4
        vm.prank(m2);
        vm.expectRevert();
        token.transfer(m3, 25 ether);
        assertEq(token.holderCount(), 4);
    }

    function testFuzz_HolderCountMatchesNonZeroBalances(uint8[12] memory ops) public {
        address[4] memory who = [m1, m2, m3, m4];
        // 5 holders so the 33% cap never forces failures on the starting mint
        _mintTo(m1, 100 ether);
        _mintTo(m2, 100 ether);
        _mintTo(m3, 100 ether);
        _mintTo(m4, 100 ether);
        for (uint256 i; i < ops.length; i++) {
            address from = who[ops[i] % 4];
            address to = who[(ops[i] / 4) % 4];
            uint256 amt = (uint256(ops[i]) % 7) * 10 ether;
            vm.prank(from);
            try token.transfer(to, amt) {} catch {}
        }
        uint256 positive;
        for (uint256 i; i < 4; i++) if (token.balanceOf(who[i]) > 0) positive++;
        assertEq(token.holderCount(), positive);
    }
}
