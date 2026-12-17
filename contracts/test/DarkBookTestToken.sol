// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";

/// @title DarkBookTestToken
/// @notice TEST ASSET ONLY. An ERC-7984 confidential token with a public faucet, used as a
///         trading asset for the DarkBook demo on BSC testnet and in local tests.
/// @dev The faucet amount is a plaintext argument, so faucet mints are public. Every transfer
///      after that (deposit into DarkBook, trades, withdrawals) moves encrypted amounts only.
contract DarkBookTestToken is ZamaMultiChainConfig, ERC7984 {
    /// @notice Maximum amount a single faucet call can mint (in base units).
    uint64 public immutable faucetCap;

    error FaucetAmountTooLarge(uint64 requested, uint64 cap);

    constructor(
        string memory name_,
        string memory symbol_,
        uint64 faucetCap_
    ) ERC7984(name_, symbol_, "") {
        faucetCap = faucetCap_;
    }

    /// @notice Mint test tokens to the caller. Public on purpose: this is a testnet faucet.
    function faucet(uint64 amount) external {
        require(amount <= faucetCap, FaucetAmountTooLarge(amount, faucetCap));
        _mint(msg.sender, FHE.asEuint64(amount));
    }
}
