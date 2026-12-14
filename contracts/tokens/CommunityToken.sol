// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {Errors} from "contracts/libs/Errors.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {ParamController} from "contracts/modules/ParamController.sol";

/**
 * @title CommunityToken
 * @author Shift Team
 * @notice Community currency ALWAYS backed 1:1 by one stablecoin (USDC on Base).
 *
 * @dev Key Features:
 * - The token holds ONLY the 1:1 reserve: `USDC.balanceOf(this) >= totalSupply()` (no surplus, no treasury pot)
 * - `decimals()` equals the backing token's decimals (mint/redeem are 1:1 in raw units)
 * - Every mint (including the restricted `mintTo`) is paid by a 1:1 deposit of the backing asset
 * - Redemption is 1:1 minus the ParamController fee; the fee is paid to `treasury`, which must be the
 *   community Safe (an EOA is accepted only as a labeled staging interim)
 * - The Safe obtains USDC by redeeming the community tokens it receives from the RevenueRouter; the fee on
 *   that redemption lands back at `treasury` (itself), so it is a no-op for the Safe
 * - Pausing covers mint, redeem and mintTo only (no transfer freeze)
 */
contract CommunityToken is ERC20, AccessManaged, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /* ======== ROLES ======== */
    
    uint64 public constant MINTER_ROLE = Roles.COMMUNITY_TOKEN_MINTER_ROLE;

    /* ======== STATE VARIABLES ======== */

    /// @notice The underlying token used for 1:1 backing ; named USDC for ABI compatibility
    IERC20 public immutable USDC;

    /// @dev Decimals of the backing token, read once at deploy
    uint8 private immutable _decimals;
    
    /// @notice Community ID this token belongs to
    uint256 public immutable communityId;
    
    /// @notice Maximum supply cap to prevent infinite minting
    uint256 public maxSupply;
    
    /// @notice Maximum redemption fee (10% in basis points)
    uint256 public constant MAX_REDEMPTION_FEE = 1000; // 10%
    
    /// @notice Community treasury for fee collection
    address public treasury;
    
    /// @notice ParamController for reading withdrawal fees
    ParamController public paramController;

    /* ======== EVENTS ======== */

    event TokensMinted(address indexed to, uint256 usdcAmount, uint256 tokensAmount);
    event TokensRedeemed(address indexed from, uint256 tokensAmount, uint256 usdcAmount, uint256 fee);
    event RedemptionFeeUpdated(uint256 oldFee, uint256 newFee);
    event TreasuryUpdated(address oldTreasury, address newTreasury);
    event MaxSupplyUpdated(uint256 oldMax, uint256 newMax);

    /* ======== ERRORS ======== */

    error InsufficientUSDCBalance(uint256 required, uint256 available);
    error InsufficientTokenBalance(uint256 required, uint256 available);
    error MaxSupplyExceeded(uint256 requested, uint256 maxAllowed);
    error InvalidRedemptionFee(uint256 fee, uint256 maxAllowed);

    /* ======== CONSTRUCTOR ======== */

    /**
     * @notice Initialize CommunityToken
     * @param _usdc Backing asset address; must not be address(0); its decimals() is mirrored
     * @param _communityId ID of the community this token serves
     * @param _name Token name (e.g., "Shift Community Token")
     * @param _symbol Token symbol (e.g., "SCT")
     * @param _treasury Initial treasury address for fee collection
     * @param _maxSupply Maximum token supply cap
     * @param _paramController ParamController address for reading withdrawal fees
     */
    constructor(
        address _usdc,
        uint256 _communityId,
        string memory _name,
        string memory _symbol,
        address _treasury,
        uint256 _maxSupply,
        address _paramController,
        address _manager
    ) ERC20(_name, _symbol) AccessManaged(_manager) {
        if (_usdc == address(0)) revert Errors.ZeroAddress();
        if (_treasury == address(0)) revert Errors.ZeroAddress();
        if (_paramController == address(0)) revert Errors.ZeroAddress();
        if (_manager == address(0)) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Community ID cannot be zero");
        if (_maxSupply == 0) revert Errors.InvalidInput("Max supply cannot be zero");

        USDC = IERC20(_usdc);
        _decimals = IERC20Metadata(_usdc).decimals();
        communityId = _communityId;
        treasury = _treasury;
        maxSupply = _maxSupply;
        paramController = ParamController(_paramController);
    }

    /// @notice Same decimals as the backing token (mint/redeem are 1:1 in raw units)
    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    /* ======== CORE TOKEN FUNCTIONS ======== */

    /**
     * @notice Mint community tokens by depositing USDC (1:1 ratio)
     * @param usdcAmount Amount of USDC to deposit
     * @return tokensAmount Amount of community tokens minted
     */
    function mint(uint256 usdcAmount) external whenNotPaused nonReentrant returns (uint256 tokensAmount) {
        if (usdcAmount == 0) revert Errors.InvalidInput("Amount cannot be zero");
        
        // Check max supply
        tokensAmount = usdcAmount; // 1:1 ratio
        if (totalSupply() + tokensAmount > maxSupply) {
            revert MaxSupplyExceeded(totalSupply() + tokensAmount, maxSupply);
        }

        // Transfer USDC from user
        uint256 balanceBefore = USDC.balanceOf(address(this));
        USDC.safeTransferFrom(msg.sender, address(this), usdcAmount);
        uint256 balanceAfter = USDC.balanceOf(address(this));
        
        // Verify actual transfer amount (handles fee-on-transfer tokens)
        uint256 actualReceived = balanceAfter - balanceBefore;
        if (actualReceived < usdcAmount) {
            tokensAmount = actualReceived; // Adjust for actual received amount
        }

        // Mint tokens to user
        _mint(msg.sender, tokensAmount);

        emit TokensMinted(msg.sender, usdcAmount, tokensAmount);
    }

    /**
     * @notice Redeem community tokens for USDC (1:1 ratio minus fee)
     * @param tokenAmount Amount of community tokens to redeem
     * @return usdcAmount Amount of USDC received (after fee)
     */
    function redeem(uint256 tokenAmount) external whenNotPaused nonReentrant returns (uint256 usdcAmount) {
        if (tokenAmount == 0) revert Errors.InvalidInput("Amount cannot be zero");
        if (balanceOf(msg.sender) < tokenAmount) {
            revert InsufficientTokenBalance(tokenAmount, balanceOf(msg.sender));
        }

        // Calculate USDC amount and fee (read from ParamController)
        uint256 grossUsdcAmount = tokenAmount; // 1:1 base ratio
        uint256 feeBps = _getRedemptionFeeBps();
        uint256 fee = (grossUsdcAmount * feeBps) / 10000;
        usdcAmount = grossUsdcAmount - fee;

        // Check USDC reserves
        uint256 usdcBalance = USDC.balanceOf(address(this));
        if (usdcBalance < grossUsdcAmount) {
            revert InsufficientUSDCBalance(grossUsdcAmount, usdcBalance);
        }

        // Burn tokens
        _burn(msg.sender, tokenAmount);

        // Transfer USDC to user
        if (usdcAmount > 0) {
            USDC.safeTransfer(msg.sender, usdcAmount);
        }

        // Transfer fee to treasury
        if (fee > 0) {
            USDC.safeTransfer(treasury, fee);
        }

        emit TokensRedeemed(msg.sender, tokenAmount, usdcAmount, fee);
    }

    /**
     * @notice Mint tokens to a specific address (governance/rewards)
     * @dev The caller must fund the mint with a 1:1 deposit of the backing asset, so the reserve is
     *      never diluted and rewards can never be minted from nothing.
     * @param to Recipient address
     * @param amount Amount of tokens to mint
     */
    function mintTo(address to, uint256 amount) external restricted whenNotPaused nonReentrant {
        if (to == address(0)) revert Errors.ZeroAddress();
        if (amount == 0) revert Errors.InvalidInput("Amount cannot be zero");
        
        // Check max supply
        if (totalSupply() + amount > maxSupply) {
            revert MaxSupplyExceeded(totalSupply() + amount, maxSupply);
        }

        uint256 balanceBefore = USDC.balanceOf(address(this));
        USDC.safeTransferFrom(msg.sender, address(this), amount);
        uint256 deposited = USDC.balanceOf(address(this)) - balanceBefore;
        if (deposited < amount) revert InsufficientUSDCBalance(amount, deposited);

        _mint(to, amount);
        emit TokensMinted(to, deposited, amount);
    }

    /* ======== PAUSE ======== */

    /**
     * @notice Pause contract in emergency
     */
    function pause() external restricted {
        _pause();
    }

    /**
     * @notice Unpause contract
     */
    function unpause() external restricted {
        _unpause();
    }

    /* ======== GOVERNANCE FUNCTIONS ======== */



    /**
     * @notice Update treasury address
     * @param newTreasury New treasury address
     */
    function setTreasury(address newTreasury) external restricted {
        if (newTreasury == address(0)) revert Errors.ZeroAddress();
        
        address oldTreasury = treasury;
        treasury = newTreasury;
        emit TreasuryUpdated(oldTreasury, newTreasury);
    }
    
    /**
     * @notice Update ParamController address
     * @param newParamController New ParamController address
     */
    function setParamController(address newParamController) external restricted {
        if (newParamController == address(0)) revert Errors.ZeroAddress();
        paramController = ParamController(newParamController);
    }
    
    /**
     * @notice Get current effective redemption fee (reads from ParamController)
     * @return feeBps Current redemption fee in basis points
     */
    function getEffectiveRedemptionFee() external view returns (uint256 feeBps) {
        return _getRedemptionFeeBps();
    }

    /**
     * @notice Update maximum token supply
     * @param newMaxSupply New maximum supply
     */
    function setMaxSupply(uint256 newMaxSupply) external restricted {
        if (newMaxSupply < totalSupply()) {
            revert Errors.InvalidInput("Max supply cannot be less than current supply");
        }

        uint256 oldMax = maxSupply;
        maxSupply = newMaxSupply;
        emit MaxSupplyUpdated(oldMax, newMaxSupply);
    }

    /* ======== VIEW FUNCTIONS ======== */

    /**
     * @notice Get backing ratio (should always be >= 100% for healthy operation)
     * @return ratio Backing ratio in basis points (10000 = 100%)
     */
    function getBackingRatio() external view returns (uint256 ratio) {
        uint256 supply = totalSupply();
        if (supply == 0) return 10000; // 100% if no tokens minted
        
        uint256 usdcBalance = USDC.balanceOf(address(this));
        ratio = (usdcBalance * 10000) / supply;
    }

    /**
     * @notice Calculate redemption amounts
     * @param tokenAmount Amount of tokens to redeem
     * @return grossUsdc Gross USDC amount before fee
     * @return fee Fee amount in USDC
     * @return netUsdc Net USDC amount after fee
     */
    function calculateRedemption(uint256 tokenAmount) external view returns (
        uint256 grossUsdc,
        uint256 fee,
        uint256 netUsdc
    ) {
        grossUsdc = tokenAmount; // 1:1 ratio
        fee = (grossUsdc * _getRedemptionFeeBps()) / 10000;
        netUsdc = grossUsdc - fee;
    }

    /**
     * @notice Get redemption fee from ParamController
     * @return feeBps Fee in basis points
     */
    function _getRedemptionFeeBps() internal view returns (uint256 feeBps) {
        feeBps = paramController.getUint256(communityId, paramController.FEE_ON_WITHDRAW());
        // Cap at maximum allowed fee
        if (feeBps > MAX_REDEMPTION_FEE) {
            feeBps = MAX_REDEMPTION_FEE;
        }
    }
}
