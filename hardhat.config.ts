import path from "path";
import { HardhatUserConfig, extendEnvironment, subtask } from "hardhat/config";
import { TASK_COMPILE_SOLIDITY_GET_SOURCE_PATHS } from "hardhat/builtin-tasks/task-names";
import "@nomicfoundation/hardhat-ethers";
import "dotenv/config";
import { limitFees } from "./scripts/hardhat/fee-limits";
import { NETWORKS } from "./scripts/hardhat/network-settings";

// SHI-349: whatever the node suggests, no script pays more than the limits of its network.
extendEnvironment(({ network }) => limitFees(network.name, network.provider));

// SHI-348: the local chain has no Chainlink wrapper, so rehearsals and tests deploy the same mock as the Foundry suites.
subtask(TASK_COMPILE_SOLIDITY_GET_SOURCE_PATHS, async (_, { config: { paths } }, runSuper) => [
  ...(await runSuper()),
  path.join(paths.root, "test/mocks/MockVRFWrapper.sol"),
]);

// Ethereum itself has no fee limits, so the scripts cannot reach it.
const listedNetworks = Object.fromEntries(
  NETWORKS.filter((network) => network.fees || !network.isProduction).map((network) => [
    network.key,
    {
      url: process.env[network.rpcEnv] || network.publicRpc,
      accounts: process.env.PRIVATE_KEY ? [process.env.PRIVATE_KEY] : [],
      chainId: network.id,
    },
  ]),
);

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
    ...listedNetworks,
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
