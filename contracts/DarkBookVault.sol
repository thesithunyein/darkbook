// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/// @title DarkBookVault
/// @notice Custody layer of DarkBook, a peer-to-peer confidential dark pool on BNB Chain.
///
///         Traders deposit ERC-7984 confidential tokens once. The vault keeps each trader's
///         balance as an encrypted number (euint64) and the order book (built on top of this
///         contract) moves value between those encrypted balances without calling the token for
///         every fill. Tokens only move on deposit and withdrawal.
///
/// Confidentiality rules enforced here (see docs/SPEC.md for the full threat model):
///   - Amounts are never in calldata, storage, or events in plaintext.
///   - A request for more than the available balance never reverts: it silently moves zero.
///     Success and "insufficient balance" execute the same FHE operations and emit the same
///     events, so an observer cannot tell them apart.
///   - Each balance handle can be decrypted only by its owner and the owner's chosen auditor.
contract DarkBookVault is ZamaMultiChainConfig, ReentrancyGuardTransient {
    /// @notice The asset being traded (e.g. cDBK).
    IERC7984 public immutable baseToken;
    /// @notice The asset prices are quoted in (e.g. cUSDCMock).
    IERC7984 public immutable quoteToken;

    /// @dev user => token => encrypted available balance.
    mapping(address user => mapping(address token => euint64)) private _balances;

    /// @notice Optional auditor per user. The auditor may decrypt that user's balances.
    mapping(address user => address auditor) public auditorOf;

    /// @notice Emitted on deposit. Carries no amount.
    event Deposited(address indexed user, address indexed token);
    /// @notice Emitted on withdrawal. Carries no amount.
    event Withdrawn(address indexed user, address indexed token);
    /// @notice Emitted when a user sets or clears their auditor.
    event AuditorSet(address indexed user, address indexed auditor);

    error UnsupportedToken(address token);
    error InvalidTokenPair();
    error InvalidAuditor();

    modifier onlyPairToken(address token) {
        require(token == address(baseToken) || token == address(quoteToken), UnsupportedToken(token));
        _;
    }

    constructor(IERC7984 baseToken_, IERC7984 quoteToken_) {
        require(
            address(baseToken_) != address(0) &&
                address(quoteToken_) != address(0) &&
                address(baseToken_) != address(quoteToken_),
            InvalidTokenPair()
        );
        baseToken = baseToken_;
        quoteToken = quoteToken_;
    }

    // ---------------------------------------------------------------------------------------
    // External: custody
    // ---------------------------------------------------------------------------------------

    /// @notice Deposit an encrypted amount of `token` into DarkBook.
    /// @dev The caller must first call `token.setOperator(address(this), until)`.
    ///      If the caller's token balance is too small, the token moves zero and the vault
    ///      credits zero; the transaction still succeeds and looks identical.
    /// @return credited Encrypted amount actually credited (decryptable by the caller).
    function deposit(
        address token,
        externalEuint64 encryptedAmount,
        bytes calldata inputProof
    ) external nonReentrant onlyPairToken(token) returns (euint64 credited) {
        euint64 amount = FHE.fromExternal(encryptedAmount, inputProof);
        FHE.allowTransient(amount, token);

        credited = IERC7984(token).confidentialTransferFrom(msg.sender, address(this), amount);
        _credit(msg.sender, token, credited);

        FHE.allow(credited, msg.sender);
        emit Deposited(msg.sender, token);
    }

    /// @notice Withdraw an encrypted amount of `token` back to the caller's wallet.
    /// @dev Asking for more than the available balance moves zero without reverting.
    /// @return sent Encrypted amount actually sent (decryptable by the caller).
    function withdraw(
        address token,
        externalEuint64 encryptedAmount,
        bytes calldata inputProof
    ) external nonReentrant onlyPairToken(token) returns (euint64 sent) {
        euint64 requested = FHE.fromExternal(encryptedAmount, inputProof);
        euint64 taken = _debitUpTo(msg.sender, token, requested);

        FHE.allowTransient(taken, token);
        sent = IERC7984(token).confidentialTransfer(msg.sender, taken);

        // Defensive: if the token moved less than taken (should never happen while the vault's
        // accounting is correct), give the difference back to the internal balance.
        _credit(msg.sender, token, FHE.sub(taken, sent));

        FHE.allow(sent, msg.sender);
        emit Withdrawn(msg.sender, token);
    }

    /// @notice Let `auditor` decrypt the caller's current and future vault balances.
    ///         Pass address(0) to stop granting access to future balances.
    /// @dev FHE access grants cannot be revoked for values that already exist. Clearing the
    ///      auditor only stops access to balances produced after this call.
    function setAuditor(address auditor) external {
        require(auditor != msg.sender, InvalidAuditor());
        auditorOf[msg.sender] = auditor;

        if (auditor != address(0)) {
            _grantIfInitialized(_balances[msg.sender][address(baseToken)], auditor);
            _grantIfInitialized(_balances[msg.sender][address(quoteToken)], auditor);
        }
        emit AuditorSet(msg.sender, auditor);
    }

    // ---------------------------------------------------------------------------------------
    // External: views
    // ---------------------------------------------------------------------------------------

    /// @notice Encrypted available balance of `user` for `token`.
    ///         Only the user and their auditor can decrypt the returned handle.
    function balanceOf(address user, address token) external view returns (euint64) {
        return _balances[user][token];
    }

    // ---------------------------------------------------------------------------------------
    // Internal: encrypted accounting (reused by the order book)
    // ---------------------------------------------------------------------------------------

    /// @dev Adds `amount` to the user's encrypted balance.
    ///      Overflow is impossible: the sum of all internal balances of a token is bounded by
    ///      the vault's own token balance, which the ERC-7984 token keeps within uint64.
    function _credit(address user, address token, euint64 amount) internal {
        euint64 updated = FHE.add(_balances[user][token], amount);
        _storeBalance(user, token, updated);
    }

    /// @dev Removes `requested` from the balance if it is fully available, otherwise removes
    ///      zero. Always runs the same FHE operations. Returns the amount actually removed.
    function _debitUpTo(address user, address token, euint64 requested) internal returns (euint64 taken) {
        (, taken) = _tryDebit(user, token, requested, FHE.asEbool(true));
    }

    /// @dev Removes `requested` only if `allowed` is true and the balance covers it; otherwise
    ///      removes zero. Returns whether the debit happened and the amount removed.
    ///      Always runs the same FHE operations.
    function _tryDebit(
        address user,
        address token,
        euint64 requested,
        ebool allowed
    ) internal returns (ebool ok, euint64 taken) {
        euint64 balance = _balances[user][token];
        ok = FHE.and(allowed, FHE.le(requested, balance));
        taken = FHE.select(ok, requested, FHE.asEuint64(0));
        _storeBalance(user, token, FHE.sub(balance, taken));
    }

    /// @dev Grants decryption of `value` to `user` and the user's auditor (if any).
    function _allowUserAndAuditor(euint64 value, address user) internal {
        FHE.allow(value, user);
        address auditor = auditorOf[user];
        if (auditor != address(0)) FHE.allow(value, auditor);
    }

    /// @dev Stores a balance handle and grants access to the vault, the owner and the auditor.
    function _storeBalance(address user, address token, euint64 value) private {
        _balances[user][token] = value;
        FHE.allowThis(value);
        _allowUserAndAuditor(value, user);
    }

    function _grantIfInitialized(euint64 value, address account) private {
        if (FHE.isInitialized(value)) FHE.allow(value, account);
    }
}
