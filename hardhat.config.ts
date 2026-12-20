import path from "path";
import { HardhatUserConfig, subtask } from "hardhat/config";
import { TASK_COMPILE_SOLIDITY_GET_SOURCE_PATHS } from "hardhat/builtin-tasks/task-names";
import "@nomicfoundation/hardhat-ethers";
import "dotenv/config";

// SHI-348: the local chain has no Chainlink wrapper, so rehearsals and tests deploy the same mock as the Foundry suites.
subtask(TASK_COMPILE_SOLIDITY_GET_SOURCE_PATHS, async (_, { config: { paths } }, runSuper) => [
  ...(await runSuper()),
  path.join(paths.root, "test/mocks/MockVRFWrapper.sol"),
]);

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "cancun",
      viaIR: true,
    },
  },
  networks: {
    sepolia: {
      url: process.env.RPC_SEPOLIA || "https://rpc.sepolia.org",
      accounts: process.env.PRIVATE_KEY ? [process.env.PRIVATE_KEY] : [],
    },
    base_sepolia: {
      url: process.env.RPC_BASE_SEPOLIA || "https://sepolia.base.org",
      accounts: process.env.PRIVATE_KEY ? [process.env.PRIVATE_KEY] : [],
      chainId: 84532,
      // Use EIP-1559 gas settings for Base Sepolia
      // Higher values to avoid "replacement transaction underpriced" errors
    },
    base: {
      url: process.env.RPC_BASE || "https://mainnet.base.org",
      accounts: process.env.PRIVATE_KEY ? [process.env.PRIVATE_KEY] : [],
      chainId: 8453, // Base mainnet chain ID
    },
    hardhat: {
      allowUnlimitedContractSize: true,
    },
  },
  paths: {
    sources: "./contracts",
    tests: "./test/hardhat",
    artifacts: "./artifacts",
    cache: "./cache",
  },
};

export default config;
