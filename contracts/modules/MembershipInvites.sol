// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Errors} from "../libs/Errors.sol";

interface ICredentialMembership {
    function MEMBER_COURSE() external view returns (bytes32);
    function isMember(address account) external view returns (bool);
    function grantCredential(bytes32 courseId, address applicant) external returns (uint256 tokenId);
}

interface IInviteParams {
    function getUint256(uint256 communityId, bytes32 key) external view returns (uint256);
}

/// @title MembershipInvites
/// @notice Invitation path to community membership: a member invites a wallet, the invitee accepts, and the
///         Community Member credential is issued through CredentialManager. Membership carries no voting power.
/// @dev Holds the CredentialManager approver role. It has no privileged functions of its own: the only gates are
///      "inviter is currently a member", per-inviter pending limits and invite expiry, all community parameters.
contract MembershipInvites {
    bytes32 public constant INVITE_TTL = keccak256("MEMBER_INVITE_TTL");
    bytes32 public constant MAX_PENDING_INVITES = keccak256("MEMBER_MAX_PENDING_INVITES");
    uint256 public constant DEFAULT_INVITE_TTL = 7 days;
    uint256 public constant DEFAULT_MAX_PENDING_INVITES = 5;

    struct Invite {
        address inviter;
        uint64 expiresAt;
    }

    ICredentialMembership public immutable credentials;
    IInviteParams public immutable params;
    uint256 public immutable communityId;

    /// @notice Open invite per invitee (inviter == address(0) when none).
    mapping(address => Invite) public invites;
    /// @notice Open (not yet accepted, cancelled or replaced) invites sent by each member.
    mapping(address => uint256) public pendingInvites;

    event InviteSent(address indexed invitee, address indexed inviter, uint64 expiresAt, uint256 indexed communityId);
    event InviteCancelled(address indexed invitee, address indexed inviter, uint256 indexed communityId);
    event InviteAccepted(address indexed invitee, address indexed inviter, uint256 tokenId, uint256 indexed communityId);

    constructor(address _credentials, address _params, uint256 _communityId) {
        if (_credentials == address(0) || _params == address(0)) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Invalid communityId");
        credentials = ICredentialMembership(_credentials);
        params = IInviteParams(_params);
        communityId = _communityId;
    }

    function invite(address invitee) external {
        if (invitee == address(0)) revert Errors.ZeroAddress();
        if (!credentials.isMember(msg.sender)) revert Errors.NotAuthorized(msg.sender);
        if (credentials.isMember(invitee)) revert Errors.InvalidInput("Already a member");

        Invite memory current = invites[invitee];
        if (current.inviter != address(0)) {
            if (block.timestamp <= current.expiresAt) revert Errors.InvalidInput("Invite already open");
            // An expired invite is replaced; free the previous inviter's slot.
            pendingInvites[current.inviter] -= 1;
        }

        uint256 limit = _param(MAX_PENDING_INVITES, DEFAULT_MAX_PENDING_INVITES);
        if (pendingInvites[msg.sender] >= limit) revert Errors.InvalidInput("Too many pending invites");

        uint64 expiresAt = uint64(block.timestamp + _param(INVITE_TTL, DEFAULT_INVITE_TTL));
        invites[invitee] = Invite({inviter: msg.sender, expiresAt: expiresAt});
        pendingInvites[msg.sender] += 1;

        emit InviteSent(invitee, msg.sender, expiresAt, communityId);
    }

    function cancelInvite(address invitee) external {
        Invite memory current = invites[invitee];
        if (current.inviter == address(0)) revert Errors.InvalidInput("No invite");
        if (current.inviter != msg.sender) revert Errors.NotAuthorized(msg.sender);

        delete invites[invitee];
        pendingInvites[msg.sender] -= 1;
        emit InviteCancelled(invitee, msg.sender, communityId);
    }

    function accept() external returns (uint256 tokenId) {
        Invite memory current = invites[msg.sender];
        if (current.inviter == address(0)) revert Errors.InvalidInput("No invite");
        if (block.timestamp > current.expiresAt) revert Errors.InvalidInput("Invite expired");
        // The invitation is only as good as the inviter's own standing.
        if (!credentials.isMember(current.inviter)) revert Errors.InvalidInput("Inviter is no longer a member");

        delete invites[msg.sender];
        pendingInvites[current.inviter] -= 1;

        tokenId = credentials.grantCredential(credentials.MEMBER_COURSE(), msg.sender);
        emit InviteAccepted(msg.sender, current.inviter, tokenId, communityId);
    }

    function _param(bytes32 key, uint256 fallbackValue) internal view returns (uint256 value) {
        value = params.getUint256(communityId, key);
        if (value == 0) value = fallbackValue;
    }
}
