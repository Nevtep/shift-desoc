import path from "node:path";
import fs from "node:fs";
import dotenv from "dotenv";

dotenv.config({ path: path.join(__dirname, "../../.env") });

import { createConfig } from "@ponder/core";
import { http, type Abi, type AbiEvent } from "viem";
import { validateStartupEnv } from "./src/discovery/startup-env";
import { parseTrackedTokens } from "./src/economy/tracked-tokens";
import { parseRpcTuning, withGetLogsRangeLimit } from "./src/rpc/get-logs-range-limit";

const network = (process.env.PONDER_NETWORK ?? "base_sepolia") as "base" | "base_sepolia";
const validated = validateStartupEnv({
  network,
  communityRegistryAddressRaw: process.env.COMMUNITY_REGISTRY_ADDRESS,
  communityRegistryStartBlockRaw: process.env.COMMUNITY_REGISTRY_START_BLOCK,
  communityRegistryChainIdRaw: process.env.COMMUNITY_REGISTRY_CHAIN_ID,
});
const communityRegistryAddress = validated.communityRegistryAddress;
const startBlock = validated.startBlock;

const abiPath = (file: string) => path.join(__dirname, "abis", file);
const loadAbi = (file: string) => {
  const parsed = JSON.parse(fs.readFileSync(abiPath(file), "utf8")) as { abi: Abi };
  return parsed.abi;
};

const communityRegistryAbi = loadAbi("CommunityRegistry.json");
const moduleAddressUpdatedEvent = communityRegistryAbi.find(
  (item: any) => item?.type === "event" && item?.name === "ModuleAddressUpdated"
) as AbiEvent | undefined;

if (!moduleAddressUpdatedEvent) {
  throw new Error("CommunityRegistry ABI is missing ModuleAddressUpdated event");
}

const discoveryFactory = {
  address: communityRegistryAddress,
  event: moduleAddressUpdatedEvent,
  parameter: "newAddress",
} as const;

const makeFactoryContract = (abiFile: string) => ({
  network,
  abi: loadAbi(abiFile),
  startBlock,
  factory: discoveryFactory,
});

const requestHubAbi = loadAbi("RequestHub.json");

const hasExpectedRequestHubEvent = requestHubAbi.some(
  (item: any) => item?.type === "event" && item?.name === "RequestCreated"
);

if (!hasExpectedRequestHubEvent) {
  throw new Error("RequestHub ABI missing RequestCreated event; contract discovery unusable");
}

console.log(`Using CommunityRegistry ${communityRegistryAddress} at start block ${startBlock}`);

const rpcTuning = parseRpcTuning(process.env);
// Consumed by the @ponder/core historical-sync patch, which runs in this same process.
process.env.PONDER_HISTORICAL_MIN_BLOCK_RANGE = String(rpcTuning.historicalMinBlockRange);
console.log(
  `RPC tuning: eth_getLogs max ${rpcTuning.maxBlockRange} blocks, ${rpcTuning.maxRequestsPerSecond} req/s, polling ${rpcTuning.pollingInterval}ms, historical step floor ${rpcTuning.historicalMinBlockRange} blocks`
);

