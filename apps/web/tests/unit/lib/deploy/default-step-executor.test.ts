import { beforeEach, describe, expect, it, vi } from "vitest";

import { encodeAbiParameters, encodeEventTopics } from "viem";

import communityRegistryArtifact from "../../../../abis/CommunityRegistry.json";

import { createFactoryDeployStepExecutor } from "../../../../lib/deploy/factory-step-executor";
import { boundTo, wiredJury, grantLogs, withoutWaiting } from "./community-binding-fixture";

/** The module addresses this deployment expects the registry to hold (same mapping as the executor's payload). */
function expectedModules(): Record<string, string> {
  const a = makeSession().deploymentAddresses;
  return {
    accessManager: a.accessManager,
    membershipToken: a.membershipToken,
    governor: a.governor,
    timelock: a.timelock,
    requestHub: a.requestHub,
    draftsManager: a.draftsManager,
    engagementsManager: a.engagements,
    valuableActionRegistry: a.valuableActionRegistry,
    verifierPowerToken: a.verifierPowerToken,
    verifierElection: a.verifierElection,
    verifierManager: a.verifierManager,
    valuableActionSBT: a.valuableActionSBT,
    positionManager: a.positionManager,
    credentialManager: a.credentialManager,
    cohortRegistry: a.cohortRegistry,
    investmentCohortManager: a.investmentCohortManager,
    revenueRouter: a.revenueRouter,
    treasuryVault: makeContext().config.treasuryVault,
    treasuryAdapter: a.treasuryAdapter,
    paramController: a.paramController,
    commerceDisputes: a.commerceDisputes,
    marketplace: a.marketplace,
    housingManager: a.housingManager,
    projectFactory: a.projectFactory,
    storeCatalog: a.storeCatalog,
    sbtPermissions: a.sbtPermissions,
    positionSanctions: a.positionSanctions,
  };
}

/** The receipt of bootstrapCommunity: the only evidence of which community id it created. */
function registrationReceipt(communityId: bigint) {
  return {
    status: "success",
    logs: [
      {
        topics: encodeEventTopics({
          abi: communityRegistryArtifact.abi as any,
          eventName: "CommunityRegistered",
          args: { communityId, creator: "0xabc1230000000000000000000000000000000000" },
        } as any),
        data: encodeAbiParameters([{ type: "string" }, { type: "uint256" }], ["Test", 0n]),
      },
    ],
  };
}

/** What a fully wired community reads back from the registry and ParamController. */
function wiringReads(functionName: string, args?: readonly unknown[]): unknown {
  const jury = wiredJury(makeSession().deploymentAddresses)(functionName, args);
  if (jury !== undefined) return jury;
  if (functionName === "authority") return makeSession().deploymentAddresses.accessManager;
  if (functionName === "getCommunityModules") {
    const expected = expectedModules();
    return new Proxy({}, { get: (_t, key) => expected[key as string] ?? "0x4000000000000000000000000000000000000001" });
  }
  if (functionName === "getRevenuePolicy") return [1000n, 2000n, 1n, 5000n];
  return undefined;
}

