// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {CohortRegistry} from "contracts/modules/CohortRegistry.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {IValuableActionSBT} from "contracts/core/interfaces/IValuableActionSBT.sol";
import {CohortWiring} from "test/mocks/CohortWiring.sol";

contract MockERC20Dec is ERC20 {
    uint8 private immutable _dec;

    constructor(uint8 dec_) ERC20("Mock", "MOCK") {
        _dec = dec_;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev ParamController stand-in: investor cap, work share and max active cohorts
contract MockPolicyParams {
    uint16 public investorShareCapBps;
    uint16 public workShareBps;
    uint256 public maxActiveCohorts;

    function setRevenuePolicy(uint256, uint16 cap, uint16 work) external {
        investorShareCapBps = cap;
        workShareBps = work;
    }

    function getRevenuePolicy(uint256) external view returns (uint16, uint16) {
        return (investorShareCapBps, workShareBps);
    }

    function setCohortParams(uint256, uint256 maxActive) external {
        maxActiveCohorts = maxActive;
    }

    function getCohortParams(uint256) external view returns (uint256) {
        return maxActiveCohorts;
    }
}

/// @dev Minimal SBT: only what the router reads (getTokenData, ownerOf).
contract MockPositionSBT {
    mapping(uint256 => IValuableActionSBT.TokenData) internal _data;
    mapping(uint256 => address) internal _owners;
    uint256 public nextId = 1;

    function mintPosition(address to, uint256 communityId, uint32 points) external returns (uint256 id) {
        id = nextId++;
        _owners[id] = to;
        _data[id].kind = IValuableActionSBT.TokenKind.POSITION;
        _data[id].communityId = communityId;
        _data[id].points = points;
    }

    function mintInvestmentToken(address to, uint256 communityId, uint256 cohortId) external returns (uint256 id) {
        id = nextId++;
        _owners[id] = to;
        _data[id].kind = IValuableActionSBT.TokenKind.INVESTMENT;
        _data[id].communityId = communityId;
        _data[id].cohortId = cohortId;
    }

    function getTokenData(uint256 id) external view returns (IValuableActionSBT.TokenData memory) {
        return _data[id];
    }

    function ownerOf(uint256 id) external view returns (address) {
        return _owners[id];
    }
}

/// @dev Real RevenueRouter + real CohortRegistry wired through a real AccessManager. The test contract is the
///      registry's cohort manager (role 2 and the stored address); the router is its revenue router.
abstract contract RouterFixture is CohortWiring {
    uint256 internal constant COMMUNITY_ID = 1;
    bytes32 internal constant FIXTURE_TERMS = keccak256("terms");

    AccessManager internal am;
    RevenueRouter internal router;
    CohortRegistry internal cohorts;
    MockPolicyParams internal params;
    MockPositionSBT internal sbt;
    MockERC20Dec internal token;

    address internal treasury = address(0xCAFE);
    address internal distributor = address(0xDD);

    function _deployFixture(uint8 tokenDecimals) internal {
        token = new MockERC20Dec(tokenDecimals);
        params = new MockPolicyParams();
        sbt = new MockPositionSBT();
        am = new AccessManager(address(this));
        cohorts = new CohortRegistry(address(am), COMMUNITY_ID);
        router = new RevenueRouter(address(am), address(params), address(cohorts), address(sbt), COMMUNITY_ID, address(token));

        bytes4[] memory adm = new bytes4[](3);
        adm[0] = router.setCommunityTreasury.selector;
        adm[1] = router.setSupportedToken.selector;
        adm[2] = router.setParamController.selector;
        am.setTargetFunctionRole(address(router), adm, am.ADMIN_ROLE());

        bytes4[] memory dist = new bytes4[](1);
        dist[0] = router.routeRevenue.selector;
        am.setTargetFunctionRole(address(router), dist, Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE);

        bytes4[] memory pos = new bytes4[](2);
        pos[0] = router.registerPosition.selector;
        pos[1] = router.unregisterPosition.selector;
        am.setTargetFunctionRole(address(router), pos, Roles.REVENUE_ROUTER_POSITION_MANAGER_ROLE);

        _wireCohortRegistry(am, cohorts, address(this), address(router));
        cohorts.setParamController(address(params));
        params.setRevenuePolicy(COMMUNITY_ID, 10_000, 0);

        am.grantRole(Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE, distributor, 0);
        am.grantRole(Roles.REVENUE_ROUTER_POSITION_MANAGER_ROLE, address(this), 0);

        router.setCommunityTreasury(treasury);
        router.setSupportedToken(address(token), true);

        token.mint(distributor, type(uint128).max);
        vm.prank(distributor);
        token.approve(address(router), type(uint256).max);
    }

    function _route(uint256 amount) internal {
        vm.prank(distributor);
        router.routeRevenue(address(token), amount, 0);
    }

    function _routeProject(uint256 amount, uint256 projectId) internal {
        vm.prank(distributor);
        router.routeRevenue(address(token), amount, projectId);
    }

    /// @dev An open cohort (raising) of `projectId` (0 = general), minimum 1
    function _cohort(uint256 projectId, uint16 shareBps, uint16 roiBps, uint256 target) internal returns (uint256 id) {
        id = cohorts.createCohort(projectId, shareBps, roiBps, target, 1, FIXTURE_TERMS);
    }

    /// @dev Records one investment token for `investor`
    function _invest(uint256 cohortId, address investor, uint256 amount) internal returns (uint256 tokenId) {
        tokenId = sbt.mintInvestmentToken(investor, COMMUNITY_ID, cohortId);
        cohorts.addInvestment(cohortId, investor, amount, tokenId);
    }

    /// @dev Close the round and release `amount` of it (0 = nothing released yet)
    function _close(uint256 cohortId, uint256 amount) internal {
        cohorts.closeRound(cohortId);
        if (amount != 0) cohorts.release(cohortId, amount);
    }

    /// @dev A fully raised, fully released general cohort with one investor
    function _collectingCohort(uint16 shareBps, uint16 roiBps, address investor, uint256 amount)
        internal
        returns (uint256 id, uint256 tokenId)
    {
        id = _cohort(0, shareBps, roiBps, amount);
        tokenId = _invest(id, investor, amount);
        _close(id, amount);
    }
}
