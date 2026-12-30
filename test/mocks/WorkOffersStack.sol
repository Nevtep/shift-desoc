// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {WorkOffers} from "contracts/modules/WorkOffers.sol";
import {Engagements} from "contracts/modules/Engagements.sol";
import {VerifierManager} from "contracts/modules/VerifierManager.sol";
import {VerifierElection} from "contracts/modules/VerifierElection.sol";
import {VerifierPowerToken1155} from "contracts/tokens/VerifierPowerToken1155.sol";
import {MembershipTokenERC20Votes} from "contracts/tokens/MembershipTokenERC20Votes.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {CredentialManager} from "contracts/modules/CredentialManager.sol";
import {SBTPermissions} from "contracts/modules/SBTPermissions.sol";
import {TreasuryAdapter} from "contracts/modules/TreasuryAdapter.sol";
import {ISBTPermissions} from "contracts/modules/interfaces/ISBTPermissions.sol";
import {ICommunityRegistry} from "contracts/modules/interfaces/ICommunityRegistry.sol";
import {Types} from "contracts/libs/Types.sol";
import {MockCommunityRegistry} from "test/mocks/MockCommunityRegistry.sol";
import {JuryDraws} from "test/mocks/JuryDraws.sol";
import {MockArbitrator} from "test/mocks/MockArbitrator.sol";
import {PlainToken} from "test/mocks/WorkOffersTokens.sol";