export default createConfig({
  networks: {
    base: {
      chainId: 8453,
      transport: withGetLogsRangeLimit(http(process.env.RPC_BASE ?? "https://mainnet.base.org"), rpcTuning.maxBlockRange),
      maxRequestsPerSecond: rpcTuning.maxRequestsPerSecond,
      pollingInterval: rpcTuning.pollingInterval,
    },
    base_sepolia: {
      chainId: 84532,
      transport: withGetLogsRangeLimit(
        http(process.env.RPC_BASE_SEPOLIA ?? "https://sepolia.base.org"),
        rpcTuning.maxBlockRange
      ),
      maxRequestsPerSecond: rpcTuning.maxRequestsPerSecond,
      pollingInterval: rpcTuning.pollingInterval,
    },
  },
  database: {
    kind: "postgres",
    connectionString: process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/shift",
  },
  contracts: {
    CommunityRegistry: {
      network,
      address: communityRegistryAddress,
      abi: communityRegistryAbi,
      startBlock,
    },
    RequestHub: makeFactoryContract("RequestHub.json"),
    DraftsManager: makeFactoryContract("DraftsManager.json"),
    ShiftGovernor: makeFactoryContract("ShiftGovernor.json"),
    Engagements: makeFactoryContract("Engagements.json"),
    VerifierManager: makeFactoryContract("VerifierManager.json"),
    // Source of the random numbers of the juries. Each request names the contract it used, which still answers after the
    // community replaces it. Index its events on any address and let the handler accept only a request that Engagements
    // announced. AuthorityUpdated is dropped for the same reason as on the guard.
    JuryRandomness: {
      network,
      abi: loadAbi("JuryRandomness.json").filter((item: any) => !(item?.type === "event" && item?.name === "AuthorityUpdated")),
      startBlock,
    },
    VerifierElection: makeFactoryContract("VerifierElection.json"),
    VerifierPowerToken1155: makeFactoryContract("VerifierPowerToken1155.json"),
    ValuableActionRegistry: makeFactoryContract("ValuableActionRegistry.json"),
    ValuableActionSBT: makeFactoryContract("ValuableActionSBT.json"),
    RevenueRouter: makeFactoryContract("RevenueRouter.json"),
    TreasuryAdapter: makeFactoryContract("TreasuryAdapter.json"),
    // The Safe is registered as `treasuryVault`, so the registry factory discovers it like any module (SHI-247 S2).
    Safe: makeFactoryContract("Safe.json"),
    // The guard is per community and announced by the adapter's GuardSet, which Ponder cannot chain as a factory:
    // index its events on any address and let the handlers accept only the guard recorded for the community.
    // AuthorityUpdated is dropped: it is emitted by every module and would pull in unrelated logs.
    TreasuryPolicyGuard: {
      network,
      abi: loadAbi("TreasuryPolicyGuard.json").filter((item: any) => !(item?.type === "event" && item?.name === "AuthorityUpdated")),
      startBlock,
    },
    // ERC-20s listed in TREASURY_TRACKED_TOKENS (comma separated). Their transfers into a community Safe are inflows that no
    // protocol event explains; the handler drops every transfer whose recipient is not a registered Safe.
    TrackedToken: {
      network,
      abi: loadAbi("TrackedToken.json"),
      address: parseTrackedTokens(process.env.TREASURY_TRACKED_TOKENS) as `0x${string}`[],
      startBlock,
    },
    CohortRegistry: makeFactoryContract("CohortRegistry.json"),
    // InvestorApproval is not a registry module: CohortRegistry (and the Marketplace) announce it with
    // InvestorApprovalSet, which Ponder cannot chain as a factory. Index its events on any address and let the handlers
    // accept only an announced contract. AuthorityUpdated is dropped for the same reason as on the guard.
    InvestorApproval: {
      network,
      abi: loadAbi("InvestorApproval.json").filter((item: any) => !(item?.type === "event" && item?.name === "AuthorityUpdated")),
      startBlock,
    },
    InvestmentCohortManager: makeFactoryContract("InvestmentCohortManager.json"),
    PositionManager: makeFactoryContract("PositionManager.json"),
    CredentialManager: makeFactoryContract("CredentialManager.json"),
    Marketplace: makeFactoryContract("Marketplace.json"),
    HousingManager: makeFactoryContract("HousingManager.json"),
    CommerceDisputes: makeFactoryContract("CommerceDisputes.json"),
    ProjectFactory: makeFactoryContract("ProjectFactory.json"),
    StoreCatalog: makeFactoryContract("StoreCatalog.json"),
    SBTPermissions: makeFactoryContract("SBTPermissions.json"),
    PositionSanctions: makeFactoryContract("PositionSanctions.json"),
    WorkOffers: makeFactoryContract("WorkOffers.json"),
    MembershipInvites: makeFactoryContract("MembershipInvites.json"),
    ShiftAccessManager: makeFactoryContract("ShiftAccessManager.json"),
    ParamController: makeFactoryContract("ParamController.json"),
    MembershipTokenERC20Votes: makeFactoryContract("MembershipTokenERC20Votes.json"),
  },
});