function makeSession() {
  return {
    sessionId: "session-1",
    deployerAddress: "0xabc1230000000000000000000000000000000000",
    chainId: 84532,
    status: "in-progress",
    targetType: "registered",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    communityId: 77,
    deploymentConfig: { authorityMode: "governance_managed" },
    deploymentAddresses: {
      communityRegistry: "0x1000000000000000000000000000000000000001",
      paramController: "0x1000000000000000000000000000000000000002",
      accessManager: "0x1000000000000000000000000000000000000003",
      membershipToken: "0x1000000000000000000000000000000000000019",
      governor: "0x1000000000000000000000000000000000000004",
      timelock: "0x1000000000000000000000000000000000000005",
      requestHub: "0x1000000000000000000000000000000000000006",
      draftsManager: "0x1000000000000000000000000000000000000007",
      membershipInvites: "0x1000000000000000000000000000000000000031",
      workOffers: "0x1000000000000000000000000000000000000038",
      juryRandomness: "0x1000000000000000000000000000000000000039",
      engagements: "0x1000000000000000000000000000000000000008",
      positionManager: "0x1000000000000000000000000000000000000018",
      credentialManager: "0x1000000000000000000000000000000000000028",
      valuableActionRegistry: "0x1000000000000000000000000000000000000009",
      verifierPowerToken: "0x1000000000000000000000000000000000000010",
      verifierElection: "0x1000000000000000000000000000000000000011",
      verifierManager: "0x1000000000000000000000000000000000000012",
      valuableActionSBT: "0x1000000000000000000000000000000000000013",
      cohortRegistry: "0x1000000000000000000000000000000000000029",
      investmentCohortManager: "0x1000000000000000000000000000000000000030",
      investorApproval: "0x1000000000000000000000000000000000000037",
      treasuryAdapter: "0x1000000000000000000000000000000000000014",
      revenueRouter: "0x1000000000000000000000000000000000000016",
      commerceDisputes: "0x1000000000000000000000000000000000000031",
      marketplace: "0x1000000000000000000000000000000000000017",
      housingManager: "0x1000000000000000000000000000000000000032",
      projectFactory: "0x1000000000000000000000000000000000000033",
      storeCatalog: "0x1000000000000000000000000000000000000034",
      sbtPermissions: "0x1000000000000000000000000000000000000035",
      positionSanctions: "0x1000000000000000000000000000000000000036"
    },
    steps: []
  } as any;
}

function makeContext() {
  return {
    config: {
      communityName: "Test",
      communityDescription: "Test",
      communityMetadataUri: "",
      treasuryVault: "0x1111111111111111111111111111111111111111",
      allowEoaTreasury: true, // SHI-303: these cases pin the explicit EOA-treasury flow; the Safe flow has its own tests
      treasuryStableToken: "0x2222222222222222222222222222222222222222",
      supportedTokensCsv: "0x2222222222222222222222222222222222222222"
    },
    chainId: 84532,
    preflight: {
      sharedInfra: {
        paramController: { address: "0x1000000000000000000000000000000000000002", hasCode: true, abiProbePassed: true },
        communityRegistry: { address: "0x1000000000000000000000000000000000000001", hasCode: true, abiProbePassed: true },
        governanceLayerFactory: { address: "0x1000000000000000000000000000000000000020", hasCode: true, abiProbePassed: true },
        verificationLayerFactory: { address: "0x1000000000000000000000000000000000000021", hasCode: true, abiProbePassed: true },
        economicLayerFactory: { address: "0x1000000000000000000000000000000000000022", hasCode: true, abiProbePassed: true },
        commerceLayerFactory: { address: "0x1000000000000000000000000000000000000023", hasCode: true, abiProbePassed: true },
        coordinationLayerFactory: { address: "0x1000000000000000000000000000000000000024", hasCode: true, abiProbePassed: true }
      }
    }
  } as any;
}

