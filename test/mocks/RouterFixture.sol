// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {CohortRegistry} from "contracts/modules/CohortRegistry.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {IValuableActionSBT} from "contracts/core/interfaces/IValuableActionSBT.sol";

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

contract MockPolicyParams {
    uint16 public minTreasuryBps;
    uint16 public minPositionsBps;
    uint8 public spilloverTarget;
    uint16 public splitBps;

    function setRevenuePolicy(uint256, uint16 t, uint16 p, uint8 target, uint16 split) external {
        minTreasuryBps = t;
        minPositionsBps = p;
        spilloverTarget = target;
        splitBps = split;
    }

    uint256 public maxActiveCohorts;
    uint8 public priorityScheme;

    function setCohortParams(uint256, uint256 maxActive, uint8 scheme) external {
        maxActiveCohorts = maxActive;
        priorityScheme = scheme;
    }

    function getCohortParams(uint256) external view returns (uint256, uint8) {
        return (maxActiveCohorts, priorityScheme);
    }

    function getRevenuePolicy(uint256) external view returns (uint16, uint16, uint8, uint16) {
        return (minTreasuryBps, minPositionsBps, spilloverTarget, splitBps);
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

/// @dev Real RevenueRouter + real CohortRegistry wired through a real AccessManager.
abstract contract RouterFixture is Test {
    uint256 internal constant COMMUNITY_ID = 1;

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
        router = new RevenueRouter(address(am), address(params), address(cohorts), address(sbt), COMMUNITY_ID);

        bytes4[] memory adm = new bytes4[](4);
        adm[0] = router.setCommunityTreasury.selector;
        adm[1] = router.setSupportedToken.selector;
        adm[2] = router.setParamController.selector;
        adm[3] = router.setCohortRegistry.selector;
        am.setTargetFunctionRole(address(router), adm, am.ADMIN_ROLE());

        bytes4[] memory dist = new bytes4[](2);
        dist[0] = bytes4(keccak256("routeRevenue(address,uint256)"));
        dist[1] = bytes4(keccak256("routeRevenue(address,uint256,uint256)"));
        am.setTargetFunctionRole(address(router), dist, Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE);

        bytes4[] memory pos = new bytes4[](2);
        pos[0] = router.registerPosition.selector;
        pos[1] = router.unregisterPosition.selector;
        am.setTargetFunctionRole(address(router), pos, Roles.REVENUE_ROUTER_POSITION_MANAGER_ROLE);

        bytes4[] memory cadm = new bytes4[](3);
        cadm[0] = cohorts.createCohort.selector;
        cadm[1] = cohorts.setCohortActive.selector;
        cadm[2] = cohorts.setParamController.selector;
        am.setTargetFunctionRole(address(cohorts), cadm, am.ADMIN_ROLE());
        bytes4[] memory crec = new bytes4[](1);
        crec[0] = cohorts.addInvestment.selector;
        am.setTargetFunctionRole(address(cohorts), crec, Roles.COHORT_INVESTMENT_RECORDER_ROLE);
        bytes4[] memory crt = new bytes4[](1);
        crt[0] = cohorts.markRecovered.selector;
        am.setTargetFunctionRole(address(cohorts), crt, Roles.COHORT_REVENUE_ROUTER_ROLE);

        am.grantRole(Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE, distributor, 0);
        am.grantRole(Roles.REVENUE_ROUTER_POSITION_MANAGER_ROLE, address(this), 0);
        am.grantRole(Roles.COHORT_INVESTMENT_RECORDER_ROLE, address(this), 0);
        am.grantRole(Roles.COHORT_REVENUE_ROUTER_ROLE, address(router), 0);

        router.setCommunityTreasury(treasury);
        router.setSupportedToken(address(token), true);

        token.mint(distributor, type(uint128).max);
        vm.prank(distributor);
        token.approve(address(router), type(uint256).max);
    }

    function _route(uint256 amount) internal {
        vm.prank(distributor);
        router.routeRevenue(address(token), amount);
    }

    function _routeTagged(uint256 amount, uint256 tag) internal {
        vm.prank(distributor);
        router.routeRevenue(address(token), amount, tag);
    }

    /// @dev Creates an active cohort and records one investment token for `investor`.
    function _cohort(uint16 roiBps, uint32 prio) internal returns (uint256 id) {
        id = cohorts.createCohort(roiBps, prio, keccak256("terms"), 0, 0, true);
    }

    function _invest(uint256 cohortId, address investor, uint256 amount) internal returns (uint256 tokenId) {
        tokenId = sbt.mintInvestmentToken(investor, COMMUNITY_ID, cohortId);
        cohorts.addInvestment(cohortId, investor, amount, tokenId);
    }
}
