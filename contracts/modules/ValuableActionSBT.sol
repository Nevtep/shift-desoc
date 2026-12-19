// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ERC721URIStorage} from "@openzeppelin/contracts/token/ERC721/extensions/ERC721URIStorage.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {Errors} from "../libs/Errors.sol";
import {Types} from "../libs/Types.sol";
import {Roles} from "../libs/Roles.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {IValuableActionAddOn} from "../core/interfaces/IValuableActionAddOn.sol";
import {IValuableActionSBT} from "../core/interfaces/IValuableActionSBT.sol";

/// @title ValuableActionSBT
/// @notice Single typed soulbound SBT for work, role, credential, position, and investment records
contract ValuableActionSBT is ERC721URIStorage, AccessManaged {
    /*//////////////////////////////////////////////////////////////
                                 ERRORS
    //////////////////////////////////////////////////////////////*/
    error Soulbound();
    error TokenNotExists(uint256 tokenId);

    /*//////////////////////////////////////////////////////////////
                                 EVENTS
    //////////////////////////////////////////////////////////////*/
    event TokenIssued(uint256 indexed tokenId, TokenKind kind, uint256 indexed communityId, address indexed subject);
    event AddOnAdded(address indexed addOn);
    event AddOnRemoved(address indexed addOn);
    /// @notice An add-on notice failed (revert, out of gas, refused) or was skipped for lack of caller gas
    event AddOnFailed(address indexed addOn, uint256 indexed tokenId, bool ended);

    /*//////////////////////////////////////////////////////////////
                                 TYPES
    //////////////////////////////////////////////////////////////*/
    enum TokenKind {
        WORK,
        ROLE,
        CREDENTIAL,
        POSITION,
        INVESTMENT
    }

    struct TokenData {
        TokenKind kind;
        uint256 communityId;
        bytes32 actionTypeId;
        bytes32 roleTypeId;
        uint256 cohortId;
        uint32 points;
        uint128 weight;
        uint64 issuedAt;
        uint64 endedAt;
        uint64 expiry;
        uint8 closeOutcome;
        address verifier;
    }

    /*//////////////////////////////////////////////////////////////
                                 STORAGE
    //////////////////////////////////////////////////////////////*/
    /// @notice Maximum add-ons a community can register; bounds the notice loop
    uint256 public constant MAX_ADD_ONS = 8;
    /// @notice Gas given to each add-on notice
    uint256 public constant ADD_ON_GAS = 150_000;
    /// @dev Gas kept back after the stipend (EIP-150 63/64 rule plus event and loop overhead)
    uint256 private constant ADD_ON_GAS_MARGIN = 20_000;

    uint256 public nextTokenId = 1;
    uint256 public immutable communityId;
    /// @notice Position tokens not yet ended per position type, whatever path issued or ended them
    mapping(bytes32 => uint32) public activePositions;
    mapping(uint256 => TokenData) private _tokenData;
    mapping(uint256 => bytes) private _tokenRawMetadata;
    address[] private _addOns;
    mapping(address => bool) public isAddOn;

    /*//////////////////////////////////////////////////////////////
                               CONSTRUCTOR
    //////////////////////////////////////////////////////////////*/
    constructor(address accessManager, uint256 _communityId)
        ERC721("Shift ValuableAction SBT", "SHIFT-SBT")
        AccessManaged(accessManager)
    {
        if (accessManager == address(0)) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Invalid communityId");
        communityId = _communityId;
    }

    /*//////////////////////////////////////////////////////////////
                             MINT FUNCTIONS
    //////////////////////////////////////////////////////////////*/

    /// @notice Mint an engagement SBT (WORK/ROLE/CREDENTIAL)
    function mintEngagement(
        address to,
        Types.EngagementSubtype subtype,
        bytes32 actionTypeId,
        bytes calldata metadata
    ) external restricted returns (uint256 tokenId) {
        if (to == address(0)) revert Errors.ZeroAddress();
        if (actionTypeId == bytes32(0)) revert Errors.InvalidInput("Invalid actionTypeId");

        TokenKind kind = _mapSubtypeToKind(subtype);
        tokenId = _mintTypedToken(
            to,
            TokenData({
                kind: kind,
                communityId: communityId,
                actionTypeId: kind == TokenKind.ROLE ? bytes32(0) : actionTypeId,
                roleTypeId: kind == TokenKind.ROLE ? actionTypeId : bytes32(0),
                cohortId: 0,
                points: 0,
                weight: 0,
                issuedAt: uint64(block.timestamp),
                endedAt: 0,
                expiry: 0,
                closeOutcome: 0,
                verifier: address(0)
            }),
            metadata
        );
    }

    /// @notice Mint a position SBT
    function mintPosition(
        address to,
        bytes32 positionTypeId,
        uint32 points,
        bytes calldata metadata
    ) external restricted returns (uint256 tokenId) {
        if (to == address(0)) revert Errors.ZeroAddress();
        if (positionTypeId == bytes32(0)) revert Errors.InvalidInput("Invalid positionTypeId");

        tokenId = _mintTypedToken(
            to,
            TokenData({
                kind: TokenKind.POSITION,
                communityId: communityId,
                actionTypeId: bytes32(0),
                roleTypeId: positionTypeId,
                cohortId: 0,
                points: points,
                weight: 0,
                issuedAt: uint64(block.timestamp),
                endedAt: 0,
                expiry: 0,
                closeOutcome: 0,
                verifier: address(0)
            }),
            metadata
        );
    }

    /// @notice Mint a role record derived from a position lifecycle
    function mintRoleFromPosition(
        address to,
        bytes32 roleTypeId,
        uint32 points,
        uint64 issuedAt,
        uint64 endedAt,
        uint8 closeOutcome,
        bytes calldata metadata
    ) external restricted returns (uint256 tokenId) {
        if (to == address(0)) revert Errors.ZeroAddress();
        if (roleTypeId == bytes32(0)) revert Errors.InvalidInput("Invalid roleTypeId");
        if (issuedAt == 0) revert Errors.InvalidInput("Invalid issuedAt");
        if (endedAt < issuedAt) revert Errors.InvalidInput("Invalid endedAt");

        tokenId = _mintTypedToken(
            to,
            TokenData({
                kind: TokenKind.ROLE,
                communityId: communityId,
                actionTypeId: bytes32(0),
                roleTypeId: roleTypeId,
                cohortId: 0,
                points: points,
                weight: 0,
                issuedAt: issuedAt,
                endedAt: endedAt,
                expiry: 0,
                closeOutcome: closeOutcome,
                verifier: msg.sender
            }),
            metadata
        );
    }

    /// @notice Mint an investment SBT
    function mintInvestment(
        address to,
        uint256 cohortId,
        uint128 weight,
        bytes calldata metadata
    ) external restricted returns (uint256 tokenId) {
        if (to == address(0)) revert Errors.ZeroAddress();
        if (cohortId == 0) revert Errors.InvalidInput("Invalid cohortId");

        tokenId = _mintTypedToken(
            to,
            TokenData({
                kind: TokenKind.INVESTMENT,
                communityId: communityId,
                actionTypeId: bytes32(0),
                roleTypeId: bytes32(0),
                cohortId: cohortId,
                points: 0,
                weight: weight,
                issuedAt: uint64(block.timestamp),
                endedAt: 0,
                expiry: 0,
                closeOutcome: 0,
                verifier: address(0)
            }),
            metadata
        );
    }

    /// @notice Update the endedAt timestamp for a token (e.g., closing a position)
    function setEndedAt(uint256 tokenId, uint64 endedAt) external restricted {
        if (_ownerOf(tokenId) == address(0)) revert TokenNotExists(tokenId);
        TokenData storage data = _tokenData[tokenId];
        if (data.kind == TokenKind.POSITION && (data.endedAt == 0) != (endedAt == 0)) {
            if (endedAt == 0) activePositions[data.roleTypeId]++;
            else activePositions[data.roleTypeId]--;
        }
        bool ending = data.endedAt == 0 && endedAt != 0;
        data.endedAt = endedAt;
        if (ending) _notifyEnded(tokenId);
    }

    /// @notice Close a position token by stamping end time and outcome
    function closePositionToken(uint256 tokenId, uint8 outcome) external restricted {
        if (_ownerOf(tokenId) == address(0)) revert TokenNotExists(tokenId);
        TokenData storage data = _tokenData[tokenId];
        if (data.kind != TokenKind.POSITION) revert Errors.InvalidInput("Not a position token");
        if (data.endedAt != 0) revert Errors.InvalidInput("Position already closed");

        data.endedAt = uint64(block.timestamp);
        data.closeOutcome = outcome;
        activePositions[data.roleTypeId]--;
        _notifyEnded(tokenId);
    }

    /// @notice Register an add-on that is notified of every issuance and ending
    function addAddOn(address addOn) external restricted {
        if (addOn == address(0)) revert Errors.ZeroAddress();
        if (isAddOn[addOn]) revert Errors.InvalidInput("Add-on already registered");
        if (_addOns.length >= MAX_ADD_ONS) revert Errors.InvalidInput("Too many add-ons");
        if (!IERC165(addOn).supportsInterface(type(IValuableActionAddOn).interfaceId)) {
            revert Errors.InvalidInput("Not an add-on");
        }
        isAddOn[addOn] = true;
        _addOns.push(addOn);
        emit AddOnAdded(addOn);
    }

    /// @notice Unregister an add-on (does not call it)
    function removeAddOn(address addOn) external restricted {
        if (!isAddOn[addOn]) revert Errors.InvalidInput("Unknown add-on");
        isAddOn[addOn] = false;
        uint256 last = _addOns.length - 1;
        for (uint256 i; i <= last; i++) {
            if (_addOns[i] == addOn) {
                _addOns[i] = _addOns[last];
                break;
            }
        }
        _addOns.pop();
        emit AddOnRemoved(addOn);
    }

    /// @notice Update metadata URI (optional)
    function updateTokenURI(uint256 tokenId, string calldata newURI) external restricted {
        if (_ownerOf(tokenId) == address(0)) revert TokenNotExists(tokenId);
        _setTokenURI(tokenId, newURI);
    }

    /*//////////////////////////////////////////////////////////////
                         INTERNAL HELPERS
    //////////////////////////////////////////////////////////////*/
    function _mintTypedToken(address to, TokenData memory data, bytes calldata metadata) internal returns (uint256 tokenId) {
        tokenId = nextTokenId++;
        if (data.kind == TokenKind.POSITION) activePositions[data.roleTypeId]++;
        // Investment SBTs use _mint: a contract investor whose onERC721Received reverts must not be
        // able to block a staged-release tranche for every other investor (SHI-293 review).
        if (data.kind == TokenKind.INVESTMENT) _mint(to, tokenId);
        else _safeMint(to, tokenId);
        _tokenData[tokenId] = data;
        _tokenRawMetadata[tokenId] = metadata;
        emit TokenIssued(tokenId, data.kind, data.communityId, to);
        _notifyIssued(tokenId, data, to, metadata);
    }

    /// @dev Add-ons run last, with bounded gas and no returndata copied; a failure never blocks the caller
    function _notifyIssued(uint256 tokenId, TokenData memory data, address subject, bytes calldata metadata)
        internal
    {
        if (_addOns.length == 0) return;
        bytes memory payload = abi.encodeCall(
            IValuableActionAddOn.onSbtIssued, (tokenId, _toInterfaceData(data), subject, metadata)
        );
        _notifyAll(payload, tokenId, false);
    }

    function _notifyEnded(uint256 tokenId) internal {
        if (_addOns.length == 0) return;
        bytes memory payload = abi.encodeCall(
            IValuableActionAddOn.onSbtEnded, (tokenId, _toInterfaceData(_tokenData[tokenId]), _ownerOf(tokenId))
        );
        _notifyAll(payload, tokenId, true);
    }

    function _notifyAll(bytes memory payload, uint256 tokenId, bool ended) private {
        uint256 n = _addOns.length;
        for (uint256 i; i < n; i++) {
            address addOn = _addOns[i];
            if (gasleft() < ADD_ON_GAS * 64 / 63 + ADD_ON_GAS_MARGIN || !_callAddOn(addOn, payload)) {
                emit AddOnFailed(addOn, tokenId, ended);
            }
        }
    }

    /// @dev Low-level so a code-less address cannot revert the caller and no returndata is ever copied
    function _callAddOn(address addOn, bytes memory payload) private returns (bool ok) {
        if (addOn.code.length == 0) return false;
        uint256 gasStipend = ADD_ON_GAS;
        assembly ("memory-safe") {
            ok := call(gasStipend, addOn, 0, add(payload, 0x20), mload(payload), 0, 0)
        }
    }

    function _toInterfaceData(TokenData memory d) private pure returns (IValuableActionSBT.TokenData memory) {
        return IValuableActionSBT.TokenData({
            kind: IValuableActionSBT.TokenKind(uint8(d.kind)),
            communityId: d.communityId,
            actionTypeId: d.actionTypeId,
            roleTypeId: d.roleTypeId,
            cohortId: d.cohortId,
            points: d.points,
            weight: d.weight,
            issuedAt: d.issuedAt,
            endedAt: d.endedAt,
            expiry: d.expiry,
            closeOutcome: d.closeOutcome,
            verifier: d.verifier
        });
    }

    function _mapSubtypeToKind(Types.EngagementSubtype subtype) internal pure returns (TokenKind) {
        if (subtype == Types.EngagementSubtype.ROLE) return TokenKind.ROLE;
        if (subtype == Types.EngagementSubtype.CREDENTIAL) return TokenKind.CREDENTIAL;
        return TokenKind.WORK;
    }

    /*//////////////////////////////////////////////////////////////
                        SOULBOUND ENFORCEMENT
    //////////////////////////////////////////////////////////////*/
    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        address from = _ownerOf(tokenId);
        if (from != address(0) && to != address(0)) revert Soulbound();
        return super._update(to, tokenId, auth);
    }

    function approve(address, uint256) public pure override(ERC721, IERC721) {
        revert Soulbound();
    }

    function setApprovalForAll(address, bool) public pure override(ERC721, IERC721) {
        revert Soulbound();
    }

    /*//////////////////////////////////////////////////////////////
                               VIEWS
    //////////////////////////////////////////////////////////////*/
    function getTokenData(uint256 tokenId) external view returns (TokenData memory) {
        if (_ownerOf(tokenId) == address(0)) revert TokenNotExists(tokenId);
        return _tokenData[tokenId];
    }

    function getAddOns() external view returns (address[] memory) {
        return _addOns;
    }

    function addOnCount() external view returns (uint256) {
        return _addOns.length;
    }

    function supportsInterface(bytes4 interfaceId) public view override(ERC721URIStorage) returns (bool) {
        return super.supportsInterface(interfaceId);
    }

}