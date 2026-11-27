// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";

/// @notice Test-only ERC-7984 token with an open mint, standing in for cUSDTMock in the local mock network.
contract StakeTokenMock is ERC7984, ZamaEthereumConfig {
    constructor() ERC7984("Confidential USDT Mock", "cUSDTMock", "") {}

    function mint(address to, uint64 amount) external {
        _mint(to, FHE.asEuint64(amount));
    }
}
