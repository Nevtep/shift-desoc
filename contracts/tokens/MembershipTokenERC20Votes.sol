// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";
import {ERC20Votes} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Votes.sol";
import {Nonces} from "@openzeppelin/contracts/utils/Nonces.sol";
import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {Errors} from "../libs/Errors.sol";
import {Roles} from "../libs/Roles.sol";
import {IParamController} from "../modules/interfaces/IParamController.sol";

/// @title MembershipTokenERC20Votes
/// @notice Governance token that can only be minted through ValuableAction completion
/// @dev Pure governance token with no initial supply - tokens earned only through verified work
contract MembershipTokenERC20Votes is ERC20, ERC20Permit, ERC20Votes, AccessManaged {
    
    /*//////////////////////////////////////////////////////////////
                                ROLES
    //////////////////////////////////////////////////////////////*/
    
    /// @notice Role IDs used by AccessManager for function authorization
    uint64 public constant MINTER_ROLE = Roles.MEMBERSHIP_TOKEN_MINTER_ROLE;
    uint64 public constant GOVERNANCE_ROLE = Roles.MEMBERSHIP_TOKEN_GOVERNANCE_ROLE;
    
    /*//////////////////////////////////////////////////////////////
                            STATE VARIABLES
    //////////////////////////////////////////////////////////////*/
    
    /// @notice Maximum supply cap to prevent inflation attacks
    uint256 public constant MAX_SUPPLY = 100_000_000 ether; // 100M tokens max
    
    /// @notice Community ID this token belongs to
    uint256 public immutable communityId;

    /// @notice ParamController holding the holdings-cap policy (SHI-285)
    IParamController public immutable paramController;

    /// @notice Number of accounts holding at least MIN_MEMBER_BALANCE (dust balances do not count as members)
    uint256 public holderCount;

    /// @notice Minimum balance for an account to count towards the holdings-cap member threshold (1 token)
    uint256 public constant MIN_MEMBER_BALANCE = 1 ether;

    /// @dev Fail-safe defaults used when the ParamController has no value for a key.
    uint256 internal constant DEFAULT_MAX_SHARE_BPS = 3333;
    uint256 internal constant DEFAULT_CAP_MIN_MEMBERS = 4;
    bytes32 internal constant KEY_MAX_SHARE = keccak256("MAX_VOTING_SHARE_BPS");
    bytes32 internal constant KEY_CAP_MIN_MEMBERS = keccak256("CAP_MIN_MEMBERS");

    /// @dev True while a batch mint is running: the cap is checked once after the whole batch.
    bool private _inBatch;

    /// @dev True once an account has delegated (explicitly or through the first-receipt auto-delegation).
    mapping(address => bool) private _delegationInitialized;
    
    /*//////////////////////////////////////////////////////////////
                                EVENTS
    //////////////////////////////////////////////////////////////*/
    
    /// @notice Emitted when tokens are minted for ValuableAction completion
    /// @notice Reverted when a mint or transfer would leave `holder` above the holdings cap
    error HoldingCapExceeded(address holder, uint256 balance, uint256 maxAllowed);

    event MembershipTokenMinted(
        address indexed recipient,
        uint256 amount,
        address indexed minter,
        string reason
    );
    
    
    /*//////////////////////////////////////////////////////////////
                               CONSTRUCTOR
    //////////////////////////////////////////////////////////////*/
    
    /// @param name Token name (e.g., "TestCommunity Membership")
    /// @param symbol Token symbol (e.g., "MEMBER-1")
    /// @param _communityId ID of the community this token represents
    /// @param manager AccessManager authority
    /// @param _paramController ParamController holding the holdings cap policy
    constructor(
        string memory name,
        string memory symbol,
        uint256 _communityId,
        address manager,
        address _paramController
    ) ERC20(name, symbol) ERC20Permit(name) AccessManaged(manager) {
        if (_communityId == 0) revert Errors.InvalidInput("Community ID cannot be zero");
        if (manager == address(0)) revert Errors.ZeroAddress();
        if (_paramController == address(0)) revert Errors.ZeroAddress();
        // The cap reads the controller on every transfer: a code-less address would revert them all.
        // The controller is immutable; repointing the registry's paramController key does not move this token.
        if (_paramController.code.length == 0) revert Errors.InvalidInput("ParamController has no code");

        communityId = _communityId;
        paramController = IParamController(_paramController);
    }
    
    /*//////////////////////////////////////////////////////////////
                             MINTING LOGIC
    //////////////////////////////////////////////////////////////*/
    
    /// @notice Mint tokens for ValuableAction completion
    /// @param to Address to mint tokens to
    /// @param amount Amount of tokens to mint
    /// @param reason Description of why tokens are being minted
    /// @dev Can only be called by authorized minters (Engagements, CommunityFactory)
    function mint(address to, uint256 amount, string calldata reason) external restricted {
        if (to == address(0)) revert Errors.ZeroAddress();
        if (amount == 0) revert Errors.InvalidInput("Amount cannot be zero");
        
        // Check supply cap
        uint256 newTotalSupply = totalSupply() + amount;
        if (newTotalSupply > MAX_SUPPLY) {
            revert Errors.InvalidInput("Would exceed max supply");
        }
        
        _mint(to, amount);
        
        emit MembershipTokenMinted(to, amount, msg.sender, reason);
    }
    
    /// @notice Batch mint tokens for multiple recipients
    /// @param recipients Array of addresses to mint tokens to
    /// @param amounts Array of amounts to mint for each recipient
    /// @param reason Description of why tokens are being minted
    /// @dev More gas efficient for multiple recipients, used by CommunityFactory for founder bootstrap
    function batchMint(
        address[] calldata recipients,
        uint256[] calldata amounts,
        string calldata reason
    ) external restricted {
        if (recipients.length != amounts.length) {
            revert Errors.InvalidInput("Array length mismatch");
        }
        if (recipients.length == 0) {
            revert Errors.InvalidInput("Empty arrays");
        }
        
        uint256 totalAmount = 0;
        for (uint256 i = 0; i < amounts.length; i++) {
            totalAmount += amounts[i];
        }
        
        // Check supply cap for total batch
        uint256 newTotalSupply = totalSupply() + totalAmount;
        if (newTotalSupply > MAX_SUPPLY) {
            revert Errors.InvalidInput("Batch would exceed max supply");
        }
        
        // Mint to each recipient; the holdings cap is checked once after the whole batch (order independent)
        _inBatch = true;
        for (uint256 i = 0; i < recipients.length; i++) {
            if (recipients[i] == address(0)) revert Errors.ZeroAddress();
            if (amounts[i] == 0) revert Errors.InvalidInput("Amount cannot be zero");
            
            _mint(recipients[i], amounts[i]);
            
            emit MembershipTokenMinted(recipients[i], amounts[i], msg.sender, reason);
        }
        _inBatch = false;
        for (uint256 i = 0; i < recipients.length; i++) {
            _enforceCap(recipients[i], holderCount);
        }
    }
    
    /*//////////////////////////////////////////////////////////////
                         GOVERNANCE FUNCTIONS
    //////////////////////////////////////////////////////////////*/
    
    /// @notice Emergency burn function for governance
    /// @param from Address to burn tokens from
    /// @param amount Amount of tokens to burn
    /// @dev Only callable by governance in emergency situations
    function emergencyBurn(address from, uint256 amount) external restricted {
        if (from == address(0)) revert Errors.ZeroAddress();
        if (amount == 0) revert Errors.InvalidInput("Amount cannot be zero");
        if (balanceOf(from) < amount) revert Errors.InvalidInput("Insufficient balance");
        
        _burn(from, amount);
    }
    
    /*//////////////////////////////////////////////////////////////
                            VIEW FUNCTIONS
    //////////////////////////////////////////////////////////////*/
    
    /// @notice Get remaining mintable supply
    /// @return remaining Number of tokens that can still be minted
    function remainingSupply() external view returns (uint256 remaining) {
        return MAX_SUPPLY - totalSupply();
    }
    
    function getMinters() external pure returns (address[] memory minters) {
        // AccessManager controls minters; on-chain enumeration is external to this contract
        minters = new address[](0);
    }
    
    /*//////////////////////////////////////////////////////////////
                         REQUIRED OVERRIDES
    //////////////////////////////////////////////////////////////*/
    
    /// @notice Voting power is recorded by second, not by block: block times differ between networks and change.
    /// @dev OpenZeppelin's timestamp mode (ERC-6372). The Governor and VerifierElection follow this clock.
    function clock() public view override returns (uint48) {
        return uint48(block.timestamp);
    }

    /// @notice Tells wallets and tools that `clock` counts seconds
    // solhint-disable-next-line func-name-mixedcase
    function CLOCK_MODE() public pure override returns (string memory) {
        return "mode=timestamp";
    }

    /// @notice Update function override for ERC20 and ERC20Votes
    function _update(address from, address to, uint256 amount) 
        internal override(ERC20, ERC20Votes) {
        uint256 countBefore = holderCount;
        uint256 fromBefore = from == address(0) ? 0 : balanceOf(from);
        uint256 toBefore = to == address(0) ? 0 : balanceOf(to);

        super._update(from, to, amount);

        if (amount > 0 && from != to) {
            if (from != address(0) && fromBefore >= MIN_MEMBER_BALANCE && balanceOf(from) < MIN_MEMBER_BALANCE) holderCount--;
            if (to != address(0) && toBefore < MIN_MEMBER_BALANCE && balanceOf(to) >= MIN_MEMBER_BALANCE) holderCount++;
            // Cap on acquisition (mint or transfer). A transfer that drops the holder count is checked against
            // the larger of the two counts so consolidating members cannot slip under the bootstrap threshold.
            if (to != address(0) && !_inBatch) {
                _enforceCap(to, countBefore > holderCount ? countBefore : holderCount);
            }
        }
        // A holder who never delegated would otherwise carry zero voting power (ERC20Votes semantics).
        // Self-delegate on first receipt so a minted member can vote and propose immediately (SHI-203).
        // Only a genuine first receipt (value > 0) of a holder who never chose a delegate qualifies:
        // zero-value transfers are inert and a deliberate `delegate(address(0))` is respected (SHI-285).
        if (to != address(0) && amount > 0 && !_delegationInitialized[to]) {
            _delegate(to, to);
        }
    }

    /// @dev Records that the account made (or was given) a delegation choice, including `address(0)`.
    function _delegate(address account, address delegatee) internal override {
        _delegationInitialized[account] = true;
        super._delegate(account, delegatee);
    }
    
    function _enforceCap(address holder, uint256 members) internal view {
        uint256 minMembers = _param(KEY_CAP_MIN_MEMBERS, DEFAULT_CAP_MIN_MEMBERS);
        if (members < minMembers) return;
        uint256 maxShareBps = _param(KEY_MAX_SHARE, DEFAULT_MAX_SHARE_BPS);
        uint256 balance = balanceOf(holder);
        if (balance * 10_000 > totalSupply() * maxShareBps) {
            revert HoldingCapExceeded(holder, balance, (totalSupply() * maxShareBps) / 10_000);
        }
    }

    function _param(bytes32 key, uint256 fallbackValue) internal view returns (uint256 v) {
        v = paramController.getUint256(communityId, key);
        if (v == 0) v = fallbackValue;
    }

    /// @notice Nonces function override for ERC20Permit and Nonces
    function nonces(address owner) 
        public view override(ERC20Permit, Nonces) returns (uint256) {
        return super.nonces(owner);
    }
    

}