describe("factory-step-executor strict staging guards", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects unsupported chain ids", async () => {
    const executor = createFactoryDeployStepExecutor({
      publicClient: {} as any,
      writeContractAsync: vi.fn()
    });

    await expect(
      executor("PRECHECKS", {} as any, {
        config: {} as any,
        chainId: 1,
        preflight: {} as any
      })
    ).rejects.toThrow("is not enabled for this deployment");
  });

  it("rejects unsupported mode environment flags", async () => {
    process.env.NEXT_PUBLIC_SHIFT_ENABLE_MIXED_MODE = "1";

    const executor = createFactoryDeployStepExecutor({
      publicClient: {} as any,
      writeContractAsync: vi.fn()
    });

    await expect(
      executor("PRECHECKS", {} as any, {
        config: {} as any,
        chainId: 84532,
        preflight: {} as any
      })
    ).rejects.toThrow("Unsupported deploy modes are disabled in strict staging mode");

    delete process.env.NEXT_PUBLIC_SHIFT_ENABLE_MIXED_MODE;
  });

  it("uses run-scoped addresses for CONFIGURE_ACCESS_PERMISSIONS without static lookup", async () => {
    const publicClient = {
      getTransactionCount: vi.fn().mockResolvedValue(1n),
      getBytecode: vi.fn().mockResolvedValue("0x1234"),
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
        const bound = boundTo(1n)(functionName);
        if (bound !== undefined) return bound;
        if (functionName === "authority") return makeSession().deploymentAddresses.accessManager;
        switch (functionName) {
          case "ADMIN_ROLE":
            return 0n;
          case "extensionModules":
            return "0x0000000000000000000000000000000000000000";
          case "hasRole":
            return [true, 0];
          case "communityInitialized":
            return true;
          case "valuableActionSBT":
            return "0x1000000000000000000000000000000000000013";
          case "isIssuanceModule":
            return true;
          case "founderWhitelist":
            return true;
          case "communityTreasuries":
            return "0x1111111111111111111111111111111111111111";
          case "supportedTokens":
            return true;
          case "tokenAllowed":
            return true;
          case "capBps":
            return 1000n;
          case "destinationAllowed":
            return true;
          case "communityActive":
            return true;
          default:
            return true;
        }
      }),
      simulateContract: vi.fn().mockResolvedValue({}),
      estimateContractGas: vi.fn().mockResolvedValue(21000n),
      waitForTransactionReceipt: vi.fn().mockResolvedValue(registrationReceipt(1n))
    } as any;

    const writeContractAsync = vi.fn().mockResolvedValue("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    const executor = createFactoryDeployStepExecutor({
      publicClient,
      writeContractAsync,
      connectedAddress: "0xabc1230000000000000000000000000000000000"
    });

    const result = await executor("CONFIGURE_ACCESS_PERMISSIONS", makeSession(), makeContext());

    expect(result.communityId).toBe(1);
    expect(result.txHashes?.length ?? 0).toBeGreaterThan(0);
    expect(writeContractAsync).toHaveBeenCalled();
  });

  it("uses run-scoped addresses for FINALIZE_AUTHORITY_MODE without static lookup", async () => {
    const publicClient = {
      getTransactionCount: vi.fn().mockResolvedValue(1n),
      getBytecode: vi.fn().mockResolvedValue("0x1234"),
      readContract: vi.fn(async ({ address, functionName, args }: { address?: string; functionName: string; args?: unknown[] }) => {
        const bound = boundTo(77n)(functionName);
        if (bound !== undefined) return bound;
        const wired = wiringReads(functionName, args);
        if (wired !== undefined) return wired;
        // SHI-179: the Governor already holds the timelock roles and the deployer holds no timelock admin.
        if (address?.toLowerCase() === "0x1000000000000000000000000000000000000005") {
          if (functionName === "hasRole") return args?.[0] !== "DEFAULT_ADMIN_ROLE" && args?.[1] === makeSession().deploymentAddresses.governor;
          return functionName; // the id of each role
        }
        if (functionName === "ADMIN_ROLE") return 0n;
        if (functionName === "hasRole") {
          const account = args?.[1] as string;
          if (account.toLowerCase() === "0x1000000000000000000000000000000000000005") return [true, 0];
          return [false, 0];
        }
        if (functionName === "extensionModules") return "0x1000000000000000000000000000000000000038";
        if (functionName === "tokenAllowed") return false;
        return true;
      }),
      simulateContract: vi.fn().mockResolvedValue({}),
      estimateContractGas: vi.fn().mockResolvedValue(21000n),
      waitForTransactionReceipt: vi.fn()
    } as any;

    const writeContractAsync = vi.fn();
    const executor = createFactoryDeployStepExecutor({
      publicClient,
      writeContractAsync,
      connectedAddress: "0xabc1230000000000000000000000000000000000"
    });

    const result = await withoutWaiting(() => executor("FINALIZE_AUTHORITY_MODE", makeSession(), makeContext()));

    expect(result.txHashes ?? []).toHaveLength(0);
    expect(writeContractAsync).not.toHaveBeenCalled();
  });

  it("revokes bootstrap coordinator admin during FINALIZE_AUTHORITY_MODE when configured", async () => {
    process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR = "0x2000000000000000000000000000000000000002";


    /** Was this call sent for this account? */
    const sent = (name: string, account: string) =>
      writeContractAsync.mock.calls.some(([call]: any[]) => call.functionName === name && String(call.args[1]).toLowerCase() === account);
    const publicClient = {
      getContractEvents: vi.fn().mockResolvedValue(grantLogs(["0x9900000000000000000000000000000000000099"], "0x1000000000000000000000000000000000000005")),
      getTransactionReceipt: vi.fn().mockResolvedValue({ contractAddress: "0x1000000000000000000000000000000000000003" }),
      getTransactionCount: vi.fn().mockResolvedValue(5n),
      readContract: vi.fn(async ({ address, functionName, args }: { address?: string; functionName: string; args?: unknown[] }) => {
        const bound = boundTo(77n)(functionName);
        if (bound !== undefined) return bound;
        const wired = wiringReads(functionName, args);
        if (wired !== undefined) return wired;
        // SHI-179: the Governor already holds the timelock roles and the deployer holds no timelock admin.
        if (address?.toLowerCase() === "0x1000000000000000000000000000000000000005") {
          if (functionName === "hasRole") return args?.[0] !== "DEFAULT_ADMIN_ROLE" && args?.[1] === makeSession().deploymentAddresses.governor;
          return functionName; // the id of each role
        }
        if (functionName === "ADMIN_ROLE") return 0n;
        if (functionName === "hasRole") {
          const account = String(args?.[1] ?? "").toLowerCase();
          if (account === "0x1000000000000000000000000000000000000005") {
            return [args?.[0] !== 0n || sent("grantRole", account), 0]; // false before grant, true after
          }
          if (account === "0xabc1230000000000000000000000000000000000") {
            return [!sent("revokeRole", account), 0]; // true before revoke, false after
          }
          if (account === "0x2000000000000000000000000000000000000002") {
            return [!sent("revokeRole", account), 0]; // true before revoke, false after
          }
          return [false, 0];
        }
        if (functionName === "extensionModules") return "0x1000000000000000000000000000000000000038";
        if (functionName === "tokenAllowed") return false;
        return true;
      }),
      getBytecode: vi.fn().mockResolvedValue("0x1234"),
      simulateContract: vi.fn().mockResolvedValue({}),
      estimateContractGas: vi.fn().mockResolvedValue(21000n),
      waitForTransactionReceipt: vi.fn().mockResolvedValue({ status: "success" })
    } as any;

    const writeContractAsync = vi.fn()
      .mockResolvedValueOnce("0xaaa") // grant timelock admin
      .mockResolvedValueOnce("0xbbb") // revoke deployer
      .mockResolvedValueOnce("0xccc"); // revoke coordinator

    const executor = createFactoryDeployStepExecutor({
      publicClient,
      writeContractAsync,
      connectedAddress: "0xabc1230000000000000000000000000000000000"
    });

    const result = await withoutWaiting(() => executor("FINALIZE_AUTHORITY_MODE", makeSession(), makeContext()));

    expect(result.txHashes ?? []).toHaveLength(3);
    expect(writeContractAsync).toHaveBeenCalledTimes(3);

    const secondCall = writeContractAsync.mock.calls[1]?.[0];
    expect(secondCall?.functionName).toBe("revokeRole");
    expect(secondCall?.args?.[1]).toBe("0x2000000000000000000000000000000000000002");

    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
  });
});
