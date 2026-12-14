// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {CommunityToken} from "contracts/tokens/CommunityToken.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {StorefrontFixture} from "test/utils/StorefrontFixture.sol";
import {MockUSDC6, MockParamController} from "test/CommunityToken.t.sol";

contract CommunityTokenHandler is Test {
    CommunityToken public token;
    MockUSDC6 public usdc;
    MockParamController public params;
    address[3] public actors = [address(0xA1), address(0xA2), address(0xA3)];
    address public minter;
    Marketplace public marketplace;
    uint256 public offerId;
    uint256 public constant OFFER_PRICE = 10e6;

    constructor(CommunityToken t, MockUSDC6 u, MockParamController p, address m, Marketplace mk, uint256 oid) {
        token = t;
        usdc = u;
        params = p;
        minter = m;
        marketplace = mk;
        offerId = oid;
    }

    function mint(uint256 actorSeed, uint256 amount) external {
        address a = actors[actorSeed % 3];
        amount = bound(amount, 1, 1_000_000e6);
        usdc.mint(a, amount);
        vm.startPrank(a);
        usdc.approve(address(token), amount);
        token.mint(amount);
        vm.stopPrank();
    }

    function mintTo(uint256 actorSeed, uint256 amount) external {
        address a = actors[actorSeed % 3];
        amount = bound(amount, 1, 1_000_000e6);
        usdc.mint(minter, amount);
        vm.startPrank(minter);
        usdc.approve(address(token), amount);
        token.mintTo(a, amount);
        vm.stopPrank();
    }

    function redeem(uint256 actorSeed, uint256 amount) external {
        address a = actors[actorSeed % 3];
        uint256 bal = token.balanceOf(a);
        if (bal == 0) return;
        amount = bound(amount, 1, bal);
        vm.prank(a);
        token.redeem(amount);
    }

    /// @dev SHI-291: the outsider mint+pay path must keep the reserve covered
    function buyWithBacking(uint256 actorSeed) external {
        address a = actors[actorSeed % 3];
        usdc.mint(a, OFFER_PRICE);
        vm.startPrank(a);
        usdc.approve(address(marketplace), OFFER_PRICE);
        marketplace.purchaseWithBacking(offerId, "", OFFER_PRICE);
        vm.stopPrank();
    }

    function donate(uint256 amount) external {
        amount = bound(amount, 1, 1_000_000e6);
        usdc.mint(address(token), amount);
    }

    function setFee(uint256 bps) external {
        params.setUint256(token.communityId(), params.FEE_ON_WITHDRAW(), bound(bps, 0, 2000));
    }

    function setTreasury(address t) external {
        if (t == address(0)) return;
        vm.prank(address(0x1001));
        token.setTreasury(t);
    }
}

contract CommunityTokenInvariantTest is StdInvariant, StorefrontFixture {
    CommunityToken token;
    MockUSDC6 usdc;
    CommunityTokenHandler handler;

    function setUp() public {
        address admin = address(0x1001);
        address minter = address(0x1002);
        usdc = new MockUSDC6();
        MockParamController params = new MockParamController();
        AccessManager am = new AccessManager(admin);
        token = new CommunityToken(
            address(usdc), 1, "T", "T", address(0x1003), type(uint128).max, address(params), address(am)
        );
        bytes4[] memory mt = new bytes4[](1);
        mt[0] = token.mintTo.selector;
        bytes4[] memory gov = new bytes4[](1);
        gov[0] = token.setTreasury.selector;
        vm.startPrank(admin);
        am.setTargetFunctionRole(address(token), mt, Roles.COMMUNITY_TOKEN_MINTER_ROLE);
        am.setTargetFunctionRole(address(token), gov, am.ADMIN_ROLE());
        am.grantRole(Roles.COMMUNITY_TOKEN_MINTER_ROLE, minter, 0);
        vm.stopPrank();
        Marketplace market = new Marketplace(address(am), address(0), address(0), 1);
        vm.startPrank(admin);
        _wireRouter(am, market, address(token), 1);
        market.setCommunityActive(true);
        uint256 offerId =
            market.createOffer(Marketplace.OfferKind.GENERIC, address(0), 0, 10e6, 0, address(0x0A0A), "ipfs://o");
        vm.stopPrank();
        handler = new CommunityTokenHandler(token, usdc, params, minter, market, offerId);
        targetContract(address(handler));
    }

    /// @dev Reserve invariant: the token always holds at least as much backing as it has issued.
    function invariant_reserveCoversSupply() public view {
        assertGe(usdc.balanceOf(address(token)), token.totalSupply());
    }
}