/// @dev WorkOffers over the real modules. The test contract is the AccessManager admin (the community authority);
///      only the module lookup and the arbitrator are mocks
abstract contract WorkOffersStack is JuryDraws {
    uint256 internal constant COMMUNITY_ID = 1;
    uint256 internal constant AMOUNT = 500e6;
    uint32 internal constant DELIVERY = 10 days;
    uint32 internal constant VERIFY_WINDOW = 2 days;
    bytes32 internal constant COORDINATOR = bytes32("role:coordinator");

    AccessManager internal am;
    MockCommunityRegistry internal registry;
    ParamController internal params;
    ValuableActionRegistry internal actions;
    ValuableActionSBT internal sbt;
    Engagements internal engagements;
    VerifierManager internal verifierManager;
    CredentialManager internal credentials;
    SBTPermissions internal permissions;
    TreasuryAdapter internal adapter;
    MockArbitrator internal arbitrator;
    WorkOffers internal offers;
    PlainToken internal usdc;
    PlainToken internal dai;

    address internal treasury = makeAddr("treasury");
    address internal funder = makeAddr("funder"); // a member
    address internal worker = makeAddr("worker"); // a member
    address internal worker2 = makeAddr("worker2"); // a member
    address internal outsider = makeAddr("outsider");
    address internal coordinator = makeAddr("coordinator"); // holds the position
    uint256 internal positionId;

    uint256 internal actionId;
    uint256 internal otherActionId;

    function _deploy() internal {
        am = new AccessManager(address(this));
        registry = new MockCommunityRegistry();
        registry.setAdmin(COMMUNITY_ID, address(this), true);
        params = new ParamController(address(this));
        params.setCommunityRegistry(address(registry));
        actions = new ValuableActionRegistry(address(am), address(registry), address(this), COMMUNITY_ID);
        sbt = new ValuableActionSBT(address(am), COMMUNITY_ID);
        credentials = new CredentialManager(address(am), address(actions), address(sbt), COMMUNITY_ID);
        permissions = new SBTPermissions(address(am), COMMUNITY_ID, address(sbt));
        adapter = new TreasuryAdapter(address(am), address(registry), COMMUNITY_ID);
        _deployVerification();

        ICommunityRegistry.ModuleAddresses memory m;
        m.timelock = address(this);
        m.governor = address(this);
        m.valuableActionRegistry = address(actions);
        m.engagementsManager = address(engagements);
        m.credentialManager = address(credentials);
        m.treasuryVault = treasury;
        m.treasuryAdapter = address(adapter);
        m.paramController = address(params);
        registry.setCommunityModules(COMMUNITY_ID, m);

        // Modules call each other as admins here: role wiring is the deploy's concern
        am.grantRole(0, address(engagements), 0);
        am.grantRole(0, address(actions), 0);
        am.grantRole(0, address(credentials), 0);
        actions.setValuableActionSBT(address(sbt));
        actions.setIssuanceModule(address(credentials), true);
        actionId = _action("a");
        otherActionId = _action("b");

        credentials.defineCourse(credentials.MEMBER_COURSE(), address(this), true);
        _join(funder);
        _join(worker);
        _join(worker2);

        offers = new WorkOffers(address(am), COMMUNITY_ID, address(permissions), address(registry));
        arbitrator = new MockArbitrator();
        offers.setArbitrator(address(arbitrator), hex"c0de");
        positionId = sbt.mintPosition(coordinator, COORDINATOR, 1, "");
        bytes4[] memory s = new bytes4[](5);
        s[0] = offers.chooseWorker.selector;
        s[1] = offers.cancel.selector;
        s[2] = offers.accept.selector;
        s[3] = offers.object.selector;
        s[4] = offers.submitEvidence.selector;
        permissions.setRequirements(address(offers), s, ISBTPermissions.RequirementKind.POSITION, COORDINATOR);

        usdc = new PlainToken();
        dai = new PlainToken();
        _fund(usdc);
        _fund(dai);
    }

    function _deployVerification() private {
        VerifierPowerToken1155 vpt = new VerifierPowerToken1155(address(am), "uri", COMMUNITY_ID);
        VerifierElection election =
            new VerifierElection(address(am), address(vpt), COMMUNITY_ID, address(params), address(registry));
        verifierManager = new VerifierManager(address(am), address(election), address(params), COMMUNITY_ID);
        engagements = _newEngagements();
        _wireVerifierManager(am, address(verifierManager), address(engagements));
        _wireJuryRandomness(am, engagements);
        am.grantRole(0, address(election), 0);
        vpt.initializeCommunity("metadata");
        address[] memory jurors = new address[](7);
        uint256[] memory weights = new uint256[](7);
        for (uint256 i; i < 7; ++i) {
            jurors[i] = address(uint160(0x70000 + i));
            weights[i] = 100;
        }
        election.setVerifierSet(jurors, weights, "reason");
    }

    function _newEngagements() internal returns (Engagements e) {
        MembershipTokenERC20Votes token =
            new MembershipTokenERC20Votes("Member", "MBR", COMMUNITY_ID, address(am), address(params));
        e = new Engagements(
            address(am), address(actions), address(verifierManager), address(sbt), address(token), COMMUNITY_ID
        );
    }

    function _action(bytes32 ref) internal returns (uint256 id) {
        Types.ValuableAction memory a;
        a.membershipTokenReward = 1;
        a.category = Types.ActionCategory.ENGAGEMENT_ONE_SHOT;
        a.verifierPolicy = Types.VerifierPolicy.JURY;
        a.jurorsMin = 2;
        a.panelSize = 3;
        a.verifyWindow = VERIFY_WINDOW;
        a.cooldownPeriod = 1;
        a.maxConcurrent = 1000;
        a.evidenceSpecCID = "spec";
        id = actions.proposeValuableActionByAuthority(a, ref);
        actions.activateFromGovernance(id, ref);
    }

    function _join(address who) internal {
        credentials.grantCredential(credentials.MEMBER_COURSE(), who);
    }

    /// @dev Allows a currency and gives it to whoever publishes
    function _fund(PlainToken token) internal {
        adapter.setTokenAllowed(address(token), true);
        address[2] memory payers = [treasury, funder];
        for (uint256 i; i < 2; ++i) {
            token.mint(payers[i], 1_000_000e6);
            vm.prank(payers[i]);
            token.approve(address(offers), type(uint256).max);
        }
    }

    function _publish(address by, PlainToken token, address chosen) internal returns (uint256) {
        vm.prank(by);
        return offers.publish(actionId, address(token), AMOUNT, DELIVERY, chosen, "ipfs://task");
    }

    function _take(address who, uint256 offerId) internal {
        vm.prank(who);
        offers.take(offerId);
    }

    function _submit(address who) internal returns (uint256) {
        vm.prank(who);
        return engagements.submit(actionId, "ipfs://work");
    }

    function _deliver(address who, uint256 offerId) internal returns (uint256 engagementId) {
        engagementId = _submit(who);
        vm.prank(who);
        offers.deliver(offerId, engagementId);
    }

    function _draw(uint256 engagementId) internal {
        _answerJury(engagementId);
    }

    /// @dev The real jury votes until the engagement is resolved
    function _judge(uint256 engagementId, bool approve) internal {
        _draw(engagementId);
        address[] memory jurors = engagements.getEngagementJurors(engagementId);
        for (uint256 i; i < 2; ++i) {
            vm.prank(jurors[i]);
            engagements.verify(engagementId, approve);
        }
    }

    function _later(uint256 time) internal {
        vm.warp(vm.getBlockTimestamp() + time);
    }

    function _offer(uint256 offerId) internal view returns (WorkOffers.Offer memory) {
        return offers.getOffer(offerId);
    }

    function _status(uint256 offerId) internal view returns (WorkOffers.Status) {
        return offers.getOffer(offerId).status;
    }

    function _modules() internal view returns (ICommunityRegistry.ModuleAddresses memory) {
        return registry.getCommunityModules(COMMUNITY_ID);
    }
}
