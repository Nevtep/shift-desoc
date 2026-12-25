import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HttpRequestError, encodeAbiParameters, encodeEventTopics, keccak256, stringToBytes, toFunctionSelector } from "viem";

import communityRegistryArtifact from "../../../../abis/CommunityRegistry.json";
import { createFactoryDeployStepExecutor } from "../../../../lib/deploy/factory-step-executor";
import { COMMUNITY_BOUND_MODULES } from "../../../../lib/deploy/community-binding";
import { getPlannedTransactions } from "../../../../lib/deploy/wizard-machine";
import { BROKEN_PAIRS, boundTo, wiredJury, grantLogs, withoutWaiting } from "./community-binding-fixture";
import { CHAINS } from "../../../../lib/chains/registry";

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
  if (functionName === "extensionModules") return makeSession().deploymentAddresses.workOffers;
  if (functionName === "tokenAllowed") return false;
  return undefined;
}

/** The receipt of this session's bootstrapCommunity: the only evidence of which community id it created. */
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
      valuableActionRegistry: "0x1000000000000000000000000000000000000009",
      verifierPowerToken: "0x1000000000000000000000000000000000000010",
      verifierElection: "0x1000000000000000000000000000000000000011",
      verifierManager: "0x1000000000000000000000000000000000000012",
      valuableActionSBT: "0x1000000000000000000000000000000000000013",
      positionManager: "0x1000000000000000000000000000000000000018",
      credentialManager: "0x1000000000000000000000000000000000000028",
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

  it("rejects Base mainnet unless the environment enables it", async () => {
    const executor = createFactoryDeployStepExecutor({
      publicClient: {} as any,
      writeContractAsync: vi.fn()
    });
    const prev = process.env.NEXT_PUBLIC_CHAIN_IDS;
    try {
      process.env.NEXT_PUBLIC_CHAIN_IDS = "84532";
      await expect(
        executor("PRECHECKS", {} as any, { config: {} as any, chainId: 8453, preflight: {} as any })
      ).rejects.toThrow("is not enabled for this deployment");
      process.env.NEXT_PUBLIC_CHAIN_IDS = "84532,8453";
      await expect(
        executor("PRECHECKS", {} as any, { config: {} as any, chainId: 8453, preflight: {} as any })
      ).resolves.toBeDefined();
    } finally {
      if (prev === undefined) delete process.env.NEXT_PUBLIC_CHAIN_IDS;
      else process.env.NEXT_PUBLIC_CHAIN_IDS = prev;
    }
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
    process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR = "0x2000000000000000000000000000000000000002";
    const publicClient = {
      getTransactionCount: vi.fn().mockResolvedValue(1n),
      getBytecode: vi.fn().mockResolvedValue("0x1234"),
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
        const bound = boundTo(1n)(functionName);
        if (bound !== undefined) return bound;
        switch (functionName) {
          case "ADMIN_ROLE":
            return 0n;
          case "authority":
            return "0x1000000000000000000000000000000000000003";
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
      deployContractAsync: vi.fn(),
      connectedAddress: "0xabc1230000000000000000000000000000000000"
    });

    const result = await executor("CONFIGURE_ACCESS_PERMISSIONS", makeSession(), makeContext());

    expect(result.communityId).toBe(1);
    expect(result.txHashes?.length ?? 0).toBeGreaterThan(0);
    expect(writeContractAsync).toHaveBeenCalled();

    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
  });

  it("falls back to static gas when bootstrapAccessAndRuntime estimation returns AccessManagedUnauthorized", async () => {
    process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR = "0x2000000000000000000000000000000000000002";
    const publicClient = {
      getTransactionCount: vi.fn().mockResolvedValue(1n),
      getBytecode: vi.fn().mockResolvedValue("0x1234"),
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
        const bound = boundTo(1n)(functionName);
        if (bound !== undefined) return bound;
        switch (functionName) {
          case "ADMIN_ROLE":
            return 0n;
          case "authority":
            return "0x1000000000000000000000000000000000000003";
          case "extensionModules":
            return "0x0000000000000000000000000000000000000000";
          case "hasRole":
            return [true, 0];
          default:
            return true;
        }
      }),
      simulateContract: vi.fn().mockResolvedValue({}),
      estimateContractGas: vi.fn(async ({ functionName }: { functionName: string }) => {
        if (functionName === "bootstrapAccessAndRuntime") {
          throw new Error("AccessManagedUnauthorized(0xabc123)");
        }
        return 21000n;
      }),
      waitForTransactionReceipt: vi.fn().mockResolvedValue(registrationReceipt(1n))
    } as any;

    const writeContractAsync = vi
      .fn()
      .mockResolvedValue("0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    const executor = createFactoryDeployStepExecutor({
      publicClient,
      writeContractAsync,
      deployContractAsync: vi.fn(),
      connectedAddress: "0xabc1230000000000000000000000000000000000"
    });

    const result = await executor("CONFIGURE_ACCESS_PERMISSIONS", makeSession(), makeContext());

    expect(result.communityId).toBe(1);
    // bootstrapCommunity, access wiring, membership, extension module, the three policy-reader/treasury wiring writes
    // the dispute receiver (this chain already reports the community token as routable) and the four SHI-333 investor
    // wiring writes (registry approval, router and cohort manager, Marketplace approval), and the SHI-337 registration
    // of WorkOffers (this chain already reports the treasury call as allowed), and the SHI-348 jury randomness provider
    expect(result.txHashes?.length ?? 0).toBe(14);
    expect(writeContractAsync).toHaveBeenCalled();

    const bootstrapCall = writeContractAsync.mock.calls.find(
      ([args]) => args?.functionName === "bootstrapAccessAndRuntime"
    )?.[0];
    expect(bootstrapCall).toBeTruthy();
    expect(bootstrapCall.gas).toBe(1800000n);

    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
  });

  it("resumes CONFIGURE_ACCESS_PERMISSIONS from prior bootstrap tx without re-running bootstrapCommunity", async () => {
    process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR = "0x2000000000000000000000000000000000000002";

    const resumedSession = makeSession();
    resumedSession.communityId = undefined;
    resumedSession.steps = [
      {
        key: "PRECHECKS",
        status: "succeeded",
        expectedTxCount: 0,
        confirmedTxCount: 0,
        txHashes: []
      },
      {
        key: "DEPLOY_STACK",
        status: "succeeded",
        expectedTxCount: 7,
        confirmedTxCount: 7,
        txHashes: [
          "0x1111111111111111111111111111111111111111111111111111111111111111"
        ]
      },
      {
        key: "CONFIGURE_ACCESS_PERMISSIONS",
        status: "failed",
        expectedTxCount: 2,
        confirmedTxCount: 1,
        txHashes: [
          "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        ]
      },
      {
        key: "FINALIZE_AUTHORITY_MODE",
        status: "pending",
        expectedTxCount: 3,
        confirmedTxCount: 0,
        txHashes: []
      },
      {
        key: "VERIFY_DEPLOYMENT",
        status: "pending",
        expectedTxCount: 0,
        confirmedTxCount: 0,
        txHashes: []
      }
    ];

    const publicClient = {
      getTransactionCount: vi.fn().mockResolvedValue(1n),
      getBytecode: vi.fn().mockResolvedValue("0x1234"),
      getTransactionReceipt: vi.fn().mockResolvedValue(registrationReceipt(3n)),
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
        const bound = boundTo(3n, undefined, 9n)(functionName);
        if (bound !== undefined) return bound;
        switch (functionName) {
          case "ADMIN_ROLE":
            return 0n;
          case "authority":
            return "0x1000000000000000000000000000000000000003";
          case "extensionModules":
            return "0x0000000000000000000000000000000000000000";
          case "hasRole":
            return [true, 0];
          default:
            return true;
        }
      }),
      simulateContract: vi.fn().mockResolvedValue({}),
      estimateContractGas: vi.fn().mockResolvedValue(21000n),
      waitForTransactionReceipt: vi.fn().mockResolvedValue({ status: "success", logs: [] })
    } as any;

    const writeContractAsync = vi
      .fn()
      .mockResolvedValue("0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc");

    const executor = createFactoryDeployStepExecutor({
      publicClient,
      writeContractAsync,
      deployContractAsync: vi.fn(),
      connectedAddress: "0xabc1230000000000000000000000000000000000"
    });

    const result = await executor("CONFIGURE_ACCESS_PERMISSIONS", resumedSession, makeContext());

    expect(result.communityId).toBe(3);

    const calledFunctionNames = writeContractAsync.mock.calls.map(([args]) => args?.functionName);
    expect(calledFunctionNames.includes("bootstrapCommunity")).toBe(false);
    expect(calledFunctionNames.includes("bootstrapAccessAndRuntime")).toBe(true);

    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
  });

  it("resumes DEPLOY_STACK from prior layer tx without redeploying recovered governance layer", async () => {
    const resumedSession = makeSession();
    delete resumedSession.deploymentAddresses.membershipToken;
    delete resumedSession.deploymentAddresses.timelock;
    delete resumedSession.deploymentAddresses.governor;
    resumedSession.steps = [
      {
        key: "PRECHECKS",
        status: "succeeded",
        expectedTxCount: 0,
        confirmedTxCount: 0,
        txHashes: []
      },
      {
        key: "DEPLOY_STACK",
        status: "failed",
        expectedTxCount: 7,
        confirmedTxCount: 3,
        txHashes: [
          "0x1111111111111111111111111111111111111111111111111111111111111111"
        ]
      },
      {
        key: "CONFIGURE_ACCESS_PERMISSIONS",
        status: "pending",
        expectedTxCount: 2,
        confirmedTxCount: 0,
        txHashes: []
      },
      {
        key: "FINALIZE_AUTHORITY_MODE",
        status: "pending",
        expectedTxCount: 3,
        confirmedTxCount: 0,
        txHashes: []
      },
      {
        key: "VERIFY_DEPLOYMENT",
        status: "pending",
        expectedTxCount: 0,
        confirmedTxCount: 0,
        txHashes: []
      }
    ];

    const governanceFactoryAddress = "0x1000000000000000000000000000000000000020";

    const publicClient = {
      getTransaction: vi.fn().mockResolvedValue({ to: governanceFactoryAddress }),
      getTransactionReceipt: vi.fn().mockResolvedValue({ contractAddress: null }),
      getBytecode: vi.fn().mockResolvedValue("0x1234"),
      readContract: vi.fn(async ({ functionName, address }: { functionName: string; address: string }) => {
        const bound = boundTo(5n)(functionName);
        if (bound !== undefined) return bound;
        if (functionName === "ADMIN_ROLE") return 0n;
        if (functionName === "extensionModules") return "0x0000000000000000000000000000000000000000";
        if (functionName === "authority") return "0x1000000000000000000000000000000000000003";
        if (functionName === "lastDeploymentByCaller" && address.toLowerCase() === governanceFactoryAddress.toLowerCase()) {
          return {
            membershipToken: "0x3000000000000000000000000000000000000001",
            timelock: "0x3000000000000000000000000000000000000002",
            governor: "0x3000000000000000000000000000000000000003",
            // The legacy counter field is always zero now (counting lives inside ShiftGovernor).
            countingMultiChoice: "0x0000000000000000000000000000000000000000"
          };
        }
        if (functionName === "lastDeploymentByCaller") {
          return {
            verifierPowerToken: "0x3000000000000000000000000000000000000010",
            verifierElection: "0x3000000000000000000000000000000000000011",
            verifierManager: "0x3000000000000000000000000000000000000012",
            valuableActionRegistry: "0x3000000000000000000000000000000000000013",
            valuableActionSBT: "0x3000000000000000000000000000000000000014",
            engagements: "0x3000000000000000000000000000000000000015",
            positionManager: "0x3000000000000000000000000000000000000016",
            credentialManager: "0x3000000000000000000000000000000000000017"
          };
        }
        return true;
      }),
      simulateContract: vi.fn().mockResolvedValue({}),
      estimateContractGas: vi.fn().mockResolvedValue(21000n),
      waitForTransactionReceipt: vi.fn().mockResolvedValue({ status: "success", logs: [] })
    } as any;

    const writeContractAsync = vi.fn();

    const executor = createFactoryDeployStepExecutor({
      publicClient,
      writeContractAsync,
      deployContractAsync: vi.fn(),
      connectedAddress: "0xabc1230000000000000000000000000000000000"
    });

    const result = await executor("DEPLOY_STACK", resumedSession, makeContext());

    expect(result.txHashes?.length ?? 0).toBeGreaterThan(0);

    const calledFunctionNames = writeContractAsync.mock.calls.map(([args]) => args?.functionName);
    expect(calledFunctionNames.includes("deployLayer")).toBe(false);
  });

  it.each([
    { name: "deploys only the missing half when the factory still remembers an older community of this wallet", sameRun: false },
    { name: "reuses the layer the factory remembers when it belongs to this run", sameRun: true }
  ])("SHI-337: after the verification core, $name", async ({ sameRun }) => {
    const { verifierPowerToken, verifierElection, verifierManager, valuableActionRegistry, accessManager } = makeSession().deploymentAddresses;
    const context = makeContext();
    const verificationFactory = context.preflight.sharedInfra.verificationLayerFactory.address;
    const session = makeSession();
    for (const key of ["valuableActionSBT", "engagements", "positionManager", "credentialManager"]) delete session.deploymentAddresses[key];
    session.steps = [{ key: "DEPLOY_STACK", status: "failed", expectedTxCount: 7, confirmedTxCount: 1, txHashes: [`0x${"1".repeat(64)}`] }];
    const remembered = Object.fromEntries(
      ["verifierPowerToken", "verifierElection", "verifierManager", "valuableActionRegistry", "valuableActionSBT", "engagements", "positionManager", "credentialManager"].map(
        (key, index) => [key, `0x${(0x3010 + index).toString(16).padStart(40, "0")}`]
      )
    );
    const publicClient = {
      getTransactionCount: vi.fn().mockResolvedValue(1n),
      getTransaction: vi.fn().mockResolvedValue({ to: verificationFactory }),
      getTransactionReceipt: vi.fn().mockResolvedValue({ contractAddress: null }),
      getBytecode: vi.fn().mockResolvedValue("0x1234"),
      readContract: vi.fn(async ({ functionName, address }: { functionName: string; address: string }) => {
        const bound = boundTo(5n)(functionName);
        if (bound !== undefined) return bound;
        if (functionName === "ADMIN_ROLE") return 0n;
        if (functionName === "hasRole") return [true, 0];
        if (functionName === "authority") {
          return address === remembered.valuableActionRegistry && !sameRun ? "0x4000000000000000000000000000000000000003" : accessManager;
        }
        if (functionName === "lastDeploymentByCaller") return remembered;
        return true;
      }),
      simulateContract: vi.fn().mockResolvedValue({}),
      estimateContractGas: vi.fn().mockResolvedValue(21000n)
    } as any;
    const writeContractAsync = vi.fn().mockRejectedValue(new Error("stop here"));
    const executor = createFactoryDeployStepExecutor({
      publicClient,
      writeContractAsync,
      deployContractAsync: vi.fn(),
      connectedAddress: "0xabc1230000000000000000000000000000000000"
    });
    const run = executor("DEPLOY_STACK", session, context);
    if (sameRun) {
      await run;
      expect(writeContractAsync).not.toHaveBeenCalled();
    } else {
      await expect(run).rejects.toThrow(/stop here/);
      expect(writeContractAsync).toHaveBeenCalledTimes(1);
      const call = writeContractAsync.mock.calls[0][0];
      expect(call.functionName).toBe("deployOperations");
      expect(call.args[3]).toEqual({ verifierPowerToken, verifierElection, verifierManager, valuableActionRegistry });
    }
  });

  it("uses run-scoped addresses for FINALIZE_AUTHORITY_MODE without static lookup", async () => {
    const publicClient = {
      getContractEvents: vi.fn().mockResolvedValue(grantLogs(["0x9900000000000000000000000000000000000099"], "0x1000000000000000000000000000000000000005")),
      getTransactionReceipt: vi.fn().mockResolvedValue({ contractAddress: "0x1000000000000000000000000000000000000003" }),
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
        if (functionName === "extensionModules") return "0x0000000000000000000000000000000000000000";
        if (functionName === "authority") return "0x1000000000000000000000000000000000000003";
        if (functionName === "hasRole") {
          const account = args?.[1] as string;
          if (account.toLowerCase() === "0x1000000000000000000000000000000000000005") return [true, 0];
          return [false, 0];
        }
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
        if (functionName === "extensionModules") return "0x0000000000000000000000000000000000000000";
        if (functionName === "authority") return "0x1000000000000000000000000000000000000003";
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
        return true;
      }),
      getBytecode: vi.fn().mockResolvedValue("0x1234"),
      simulateContract: vi.fn().mockResolvedValue({}),
      estimateContractGas: vi.fn().mockResolvedValue(21000n),
      waitForTransactionReceipt: vi.fn().mockResolvedValue({ status: "success" })
    } as any;

    const writeContractAsync = vi.fn()
      .mockResolvedValueOnce("0xaaa") // grant timelock admin
      .mockResolvedValueOnce("0xbbb") // revoke coordinator
      .mockResolvedValueOnce("0xccc"); // revoke deployer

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

describe("FINALIZE_AUTHORITY_MODE branches", () => {
  const REGISTRY = "0x1000000000000000000000000000000000000001";
  const ACCESS_MANAGER = "0x1000000000000000000000000000000000000003";
  const TIMELOCK = "0x1000000000000000000000000000000000000005";
  const DEPLOYER = "0xabc1230000000000000000000000000000000000";
  const COORDINATOR = "0x2000000000000000000000000000000000000002";

  function sessionFor(mode?: string) {
    const session = makeSession();
    session.deploymentConfig = mode ? { authorityMode: mode } : undefined;
    return session;
  }

  const TIMELOCK_ROLE_IDS: Record<string, string> = {
    PROPOSER_ROLE: `0x${"11".repeat(32)}`,
    EXECUTOR_ROLE: `0x${"22".repeat(32)}`,
    CANCELLER_ROLE: `0x${"33".repeat(32)}`,
    DEFAULT_ADMIN_ROLE: `0x${"00".repeat(32)}`
  };

  /**
   * holders: lowercase address -> AccessManager ADMIN hasRole before revokes; revoked addresses flip to false.
   * timelockHolders: `${roleName}:${lowercase account}` -> TimelockController hasRole (plain bool, like OZ).
   */
  function setup(holders: Record<string, boolean>, timelockHolders: Record<string, boolean> = {}) {
    const state = { ...holders };
    const timelockState = { ...timelockHolders };
    const roleName = (id: unknown) => Object.keys(TIMELOCK_ROLE_IDS).find((name) => TIMELOCK_ROLE_IDS[name] === id) ?? String(id);
    const publicClient = {
      getContractEvents: vi.fn().mockResolvedValue(grantLogs(["0x9900000000000000000000000000000000000099"], "0x1000000000000000000000000000000000000005")),
      getTransactionReceipt: vi.fn().mockResolvedValue({ contractAddress: "0x1000000000000000000000000000000000000003" }),
      getTransactionCount: vi.fn().mockResolvedValue(5n),
      readContract: vi.fn(async ({ address, functionName, args }: { address?: string; functionName: string; args?: unknown[] }) => {
        const bound = boundTo(77n)(functionName);
        if (bound !== undefined) return bound;
        const wired = wiringReads(functionName, args);
        if (wired !== undefined) return wired;
        if (address?.toLowerCase() === TIMELOCK && functionName in TIMELOCK_ROLE_IDS) return TIMELOCK_ROLE_IDS[functionName];
        if (address?.toLowerCase() === TIMELOCK && functionName === "hasRole") {
          return Boolean(timelockState[`${roleName(args?.[0])}:${String(args?.[1]).toLowerCase()}`]);
        }
        // SHI-286: before the handoff the timelock is not yet a registry admin, so the executor must transfer it.
        if (functionName === "communityAdmins") return Boolean(timelockState.REGISTRY_ADMIN);
        if (functionName === "ADMIN_ROLE") return 0n;
        if (functionName === "extensionModules") return "0x0000000000000000000000000000000000000000";
        if (functionName === "authority") return ACCESS_MANAGER;
        // Role 16 is tracked apart from ADMIN: `approver:<account>`.
        if (functionName === "hasRole") {
          const account = String(args?.[1]).toLowerCase();
          return [Boolean(state[args?.[0] === 16n ? `approver:${account}` : account]), 0];
        }
        return true;
      }),
      getBytecode: vi.fn().mockResolvedValue("0x1234"),
      simulateContract: vi.fn().mockResolvedValue({}),
      estimateContractGas: vi.fn().mockResolvedValue(21000n),
      waitForTransactionReceipt: vi.fn().mockResolvedValue({ status: "success" })
    } as any;
    const writeContractAsync = vi.fn(async (call: any) => {
      const target = String(call.args[1]).toLowerCase();
      if (String(call.address).toLowerCase() === TIMELOCK) {
        const key = `${roleName(call.args[0])}:${target}`;
        if (call.functionName === "grantRole") timelockState[key] = true;
        if (call.functionName === "renounceRole") timelockState[key] = false;
      } else if (call.functionName === "transferCommunityAdmin") {
        timelockState.REGISTRY_ADMIN = true;
      } else {
        if (call.functionName === "revokeRole") state[target] = false;
        if (call.functionName === "grantRole") state[target] = true;
      }
      return `0x${(writeContractAsync.mock.calls.length).toString(16).padStart(64, "0")}`;
    });
    const executor = createFactoryDeployStepExecutor({
      publicClient,
      writeContractAsync: writeContractAsync as any,
      connectedAddress: DEPLOYER
    });
    return { executor, writeContractAsync };
  }

  beforeEach(() => {
    process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR = COORDINATOR;
  });

  it("admin_managed: never grants the timelock, keeps deployer ADMIN, revokes only the coordinator", async () => {
    const { executor, writeContractAsync } = setup({
      [DEPLOYER]: true,
      [COORDINATOR]: true,
      [TIMELOCK]: false
    });
    const result = await executor("FINALIZE_AUTHORITY_MODE", sessionFor("admin_managed"), makeContext());
    expect(result.txHashes ?? []).toHaveLength(2);
    const calls = writeContractAsync.mock.calls.map(([c]) => [c.functionName, String(c.args[1]).toLowerCase()]);
    // SHI-327: the admin wallet keeps the credential approver role (16) with no delay.
    expect(calls).toEqual([["revokeRole", COORDINATOR], ["grantRole", DEPLOYER]]);
    expect(writeContractAsync.mock.calls[1][0].args).toEqual([16n, DEPLOYER, 0]);
    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
  });

  it("admin_managed: sends no transactions when the coordinator no longer holds ADMIN", async () => {
    const { executor, writeContractAsync } = setup({ [DEPLOYER]: true, [`approver:${DEPLOYER}`]: true });
    const result = await executor("FINALIZE_AUTHORITY_MODE", sessionFor("admin_managed"), makeContext());
    expect(result.txHashes ?? []).toHaveLength(0);
    expect(writeContractAsync).not.toHaveBeenCalled();
    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
  });

  it("admin_managed: fails closed when the deployer lacks ADMIN", async () => {
    const { executor } = setup({ [DEPLOYER]: false });
    await expect(
      executor("FINALIZE_AUTHORITY_MODE", sessionFor("admin_managed"), makeContext())
    ).rejects.toThrow("Admin-managed finalization failed: deployer wallet does not hold admin role.");
    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
  });

  it("admin_managed: fails closed when the timelock already holds ADMIN", async () => {
    const { executor, writeContractAsync } = setup({ [DEPLOYER]: true, [TIMELOCK]: true });
    await expect(
      executor("FINALIZE_AUTHORITY_MODE", sessionFor("admin_managed"), makeContext())
    ).rejects.toThrow("Admin-managed finalization failed: timelock holds admin role.");
    expect(writeContractAsync).not.toHaveBeenCalled();
    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
  });

  it("admin_managed: revokes the coordinator persisted with the session even if the env value changed", async () => {
    const CHANGED = "0x3000000000000000000000000000000000000003";
    process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR = CHANGED;
    const { executor, writeContractAsync } = setup({
      [DEPLOYER]: true,
      [COORDINATOR]: true,
      [CHANGED]: false,
      [TIMELOCK]: false
    });
    const session = sessionFor("admin_managed");
    session.bootstrapCoordinator = COORDINATOR;
    await executor("FINALIZE_AUTHORITY_MODE", session, makeContext());
    const calls = writeContractAsync.mock.calls.map(([c]) => [c.functionName, String(c.args[1]).toLowerCase()]);
    expect(calls).toEqual([["revokeRole", COORDINATOR], ["grantRole", DEPLOYER]]);
    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
  });

  it("SHI-179 governance_managed: governor gets the timelock roles, deployer renounces timelock admin, then the AccessManager handoff", async () => {
    const { executor, writeContractAsync } = setup(
      { [DEPLOYER]: true, [COORDINATOR]: true, [TIMELOCK]: false },
      { [`DEFAULT_ADMIN_ROLE:${DEPLOYER}`]: true }
    );
    const result = await withoutWaiting(() => executor("FINALIZE_AUTHORITY_MODE", sessionFor("governance_managed"), makeContext()));
    expect(result.txHashes ?? []).toHaveLength(8);
    const calls = writeContractAsync.mock.calls.map(([c]) => [
      c.functionName,
      String(c.address).toLowerCase(),
      String(c.args[1]).toLowerCase()
    ]);
    const GOVERNOR = String(makeSession().deploymentAddresses?.governor).toLowerCase();
    expect(calls).toEqual([
      ["grantRole", TIMELOCK, GOVERNOR],
      ["grantRole", TIMELOCK, GOVERNOR],
      ["grantRole", TIMELOCK, GOVERNOR],
      ["renounceRole", TIMELOCK, DEPLOYER],
      // SHI-286: the registry admin moves to the timelock while the deployer still holds it.
      ["transferCommunityAdmin", REGISTRY, TIMELOCK],
      ["grantRole", ACCESS_MANAGER, TIMELOCK],
      ["revokeRole", ACCESS_MANAGER, COORDINATOR],
      ["revokeRole", ACCESS_MANAGER, DEPLOYER]
    ]);
    expect(writeContractAsync.mock.calls.slice(0, 3).map(([c]) => c.args[0])).toEqual([
      TIMELOCK_ROLE_IDS.PROPOSER_ROLE,
      TIMELOCK_ROLE_IDS.EXECUTOR_ROLE,
      TIMELOCK_ROLE_IDS.CANCELLER_ROLE
    ]);
    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
  });

  it("SHI-348 governance_managed: the deployer also drops a timelock role the design never gives it", async () => {
    const { executor, writeContractAsync } = setup(
      { [DEPLOYER]: true, [COORDINATOR]: false, [TIMELOCK]: false },
      { [`DEFAULT_ADMIN_ROLE:${DEPLOYER}`]: true, [`PROPOSER_ROLE:${DEPLOYER}`]: true }
    );
    await withoutWaiting(() => executor("FINALIZE_AUTHORITY_MODE", sessionFor("governance_managed"), makeContext()));
    const renounced = writeContractAsync.mock.calls.filter(([c]) => c.functionName === "renounceRole").map(([c]) => c.args);
    expect(renounced).toEqual([
      [TIMELOCK_ROLE_IDS.PROPOSER_ROLE, DEPLOYER],
      [TIMELOCK_ROLE_IDS.DEFAULT_ADMIN_ROLE, DEPLOYER]
    ]);
    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
  });

  it("SHI-179 governance_managed: resume skips timelock grants that already hold and never duplicates them", async () => {
    const GOVERNOR = String(makeSession().deploymentAddresses?.governor).toLowerCase();
    const { executor, writeContractAsync } = setup(
      { [DEPLOYER]: true, [COORDINATOR]: false, [TIMELOCK]: true },
      {
        [`PROPOSER_ROLE:${GOVERNOR}`]: true,
        [`EXECUTOR_ROLE:${GOVERNOR}`]: true,
        [`CANCELLER_ROLE:${GOVERNOR}`]: false,
        [`DEFAULT_ADMIN_ROLE:${DEPLOYER}`]: false,
        REGISTRY_ADMIN: true
      }
    );
    await withoutWaiting(() => executor("FINALIZE_AUTHORITY_MODE", sessionFor("governance_managed"), makeContext()));
    const calls = writeContractAsync.mock.calls.map(([c]) => [c.functionName, String(c.address).toLowerCase()]);
    expect(calls).toEqual([
      ["grantRole", TIMELOCK],
      ["revokeRole", ACCESS_MANAGER]
    ]);
    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
  });

  it("SHI-147: the transactions sent match the planned list for each authority mode", async () => {
    for (const mode of ["admin_managed", "governance_managed"] as const) {
      const { executor, writeContractAsync } = setup(
        { [DEPLOYER]: true, [COORDINATOR]: true, [TIMELOCK]: false },
        { [`DEFAULT_ADMIN_ROLE:${DEPLOYER}`]: true }
      );
      await withoutWaiting(() => executor("FINALIZE_AUTHORITY_MODE", sessionFor(mode), makeContext()));
      const sent = writeContractAsync.mock.calls.map(([c]) => c.functionName);
      expect(sent).toEqual(getPlannedTransactions("FINALIZE_AUTHORITY_MODE", mode, { eoaTreasury: true }).map((tx) => tx.functionName));
    }
    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
  });

  it("fails closed without sending transactions when no authority mode was persisted", async () => {
    const { executor, writeContractAsync } = setup({ [DEPLOYER]: true });
    await expect(executor("FINALIZE_AUTHORITY_MODE", sessionFor(undefined), makeContext())).rejects.toThrow(
      "Cannot finalize authority without a selected authority mode."
    );
    expect(writeContractAsync).not.toHaveBeenCalled();
    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
  });
});

describe("SHI-182: one registration path, community id only from this session's receipt", () => {
  const DEPLOYER = "0xabc1230000000000000000000000000000000000";
  const PRIOR_TX = "0x1111111111111111111111111111111111111111111111111111111111111111";

  function resumedSession() {
    const session = makeSession();
    session.communityId = undefined;
    session.steps = [
      { key: "CONFIGURE_ACCESS_PERMISSIONS", status: "failed", expectedTxCount: 2, confirmedTxCount: 1, txHashes: [PRIOR_TX] },
    ];
    return session;
  }

  function chain(options: { receipt?: { logs: unknown[] } | "unavailable"; simulate?: () => Promise<unknown>; /** The registry counter; the modules are built for 6. */ next?: bigint } = {}) {
    const receipt = options.receipt ?? registrationReceipt(6n);
    const publicClient = {
      getTransactionCount: vi.fn().mockResolvedValue(1n),
      getBytecode: vi.fn().mockResolvedValue("0x1234"),
      getTransactionReceipt:
        receipt === "unavailable"
          ? vi.fn().mockRejectedValue(new Error("receipt not found"))
          : vi.fn().mockResolvedValue(receipt),
      readContract: vi.fn(async ({ functionName, args }: { functionName: string; args?: unknown[] }) => {
        const bound = boundTo(6n, undefined, options.next ?? 6n)(functionName);
        if (bound !== undefined) return bound;
        if (functionName === "extensionModules") return "0x0000000000000000000000000000000000000000"; // fresh run
        if (functionName === "callAllowed") return false; // fresh run: the treasury cannot publish work offers yet
        if (functionName === "juryRandomness") return "0x0000000000000000000000000000000000000000"; // fresh run: no provider yet
        const wired = wiringReads(functionName, args);
        if (wired !== undefined) return wired;
        if (functionName === "ADMIN_ROLE") return 0n;
        if (functionName === "authority") return "0x1000000000000000000000000000000000000003";
        if (functionName === "hasRole") return [true, 0];
        if (functionName === "supportedTokens") return false; // fresh run: USDC is not routable yet
        if (functionName === "stockProviders") return false; // fresh run: housing is not connected to the store yet
        return true;
      }),
      simulateContract: vi.fn(options.simulate ?? (async () => ({}))),
      estimateContractGas: vi.fn().mockResolvedValue(21000n),
      waitForTransactionReceipt: vi.fn().mockResolvedValue({ status: "success", logs: [] }),
    } as any;
    const writeContractAsync = vi.fn().mockResolvedValue("0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd");
    const executor = createFactoryDeployStepExecutor({ publicClient, writeContractAsync, connectedAddress: DEPLOYER });
    return { executor, writeContractAsync, publicClient };
  }

  it("stops with the node's reason and sends nothing when bootstrapCommunity cannot be simulated", async () => {
    const { executor, writeContractAsync } = chain({
      simulate: async () => {
        throw new Error("execution reverted: InvalidVerifierParams");
      },
    });

    await expect(executor("CONFIGURE_ACCESS_PERMISSIONS", makeSession(), makeContext())).rejects.toThrow(
      /InvalidVerifierParams/,
    );
    expect(writeContractAsync).not.toHaveBeenCalled();
  });

  it("rejects a fresh bootstrap whose receipt has no CommunityRegistered event instead of assuming the id", async () => {
    const { executor } = chain({ receipt: { logs: [] } });
    const session = makeSession();
    session.communityId = undefined;

    await expect(executor("CONFIGURE_ACCESS_PERMISSIONS", session, makeContext())).rejects.toThrow(
      /registration receipt/i,
    );
  });

  it("uses the id from the fresh bootstrap's own receipt", async () => {
    const { executor, publicClient } = chain();
    publicClient.waitForTransactionReceipt = vi.fn().mockResolvedValue(registrationReceipt(6n));
    const session = makeSession();
    session.communityId = undefined;

    const result = await executor("CONFIGURE_ACCESS_PERMISSIONS", session, makeContext());

    expect(result.communityId).toBe(6);
  });

  it("SHI-147: a fresh CONFIGURE_ACCESS_PERMISSIONS sends exactly the planned transactions", async () => {
    const { executor, writeContractAsync, publicClient } = chain();
    publicClient.waitForTransactionReceipt = vi.fn().mockResolvedValue(registrationReceipt(6n));
    const session = makeSession();
    session.communityId = undefined;

    await executor("CONFIGURE_ACCESS_PERMISSIONS", session, makeContext());

    expect(writeContractAsync.mock.calls.map(([c]) => c.functionName)).toEqual(
      getPlannedTransactions("CONFIGURE_ACCESS_PERMISSIONS", undefined, { eoaTreasury: true }).map((tx) => tx.functionName)
    );
  });

  it("SHI-203: a filled initialization form adds one planned bootstrapInitialization transaction with the parsed config", async () => {
    const member = "0x4444444444444444444444444444444444444444";
    const verifier = "0x5555555555555555555555555555555555555555";
    const { executor, writeContractAsync, publicClient } = chain();
    publicClient.waitForTransactionReceipt = vi.fn().mockResolvedValue(registrationReceipt(6n));
    const session = makeSession();
    session.communityId = undefined;
    const context = makeContext();
    Object.assign(context.config, {
      initialMembersCsv: `${member}:25`,
      initialVerifiersCsv: verifier,
      includeStarterAction: true
    });

    await executor("CONFIGURE_ACCESS_PERMISSIONS", session, context);

    const sent = writeContractAsync.mock.calls.map(([c]) => c);
    expect(sent.map((c) => c.functionName)).toEqual(
      getPlannedTransactions("CONFIGURE_ACCESS_PERMISSIONS", undefined, { initialization: true, eoaTreasury: true }).map((tx) => tx.functionName)
    );
    const init = sent.find((c) => c.functionName === "bootstrapInitialization");
    const cfg = init.args[1];
    expect(cfg.communityId).toBe(6n);
    expect(cfg.members).toEqual([member]);
    expect(cfg.memberAmounts).toEqual([25n * 10n ** 18n]);
    expect(cfg.verifiers).toEqual([verifier]);
    expect(cfg.verifierWeights).toEqual([1n]);
    expect(cfg.actions).toHaveLength(1);
  });

  it("SHI-231: mints the deployer and every founder the same amount in one bootstrapInitialization call, before the handoff", async () => {
    const founderA = "0x4444444444444444444444444444444444444444";
    const founderB = "0x5555555555555555555555555555555555555555";
    const { executor, writeContractAsync, publicClient } = chain();
    publicClient.waitForTransactionReceipt = vi.fn().mockResolvedValue(registrationReceipt(6n));
    const session = makeSession();
    session.communityId = undefined;
    const context = makeContext();
    Object.assign(context.config, { founderWalletsCsv: `${founderA},${founderB}`, initialTokenAmount: "1000" });

    await executor("CONFIGURE_ACCESS_PERMISSIONS", session, context);

    const sent = writeContractAsync.mock.calls.map(([c]) => c);
    expect(sent.map((c) => c.functionName)).toEqual(
      getPlannedTransactions("CONFIGURE_ACCESS_PERMISSIONS", "governance_managed", {
        initialization: true,
        founderAdmissions: 2,
        eoaTreasury: true
      }).map((tx) => tx.functionName)
    );
    const inits = sent.filter((c) => c.functionName === "bootstrapInitialization");
    expect(inits).toHaveLength(1);
    const cfg = inits[0].args[1];
    expect(cfg.members).toEqual([session.deployerAddress, founderA, founderB]);
    expect(cfg.memberAmounts).toEqual([1000n * 10n ** 18n, 1000n * 10n ** 18n, 1000n * 10n ** 18n]);
  });

  it("SHI-236: admits the deployer and every founder as members (one bootstrapMembership each) before the handoff", async () => {
    const founderA = "0x4444444444444444444444444444444444444444";
    const founderB = "0x5555555555555555555555555555555555555555";
    const { executor, writeContractAsync, publicClient } = chain();
    publicClient.waitForTransactionReceipt = vi.fn().mockResolvedValue(registrationReceipt(6n));
    const session = makeSession();
    session.communityId = undefined;
    const context = makeContext();
    // the deployer listed as a founder must not be admitted twice
    Object.assign(context.config, {
      founderWalletsCsv: `${founderA},${session.deployerAddress},${founderB}`,
      initialTokenAmount: "1000"
    });

    await executor("CONFIGURE_ACCESS_PERMISSIONS", session, context);

    const sent = writeContractAsync.mock.calls.map(([c]) => c);
    const admissions = sent.filter((c) => c.functionName === "bootstrapMembership");
    expect(admissions.map((c) => c.args[1].founder.toLowerCase())).toEqual(
      [session.deployerAddress, founderA, founderB].map((a) => a.toLowerCase())
    );
    expect(sent.map((c) => c.functionName)).toEqual(
      getPlannedTransactions("CONFIGURE_ACCESS_PERMISSIONS", undefined, { initialization: true, founderAdmissions: 2, eoaTreasury: true }).map(
        (tx) => tx.functionName
      )
    );
    expect(sent.findIndex((c) => c.functionName === "bootstrapInitialization")).toBeGreaterThan(
      sent.map((c) => c.functionName).lastIndexOf("bootstrapMembership")
    );
  });

  it("recovers the community id from the prior receipt, ignoring a counter that is ahead", async () => {
    const { executor, writeContractAsync } = chain({ receipt: registrationReceipt(6n), next: 8n });

    const result = await executor("CONFIGURE_ACCESS_PERMISSIONS", resumedSession(), makeContext());

    expect(result.communityId).toBe(6);
    expect(writeContractAsync.mock.calls.map(([call]) => call.functionName)).not.toContain("bootstrapCommunity");
  });

  it("stops with a retryable error and sends nothing when the prior receipt is unavailable", async () => {
    const { executor, writeContractAsync } = chain({ receipt: "unavailable" });

    await expect(executor("CONFIGURE_ACCESS_PERMISSIONS", resumedSession(), makeContext())).rejects.toThrow(
      /registration receipt/i,
    );
    expect(writeContractAsync).not.toHaveBeenCalled();
  });

  it("stops and sends nothing when the prior receipt carries no CommunityRegistered event", async () => {
    const { executor, writeContractAsync } = chain({ receipt: { logs: [] } });

    await expect(executor("CONFIGURE_ACCESS_PERMISSIONS", resumedSession(), makeContext())).rejects.toThrow(
      /registration receipt/i,
    );
    expect(writeContractAsync).not.toHaveBeenCalled();
  });

  describe("FINALIZE_AUTHORITY_MODE refuses to revoke while the wiring is incomplete", () => {
    function finalizeChain(reads: { modules?: Record<string, string>; revenue?: bigint[]; workOffers?: string; callAllowed?: (target: unknown) => boolean; tokenAllowed?: (target: unknown) => boolean }) {
      const publicClient = {
        getTransactionCount: vi.fn().mockResolvedValue(5n),
        getBytecode: vi.fn().mockResolvedValue("0x1234"),
        readContract: vi.fn(async ({ functionName, args }: { functionName: string; args?: unknown[] }) => {
          const bound = boundTo(77n)(functionName);
          if (bound !== undefined) return bound;
          if (functionName === "getCommunityModules") return reads.modules ?? wiringReads(functionName);
          if (functionName === "getRevenuePolicy") return reads.revenue ?? wiringReads(functionName);
          if (functionName === "extensionModules") return reads.workOffers ?? wiringReads(functionName);
          if (functionName === "callAllowed") return reads.callAllowed?.(args?.[0]) ?? true;
          if (functionName === "tokenAllowed") return reads.tokenAllowed?.(args?.[0]) ?? false;
          const wired = wiringReads(functionName, args);
          if (wired !== undefined) return wired;
          if (functionName === "ADMIN_ROLE") return 0n;
          if (functionName === "authority") return "0x1000000000000000000000000000000000000003";
          if (functionName === "hasRole") return [true, 0];
          return true;
        }),
        simulateContract: vi.fn().mockResolvedValue({}),
        estimateContractGas: vi.fn().mockResolvedValue(21000n),
        waitForTransactionReceipt: vi.fn().mockResolvedValue({ status: "success" }),
      } as any;
      const writeContractAsync = vi.fn().mockResolvedValue("0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee");
      const executor = createFactoryDeployStepExecutor({ publicClient, writeContractAsync, connectedAddress: DEPLOYER });
      return { executor, writeContractAsync };
    }

    for (const mode of ["admin_managed", "governance_managed"]) {
      it(`${mode}: names the unregistered modules and revokes nothing`, async () => {
        const zero = "0x0000000000000000000000000000000000000000";
        const { executor, writeContractAsync } = finalizeChain({
          modules: new Proxy({}, { get: (_t, key) => (key === "governor" ? zero : "0x4000000000000000000000000000000000000001") }),
        });
        const session = makeSession();
        session.deploymentConfig = { authorityMode: mode };

        await expect(executor("FINALIZE_AUTHORITY_MODE", session, makeContext())).rejects.toThrow(/modules not registered \(.*governor/);
        expect(writeContractAsync).not.toHaveBeenCalled();
      });

      it(`${mode}: SHI-172 blocks completion when the persisted projectFactory is not registered`, async () => {
        const zero = "0x0000000000000000000000000000000000000000";
        const expected = expectedModules();
        const { executor, writeContractAsync } = finalizeChain({
          modules: new Proxy({}, { get: (_t, key) => (key === "projectFactory" ? zero : expected[key as string]) }),
        });
        const session = makeSession();
        session.deploymentConfig = { authorityMode: mode };

        await expect(executor("FINALIZE_AUTHORITY_MODE", session, makeContext())).rejects.toThrow(/modules not registered \(.*projectFactory/);
        expect(writeContractAsync).not.toHaveBeenCalled();
      });

      it(`${mode}: names a module registered at a different address and revokes nothing`, async () => {
        const expected = expectedModules();
        const other = "0x5000000000000000000000000000000000000005";
        const { executor, writeContractAsync } = finalizeChain({
          modules: new Proxy({}, { get: (_t, key) => (key === "timelock" ? other : expected[key as string]) }),
        });
        const session = makeSession();
        session.deploymentConfig = { authorityMode: mode };

        await expect(executor("FINALIZE_AUTHORITY_MODE", session, makeContext())).rejects.toThrow(
          /modules registered at a different address \(.*timelock/,
        );
        expect(writeContractAsync).not.toHaveBeenCalled();
      });

      it(`${mode}: accepts the expected addresses regardless of letter case`, async () => {
        const expected = expectedModules();
        const { executor } = finalizeChain({
          modules: new Proxy({}, { get: (_t, key) => (typeof expected[key as string] === "string" ? expected[key as string].toUpperCase().replace("0X", "0x") : undefined) }),
        });
        const session = makeSession();
        session.deploymentConfig = { authorityMode: mode };

        // The mocked role reads fail later in finalization; only the wiring guard is under test here.
        const outcome = await executor("FINALIZE_AUTHORITY_MODE", session, makeContext()).then(
          () => "",
          (error: Error) => error.message,
        );
        expect(outcome).not.toMatch(/wiring is incomplete/);
      });

      it(`${mode}: names the missing revenue policy and revokes nothing`, async () => {
        const { executor, writeContractAsync } = finalizeChain({ revenue: [0n, 0n, 0n, 0n] });
        const session = makeSession();
        session.deploymentConfig = { authorityMode: mode };

        await expect(executor("FINALIZE_AUTHORITY_MODE", session, makeContext())).rejects.toThrow(/revenue policy not set/);
        expect(writeContractAsync).not.toHaveBeenCalled();
      });

      it(`${mode}: SHI-337 names the missing work offers or treasury wiring and revokes nothing`, async () => {
        const run = async (reads: Parameters<typeof finalizeChain>[0]) => {
          const { executor, writeContractAsync } = finalizeChain(reads);
          const session = makeSession();
          session.deploymentConfig = { authorityMode: mode };
          const message = await executor("FINALIZE_AUTHORITY_MODE", session, makeContext()).then(() => "", (e: Error) => e.message);
          expect(writeContractAsync).not.toHaveBeenCalled();
          return message;
        };
        expect(await run({ workOffers: "0x0000000000000000000000000000000000000000" })).toMatch(/wiring is incomplete \(work offers module not registered\)/);
        const { workOffers, revenueRouter } = makeSession().deploymentAddresses;
        expect(await run({ callAllowed: (target) => target !== workOffers })).toMatch(
          /wiring is incomplete \(treasury not allowed to publish work offers\)/
        );
        // SHI-352
        expect(await run({ callAllowed: (target) => target !== revenueRouter })).toMatch(
          /wiring is incomplete \(treasury not allowed to collect its sales revenue\)/
        );
        // Registered, but the guard refuses calls to an allowed token
        expect(await run({ tokenAllowed: (target) => target === revenueRouter })).toMatch(
          /wiring is incomplete \(treasury not allowed to collect its sales revenue\)/
        );
      });
    }
  });
});

describe("SHI-170: a reverting gas estimate stops the step before signing", () => {
  const DEPLOYER = "0xabc1230000000000000000000000000000000000";

  function chain(estimate: (functionName: string) => Promise<bigint>) {
    const publicClient = {
      getTransactionCount: vi.fn().mockResolvedValue(1n),
      getBytecode: vi.fn().mockResolvedValue("0x1234"),
      readContract: vi.fn(async ({ functionName, args }: { functionName: string; args?: unknown[] }) => {
        const bound = boundTo(1n)(functionName);
        if (bound !== undefined) return bound;
        const wired = wiringReads(functionName, args);
        if (wired !== undefined) return wired;
        if (functionName === "ADMIN_ROLE") return 0n;
        if (functionName === "extensionModules") return "0x0000000000000000000000000000000000000000";
        if (functionName === "authority") return "0x1000000000000000000000000000000000000003";
        if (functionName === "hasRole") return [true, 0];
        return true;
      }),
      simulateContract: vi.fn().mockResolvedValue({}),
      estimateContractGas: vi.fn(async ({ functionName }: { functionName: string }) => estimate(functionName)),
      waitForTransactionReceipt: vi.fn().mockResolvedValue(registrationReceipt(1n)),
    } as any;
    const writeContractAsync = vi.fn().mockResolvedValue("0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee");
    const executor = createFactoryDeployStepExecutor({ publicClient, writeContractAsync, connectedAddress: DEPLOYER });
    return { executor, publicClient, writeContractAsync };
  }

  const run = (executor: ReturnType<typeof chain>["executor"]) =>
    executor("CONFIGURE_ACCESS_PERMISSIONS", makeSession(), makeContext());

  it("names the function and says 'function not found' when the call returns no data, and sends nothing", async () => {
    const { executor, writeContractAsync } = chain(async () => {
      throw new Error('The contract function "bootstrapCommunity" returned no data ("0x").');
    });

    await expect(run(executor)).rejects.toThrow(/bootstrapCommunity.*function not found on 0x[0-9a-fA-F]{40}/);
    expect(writeContractAsync).not.toHaveBeenCalled();
  });

  it("surfaces the decoded revert name and sends nothing", async () => {
    const { executor, writeContractAsync } = chain(async () => {
      throw new Error('The contract function "bootstrapCommunity" reverted with the following reason: InvalidVerifierParams');
    });

    await expect(run(executor)).rejects.toThrow(/bootstrapCommunity.*InvalidVerifierParams/);
    expect(writeContractAsync).not.toHaveBeenCalled();
  });

  it("stops on a non-revert estimate failure too (no legacy fallback gas) and sends nothing", async () => {
    const { executor, writeContractAsync } = chain(async () => {
      throw new Error("HTTP request failed");
    });

    await expect(run(executor)).rejects.toThrow(/bootstrapCommunity.*HTTP request failed/);
    expect(writeContractAsync).not.toHaveBeenCalled();
  });

  it("keeps the +20% margin on a normal estimate", async () => {
    const { executor, writeContractAsync } = chain(async () => 100_000n);

    await run(executor);

    const call = writeContractAsync.mock.calls.find(([a]) => a?.functionName === "bootstrapCommunity")?.[0];
    expect(call.gas).toBe(120_000n);
  });

  it("never exceeds the per-transaction gas cap", async () => {
    const { executor, writeContractAsync } = chain(async () => 20_000_000n);

    await run(executor);

    const call = writeContractAsync.mock.calls.find(([a]) => a?.functionName === "bootstrapCommunity")?.[0];
    expect(call.gas).toBe(16_777_216n);
  });

  it("uses the gas cap of the connected network (SHI-349)", async () => {
    for (const [estimate, gas] of [[20_000_000n, 24_000_000n], [30_000_000n, 32_000_000n]]) {
      const { executor, publicClient, writeContractAsync } = chain(async () => estimate);
      publicClient.chain = { id: 421614 };
      await run(executor);
      const call = writeContractAsync.mock.calls.find(([a]) => a?.functionName === "bootstrapCommunity")?.[0];
      expect(call.gas).toBe(gas);
    }
  });
});

describe("commerce wiring in CONFIGURE_ACCESS_PERMISSIONS (SHI-290/SHI-295)", () => {
  const COORDINATOR = "0x2000000000000000000000000000000000000002";
  const ROUTER = "0x1000000000000000000000000000000000000016";
  const TOKEN = "0x2222222222222222222222222222222222222222"; // the configured stablecoin the store sells in
  const CATALOG = "0x1000000000000000000000000000000000000034";
  const HOUSING = "0x1000000000000000000000000000000000000032";
  const DISPUTES = "0x1000000000000000000000000000000000000031";
  const MARKETPLACE = "0x1000000000000000000000000000000000000017";
  const ARBITRATOR = "0x3000000000000000000000000000000000000009";
  const ZERO = "0x0000000000000000000000000000000000000000";

  async function configure(chain: { routable?: boolean; provider?: boolean; receiver?: string; arbitrator?: string }, arbitratorConfig?: string) {
    process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR = COORDINATOR;
    const publicClient = {
      getTransactionCount: vi.fn().mockResolvedValue(1n),
      getBytecode: vi.fn().mockResolvedValue("0x1234"),
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
        const bound = boundTo(1n)(functionName);
        if (bound !== undefined) return bound;
        if (functionName === "ADMIN_ROLE") return 0n;
        if (functionName === "extensionModules") return "0x0000000000000000000000000000000000000000";
        if (functionName === "authority") return "0x1000000000000000000000000000000000000003";
        if (functionName === "hasRole") return [true, 0];
        if (functionName === "supportedTokens") return Boolean(chain.routable);
        if (functionName === "stockProviders") return Boolean(chain.provider);
        if (functionName === "disputeReceiver") return chain.receiver ?? ZERO;
        if (functionName === "arbitrator") return chain.arbitrator ?? ZERO;
        return true;
      }),
      simulateContract: vi.fn().mockResolvedValue({}),
      estimateContractGas: vi.fn().mockResolvedValue(21000n),
      waitForTransactionReceipt: vi.fn().mockResolvedValue(registrationReceipt(1n))
    } as any;
    const writeContractAsync = vi.fn().mockResolvedValue(`0x${"a".repeat(64)}`);
    const executor = createFactoryDeployStepExecutor({
      publicClient,
      writeContractAsync,
      deployContractAsync: vi.fn(),
      connectedAddress: "0xabc1230000000000000000000000000000000000"
    });
    const context = makeContext();
    if (arbitratorConfig !== undefined) context.config.commerceArbitrator = arbitratorConfig;
    await executor("CONFIGURE_ACCESS_PERMISSIONS", makeSession(), context);
    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
    return writeContractAsync.mock.calls
      .map(([call]: any[]) => call)
      .filter((call) => ["setSupportedToken", "setStockProvider", "setDisputeReceiver", "setArbitrator"].includes(call.functionName))
      .map((call) => [call.address, call.functionName, ...call.args]);
  }

  it("makes USDC routable, connects housing to the store and wires the Marketplace as dispute receiver, with no arbitrator by default", async () => {
    expect(await configure({})).toEqual([
      [ROUTER, "setSupportedToken", TOKEN, true],
      [CATALOG, "setStockProvider", HOUSING, true],
      [DISPUTES, "setDisputeReceiver", MARKETPLACE]
    ]);
  });

  it("sends nothing that the chain already shows", async () => {
    expect(await configure({ routable: true, provider: true, receiver: MARKETPLACE })).toEqual([]);
  });

  it("sets the arbitrator only when one was configured", async () => {
    expect(await configure({ routable: true, provider: true, receiver: MARKETPLACE }, ARBITRATOR)).toEqual([
      [DISPUTES, "setArbitrator", ARBITRATOR, "0x"]
    ]);
    expect(await configure({ routable: true, provider: true, receiver: MARKETPLACE, arbitrator: ARBITRATOR }, ARBITRATOR)).toEqual([]);
  });
});

describe("investor wiring in CONFIGURE_ACCESS_PERMISSIONS (SHI-333)", () => {
  const COORDINATOR = "0x2000000000000000000000000000000000000002";
  const ROUTER = "0x1000000000000000000000000000000000000016";
  const MARKETPLACE = "0x1000000000000000000000000000000000000017";
  const REGISTRY = "0x1000000000000000000000000000000000000029";
  const MANAGER = "0x1000000000000000000000000000000000000030";
  const APPROVAL = "0x1000000000000000000000000000000000000037";
  const ARBITRATOR = "0x3000000000000000000000000000000000000009";
  const ZERO = "0x0000000000000000000000000000000000000000";
  const INVESTOR_WRITES = ["setInvestorApproval", "setRevenueRouter", "setCohortManager", "setArbitrator"];

  type Chain = { registryApproval?: string; registryRouter?: string; registryManager?: string; marketApproval?: string; arbitrator?: string };

  async function configure(chain: Chain, investmentArbitrator?: string) {
    process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR = COORDINATOR;
    const publicClient = {
      getTransactionCount: vi.fn().mockResolvedValue(1n),
      getBytecode: vi.fn().mockResolvedValue("0x1234"),
      readContract: vi.fn(async ({ address, functionName }: { address: string; functionName: string }) => {
        const bound = boundTo(1n)(functionName);
        if (bound !== undefined) return bound;
        const at = address.toLowerCase();
        if (functionName === "ADMIN_ROLE") return 0n;
        if (functionName === "extensionModules") return "0x0000000000000000000000000000000000000000";
        if (functionName === "authority") return "0x1000000000000000000000000000000000000003";
        if (functionName === "hasRole") return [true, 0];
        if (functionName === "disputeReceiver") return MARKETPLACE;
        if (functionName === "investorApproval") {
          return at === REGISTRY.toLowerCase() ? chain.registryApproval ?? ZERO : chain.marketApproval ?? ZERO;
        }
        if (functionName === "revenueRouter") return chain.registryRouter ?? ZERO;
        if (functionName === "cohortManager") return chain.registryManager ?? ZERO;
        if (functionName === "arbitrator") return at === MANAGER.toLowerCase() ? chain.arbitrator ?? ZERO : ZERO;
        return true;
      }),
      simulateContract: vi.fn().mockResolvedValue({}),
      estimateContractGas: vi.fn().mockResolvedValue(21000n),
      waitForTransactionReceipt: vi.fn().mockResolvedValue(registrationReceipt(1n))
    } as any;
    const writeContractAsync = vi.fn().mockResolvedValue(`0x${"a".repeat(64)}`);
    const executor = createFactoryDeployStepExecutor({
      publicClient,
      writeContractAsync,
      deployContractAsync: vi.fn(),
      connectedAddress: "0xabc1230000000000000000000000000000000000"
    });
    const context = makeContext();
    if (investmentArbitrator !== undefined) context.config.investmentArbitrator = investmentArbitrator;
    await executor("CONFIGURE_ACCESS_PERMISSIONS", makeSession(), context);
    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
    return writeContractAsync.mock.calls
      .map(([call]: any[]) => call)
      .filter((call) => INVESTOR_WRITES.includes(call.functionName))
      .map((call) => [call.address, call.functionName, ...call.args]);
  }

  const WIRED: Chain = { registryApproval: APPROVAL, registryRouter: ROUTER, registryManager: MANAGER, marketApproval: APPROVAL };

  it("points the registry at the router, the cohort manager and the approval contract, and the Marketplace at the approval contract", async () => {
    expect(await configure({})).toEqual([
      [REGISTRY, "setInvestorApproval", APPROVAL],
      [REGISTRY, "setRevenueRouter", ROUTER],
      [REGISTRY, "setCohortManager", MANAGER],
      [MARKETPLACE, "setInvestorApproval", APPROVAL]
    ]);
  });

  it("sends nothing that the chain already shows, and never sets an approval contract twice", async () => {
    expect(await configure(WIRED)).toEqual([]);
    // An approval contract already set (even another one) is left alone: the setter is one-shot on chain.
    expect(await configure({ ...WIRED, registryApproval: ARBITRATOR, marketApproval: ARBITRATOR })).toEqual([]);
  });

  it("grants the Marketplace INVESTOR_APPROVAL_OBJECTION_ROLE (22) in the access bootstrap", async () => {
    process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR = COORDINATOR;
    const writeContractAsync = vi.fn().mockResolvedValue(`0x${"a".repeat(64)}`);
    const executor = createFactoryDeployStepExecutor({
      publicClient: {
        getTransactionCount: vi.fn().mockResolvedValue(1n),
        getBytecode: vi.fn().mockResolvedValue("0x1234"),
        readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
          const bound = boundTo(1n)(functionName);
          if (bound !== undefined) return bound;
          if (functionName === "ADMIN_ROLE") return 0n;
          if (functionName === "extensionModules") return "0x0000000000000000000000000000000000000000";
          if (functionName === "authority") return "0x1000000000000000000000000000000000000003";
          if (functionName === "hasRole") return [true, 0];
          return true;
        }),
        simulateContract: vi.fn().mockResolvedValue({}),
        estimateContractGas: vi.fn().mockResolvedValue(21000n),
        waitForTransactionReceipt: vi.fn().mockResolvedValue(registrationReceipt(1n))
      } as any,
      writeContractAsync,
      deployContractAsync: vi.fn(),
      connectedAddress: "0xabc1230000000000000000000000000000000000"
    });
    await executor("CONFIGURE_ACCESS_PERMISSIONS", makeSession(), makeContext());
    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
    const access = writeContractAsync.mock.calls.map(([call]: any[]) => call).find((call) => call.functionName === "bootstrapAccessAndRuntime");
    const [, assignments, grants] = access.args;
    expect(grants).toContainEqual({ role: 22, account: MARKETPLACE, executionDelay: 0 });
    const approvalRows = assignments.filter((row: { target: string }) => row.target === APPROVAL);
    expect(approvalRows).toEqual([{ target: APPROVAL, selectors: [toFunctionSelector("openObjection(bytes32,uint64)")], role: 22 }]);
  });

  it("sets the investment arbitrator only when one was configured", async () => {
    expect(await configure(WIRED, ARBITRATOR)).toEqual([[MANAGER, "setArbitrator", ARBITRATOR, "0x"]]);
    expect(await configure({ ...WIRED, arbitrator: ARBITRATOR }, ARBITRATOR)).toEqual([]);
  });

  it("bootstraps the community with the configured investor cap and work share, 50% and 50/50 by default", async () => {
    process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR = COORDINATOR;
    const run = async (overrides: Record<string, unknown>) => {
      const writeContractAsync = vi.fn().mockResolvedValue(`0x${"a".repeat(64)}`);
      const executor = createFactoryDeployStepExecutor({
        publicClient: {
          getTransactionCount: vi.fn().mockResolvedValue(1n),
          getBytecode: vi.fn().mockResolvedValue("0x1234"),
          readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
            const bound = boundTo(1n)(functionName);
            if (bound !== undefined) return bound;
            if (functionName === "ADMIN_ROLE") return 0n;
            if (functionName === "extensionModules") return "0x0000000000000000000000000000000000000000";
            if (functionName === "authority") return "0x1000000000000000000000000000000000000003";
            if (functionName === "hasRole") return [true, 0];
            return true;
          }),
          simulateContract: vi.fn().mockResolvedValue({}),
          estimateContractGas: vi.fn().mockResolvedValue(21000n),
          waitForTransactionReceipt: vi.fn().mockResolvedValue(registrationReceipt(1n))
        } as any,
        writeContractAsync,
        deployContractAsync: vi.fn(),
        connectedAddress: "0xabc1230000000000000000000000000000000000"
      });
      const context = makeContext();
      Object.assign(context.config, overrides);
      await executor("CONFIGURE_ACCESS_PERMISSIONS", { ...makeSession(), communityId: undefined }, context);
      const call = writeContractAsync.mock.calls.map(([c]: any[]) => c).find((c) => c.functionName === "bootstrapCommunity");
      return call.args[4];
    };
    expect(await run({})).toMatchObject({ investorShareCapBps: 5000, workShareBps: 5000 });
    expect(await run({ investorShareCapBps: 2500, workShareBps: 8000 })).toMatchObject({ investorShareCapBps: 2500, workShareBps: 8000 });
    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
  });
});

describe("work offers wiring in CONFIGURE_ACCESS_PERMISSIONS (SHI-337)", () => {
  const COORDINATOR = "0x2000000000000000000000000000000000000002";
  const REGISTRY = "0x1000000000000000000000000000000000000001";
  const ADAPTER = "0x1000000000000000000000000000000000000014";
  const OFFERS = "0x1000000000000000000000000000000000000038";
  const ARBITRATOR = "0x3000000000000000000000000000000000000009";
  const ZERO = "0x0000000000000000000000000000000000000000";
  const KEY = keccak256(stringToBytes("workOffers"));
  const PUBLISH = toFunctionSelector("publish(uint256,address,uint256,uint32,address,string)");
  const ROUTER = makeSession().deploymentAddresses.revenueRouter;
  const WITHDRAW = toFunctionSelector("withdrawTreasury(address,uint256,address)");

  async function configure(
    chain: { registered?: string; allowed?: boolean; arbitrator?: string; collects?: boolean },
    options: { arbitrator?: string; session?: ReturnType<typeof makeSession> } = {}
  ) {
    process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR = COORDINATOR;
    const publicClient = {
      getTransactionCount: vi.fn().mockResolvedValue(1n),
      getBytecode: vi.fn().mockResolvedValue("0x1234"),
      readContract: vi.fn(async ({ address, functionName, args }: { address: string; functionName: string; args?: unknown[] }) => {
        const bound = boundTo(1n)(functionName);
        if (bound !== undefined) return bound;
        if (functionName === "ADMIN_ROLE") return 0n;
        if (functionName === "authority") return "0x1000000000000000000000000000000000000003";
        if (functionName === "hasRole") return [true, 0];
        if (functionName === "extensionModules") return args?.[1] === KEY ? chain.registered ?? ZERO : ZERO;
        if (functionName === "callAllowed" && args?.[0] === ROUTER) return args?.[1] === WITHDRAW && Boolean(chain.collects);
        if (functionName === "callAllowed") return args?.[0] === OFFERS && args?.[1] === PUBLISH && Boolean(chain.allowed);
        if (functionName === "arbitrator") return address === OFFERS ? chain.arbitrator ?? ZERO : ZERO;
        if (functionName === "lastDeploymentByCaller") {
          const a = makeSession().deploymentAddresses;
          return [a.requestHub, a.draftsManager, a.membershipInvites, a.workOffers, a.juryRandomness];
        }
        return true;
      }),
      simulateContract: vi.fn().mockResolvedValue({}),
      estimateContractGas: vi.fn().mockResolvedValue(21000n),
      waitForTransactionReceipt: vi.fn().mockResolvedValue(registrationReceipt(1n))
    } as any;
    const writeContractAsync = vi.fn().mockResolvedValue(`0x${"a".repeat(64)}`);
    const executor = createFactoryDeployStepExecutor({
      publicClient,
      writeContractAsync,
      deployContractAsync: vi.fn(),
      connectedAddress: "0xabc1230000000000000000000000000000000000"
    });
    const context = makeContext();
    if (options.arbitrator !== undefined) context.config.workOffersArbitrator = options.arbitrator;
    const addresses: Record<string, string>[] = [];
    context.onDeploymentAddresses = (patch: Record<string, string>) => addresses.push(patch);
    await executor("CONFIGURE_ACCESS_PERMISSIONS", options.session ?? makeSession(), context);
    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
    const calls = writeContractAsync.mock.calls.map(([call]: any[]) => call);
    return {
      addresses,
      access: calls.find((call) => call.functionName === "bootstrapAccessAndRuntime"),
      collection: calls
        .filter((call) => call.address === ADAPTER && call.args?.includes(ROUTER))
        .map((call) => [call.functionName, ...call.args]),
      writes: calls
        .filter((call) => call.args?.includes(OFFERS) || call.address === OFFERS)
        .map((call) => [call.address, call.functionName, ...call.args])
    };
  }

  it("registers the module and allows the treasury to publish, with no arbitrator by default", async () => {
    expect((await configure({})).writes).toEqual([
      [REGISTRY, "setExtensionModule", 1n, KEY, OFFERS],
      [ADAPTER, "setCallAllowed", OFFERS, PUBLISH, true]
    ]);
  });

  it("SHI-352: lets the Safe collect its sales revenue, once, without making the router a destination", async () => {
    expect((await configure({})).collection).toEqual([["setCallAllowed", ROUTER, WITHDRAW, true]]);
    expect((await configure({ collects: true })).collection).toEqual([]);
  });

  it("resumes an interrupted run sending only what the chain does not show yet", async () => {
    expect((await configure({ registered: OFFERS })).writes).toEqual([[ADAPTER, "setCallAllowed", OFFERS, PUBLISH, true]]);
    expect((await configure({ registered: OFFERS, allowed: true })).writes).toEqual([]);
  });

  it("recovers the module address from the factory when the session lost it", async () => {
    const session = makeSession();
    delete session.deploymentAddresses.workOffers;
    const { writes, addresses } = await configure({}, { session });
    expect(writes[0]).toEqual([REGISTRY, "setExtensionModule", 1n, KEY, OFFERS]);
    expect(addresses).toContainEqual(expect.objectContaining({ workOffers: OFFERS }));
  });

  it("sets the arbitrator only when one was configured", async () => {
    const wired = { registered: OFFERS, allowed: true };
    expect((await configure(wired, { arbitrator: ARBITRATOR })).writes).toEqual([[OFFERS, "setArbitrator", ARBITRATOR, "0x"]]);
    expect((await configure({ ...wired, arbitrator: ARBITRATOR }, { arbitrator: ARBITRATOR })).writes).toEqual([]);
  });

  it("gates setArbitrator, pause and unpause with ADMIN in the access bootstrap", async () => {
    const { access } = await configure({});
    const rows = access.args[1].filter((row: { target: string }) => row.target === OFFERS);
    expect(rows).toEqual([
      {
        target: OFFERS,
        selectors: ["setArbitrator(address,bytes)", "pause()", "unpause()"].map((signature) => toFunctionSelector(signature)),
        role: 0
      }
    ]);
  });

  it("refuses an arbitrator without contract code before deploying anything", async () => {
    const writeContractAsync = vi.fn();
    const executor = createFactoryDeployStepExecutor({
      publicClient: { getBytecode: vi.fn().mockResolvedValue("0x") } as any,
      writeContractAsync,
      connectedAddress: "0xabc1230000000000000000000000000000000000"
    });
    for (const [field, message] of [
      ["workOffersArbitrator", /Work offers arbitrator 0x30+9 has no contract code/],
      ["investmentArbitrator", /Investment arbitrator 0x30+9 has no contract code/]
    ] as const) {
      const context = makeContext();
      context.config[field] = ARBITRATOR;
      for (const step of ["PROVISION_TREASURY_SAFE", "DEPLOY_STACK"] as const) {
        await expect(executor(step, makeSession(), context)).rejects.toThrow(message);
      }
    }
    expect(writeContractAsync).not.toHaveBeenCalled();
  });
});

describe("SHI-348: jury randomness in the wizard", () => {
  const DEPLOYER = "0xabc1230000000000000000000000000000000000";
  const { engagements: ENGAGEMENTS, juryRandomness: PROVIDER, accessManager: MANAGER } = makeSession().deploymentAddresses;
  const ZERO = "0x0000000000000000000000000000000000000000";
  const COORDINATION = "0x1000000000000000000000000000000000000024";
  const MODES = ["admin_managed", "governance_managed"] as const;

  /** A chain where the whole stack is deployed; `read` overrides what one call answers. */
  function chain(read: (functionName: string, args: readonly unknown[], address: string) => unknown = () => undefined, communityId = 1n) {
    const publicClient = {
      getTransactionCount: vi.fn().mockResolvedValue(1n),
      getTransaction: vi.fn().mockResolvedValue({ to: COORDINATION }),
      getTransactionReceipt: vi.fn().mockResolvedValue({ contractAddress: MANAGER }),
      getBytecode: vi.fn().mockResolvedValue("0x1234"),
      getBlockNumber: vi.fn().mockResolvedValue(100n),
      getContractEvents: vi.fn().mockResolvedValue(grantLogs(["0x9900000000000000000000000000000000000099"], "0x1000000000000000000000000000000000000005")),
      readContract: vi.fn(async ({ address, functionName, args = [] }: { address: string; functionName: string; args?: readonly unknown[] }) => {
        const own = read(functionName, args, address) ?? boundTo(communityId)(functionName) ?? wiringReads(functionName, args);
        if (own !== undefined) return own;
        if (functionName === "ADMIN_ROLE") return 0n;
        if (functionName === "authority") return MANAGER;
        if (functionName === "hasRole") return [true, 0];
        if (functionName === "lastDeploymentByCaller") {
          const a = makeSession().deploymentAddresses;
          return [a.requestHub, a.draftsManager, a.membershipInvites, a.workOffers, a.juryRandomness];
        }
        return true;
      }),
      simulateContract: vi.fn().mockResolvedValue({}),
      estimateContractGas: vi.fn().mockResolvedValue(21000n),
      waitForTransactionReceipt: vi.fn().mockResolvedValue(registrationReceipt(1n))
    } as any;
    const writeContractAsync = vi.fn().mockResolvedValue(`0x${"a".repeat(64)}`);
    const executor = createFactoryDeployStepExecutor({ publicClient, writeContractAsync, deployContractAsync: vi.fn(), connectedAddress: DEPLOYER });
    const sent = () => writeContractAsync.mock.calls.map(([call]: any[]) => call);
    return { executor, publicClient, writeContractAsync, sent };
  }

  async function configure(provider: string, authorityMode: (typeof MODES)[number], session = makeSession()) {
    process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR = "0x2000000000000000000000000000000000000002";
    try {
      const c = chain((functionName) => (functionName === "juryRandomness" ? provider : undefined));
      session.deploymentConfig = { authorityMode };
      await c.executor("CONFIGURE_ACCESS_PERMISSIONS", session, makeContext());
      return c.sent();
    } finally {
      delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
    }
  }
  const settings = (calls: any[]) => calls.filter((call) => call.functionName === "setJuryRandomness").map((call) => [call.address, ...call.args]);

  describe.each(MODES)("%s", (mode) => {
    it("tells Engagements its provider, and a resumed run does not send it again", async () => {
      expect(settings(await configure(ZERO, mode))).toEqual([[ENGAGEMENTS, PROVIDER]]);
      expect(settings(await configure(PROVIDER, mode))).toEqual([]);
    });

    it("finds a provider that was deployed but lost from the session", async () => {
      const session = makeSession();
      delete session.deploymentAddresses.juryRandomness;
      expect(settings(await configure(ZERO, mode, session))).toEqual([[ENGAGEMENTS, PROVIDER]]);
    });

    it.each([
      ["no provider is set", (name: string) => (name === "juryRandomness" ? ZERO : undefined)],
      ["the provider waits other confirmations", (name: string) => (name === "confirmations" ? 3 : undefined)],
      ["Engagements lost its role", (name: string, args: readonly unknown[]) => (name === "getAccess" && args[0] === 23n ? [0, 0, 0, 0] : undefined)],
      ["a stranger may assign juries", (name: string, args: readonly unknown[]) => (name === "getAccess" && args[0] === 24n ? [1, 0, 0, 0] : undefined)]
    ])("refuses to finalize when %s, and revokes nothing", async (_name, read) => {
      const c = chain(read, 77n);
      const session = makeSession();
      session.deploymentConfig = { authorityMode: mode };
      await expect(c.executor("FINALIZE_AUTHORITY_MODE", session, makeContext())).rejects.toThrow(/wiring is incomplete \(.*jury/);
      expect(c.sent()).toEqual([]);
    });

    const unbound = (signature: string) => (name: string, args: readonly unknown[]) =>
      name === "getTargetFunctionRole" && args[1] === toFunctionSelector(signature) ? 0n : undefined;
    it.each([
      ["freezeJury is unbound", unbound("freezeJury(uint256,uint256,address[])"), /verifierManager\.freezeJury/],
      ["drawJury is unbound", unbound("drawJury(uint256,uint256)"), /verifierManager\.drawJury/],
      ["Engagements lost role 15", (name: string, args: readonly unknown[]) => (name === "getAccess" && args[0] === 15n ? [0, 0, 0, 0] : undefined), /Engagements does not hold VERIFIER_MANAGER_CALLER_ROLE/],
      ["VerifierManager is closed", (name: string, args: readonly unknown[]) => (name === "isTargetClosed" && args[0] === makeSession().deploymentAddresses.verifierManager ? true : undefined), /verifierManager is closed/],
      ["another role administers role 24", (name: string, args: readonly unknown[]) => (name === "getRoleAdmin" && args[0] === 24n ? 77n : undefined), /role 24 .*administered by role 77/],
    ])("refuses to finalize when %s, and sends nothing", async (_name, read, message) => {
      const c = chain(read, 77n);
      const session = makeSession();
      session.deploymentConfig = { authorityMode: mode };
      await expect(c.executor("FINALIZE_AUTHORITY_MODE", session, makeContext())).rejects.toThrow(message);
      expect(c.sent()).toEqual([]);
    });
  });

  describe("the rest of the wiring before FINALIZE", () => {
    const run = makeSession().deploymentAddresses as Record<string, string>;
    const TIMELOCK = run.timelock;
    const STRANGER = "0x5000000000000000000000000000000000000005";
    const ROLE_IDS: Record<string, string> = Object.fromEntries(
      ["DEFAULT_ADMIN_ROLE", "PROPOSER_ROLE", "EXECUTOR_ROLE", "CANCELLER_ROLE"].map((name, index) => [name, `0x${String(index).repeat(64)}`]),
    );
    /** A timelock whose roles belong to the Governor, and its admin role to the deployer; `extra` also holds `role`. */
    const timelockReads = (role?: string, extra?: string) => (name: string, args: readonly unknown[], address: string) => {
      if (address !== TIMELOCK) return undefined;
      if (ROLE_IDS[name]) return ROLE_IDS[name];
      if (name !== "hasRole") return undefined;
      if (args[1] === DEPLOYER) return args[0] === ROLE_IDS.DEFAULT_ADMIN_ROLE;
      return (args[1] === run.governor && args[0] !== ROLE_IDS.DEFAULT_ADMIN_ROLE) || (args[1] === extra && args[0] === ROLE_IDS[role!]);
    };
    const SAFE = "0x7800000000000000000000000000000000000078";
    const STRANGER_TO_NOTHING = "0x9900000000000000000000000000000000000099";
    const finalize = (read: Parameters<typeof chain>[0], mode: (typeof MODES)[number], history?: string[] | Error) => {
      const c = chain(read, 77n);
      if (history instanceof Error) c.publicClient.getContractEvents.mockRejectedValue(history);
      else if (history) c.publicClient.getContractEvents.mockResolvedValue(grantLogs([STRANGER_TO_NOTHING, ...history], TIMELOCK));
      const session = makeSession();
      session.deploymentConfig = { authorityMode: mode };
      return { c, done: c.executor("FINALIZE_AUTHORITY_MODE", session, makeContext()) };
    };

    it.each(BROKEN_PAIRS)("refuses when $who: $name $how", async (broken) => {
      for (const mode of MODES) {
        const { c, done } = finalize((name, args, address) => {
          if (name === "hasRole" && address === MANAGER && args[0] === broken.role && args[1] === run[broken.holder]) return broken.answer;
          return timelockReads()(name, args, address);
        }, mode);
        await expect(done).rejects.toThrow(broken.message);
        expect(c.sent()).toEqual([]);
      }
    });

    const extraAdmin = (since: number) => (name: string, args: readonly unknown[], address: string) =>
      name === "getAccess" && args[0] === 0n && args[1] === STRANGER ? [since, 0, 0, 0] : timelockReads()(name, args, address);

    const correctReads: NonNullable<Parameters<typeof chain>[0]> = (name, args, address) =>
      name === "getAccess" && args[0] === 0n ? [[DEPLOYER, TIMELOCK].includes(args[1] as string) ? 1 : 0, 0, 0, 0] : timelockReads()(name, args, address);

    it.each([
      ["ADMIN_ROLE", extraAdmin(1)],
      ["ADMIN_ROLE", extraAdmin(9e9)], // not active yet
      ["DEFAULT_ADMIN_ROLE", timelockReads("DEFAULT_ADMIN_ROLE", STRANGER)],
      ["PROPOSER_ROLE", timelockReads("PROPOSER_ROLE", STRANGER)],
      ["CANCELLER_ROLE", timelockReads("CANCELLER_ROLE", STRANGER)],
    ])("refuses the governance mode when another wallet holds %s, and says how to revoke it", async (role, read) => {
      const { c, done } = finalize(read, "governance_managed", [STRANGER]);
      const error: Error = await done.then(() => new Error("it finalized"), (reason) => reason);
      expect(error.message).toMatch(new RegExp(`${STRANGER} holds ${role}.*cast send .*revokeRole.*No role was revoked`));
      expect(c.sent()).toEqual([]);
    });

    it("does not stop for an extra ADMIN that the admin may have added, nor for the holders of a correct community", async () => {
      const sends = async (read: Parameters<typeof chain>[0], mode: (typeof MODES)[number], history: string[] | Error) => {
        const { c, done } = finalize(read, mode, history);
        const error: Error | undefined = await done.then(() => undefined, (reason) => reason);
        expect(error?.message ?? "").not.toMatch(/Cannot finalize/);
        return c;
      };
      await sends(extraAdmin(1), "admin_managed", [STRANGER]);
      const correct = [DEPLOYER, TIMELOCK, run.governor, "0x2000000000000000000000000000000000000002"];
      const c = await sends(correctReads, "governance_managed", correct);
      expect(c.publicClient.getContractEvents).toHaveBeenCalled();
    });

    const refusal = new Error("range too large");
    it("refuses the governance mode when the node does not say who was granted the roles; the admin mode goes on", async () => {
      const { c, done } = finalize(correctReads, "governance_managed", refusal);
      const error: Error = await done.then(() => new Error("it finalized"), (reason) => reason);
      expect(error.message).toMatch(/Cannot finalize authority.*grants .*\(the node refused .*\).*try again or use another RPC.*No role was revoked/i);
      expect(c.sent()).toEqual([]);

      const admin = finalize(correctReads, "admin_managed", refusal);
      const other: Error | undefined = await admin.done.then(() => undefined, (reason) => reason);
      expect(other?.message ?? "").not.toMatch(/Cannot finalize/);
      expect(admin.c.publicClient.getContractEvents).toHaveBeenCalledTimes(1);
    });

    it("finishes a governance mode that already gave ADMIN_ROLE up, also without the history", async () => {
      const run = () => finalize(
        (name, args, address) => (name === "hasRole" && address === MANAGER && args[0] === 0n ? [args[1] === TIMELOCK, 0] : correctReads(name, args, address)),
        "governance_managed",
        refusal,
      ).done;
      const error: Error | undefined = await withoutWaiting(run).then(() => undefined, (reason) => reason);
      expect(error?.message ?? "").not.toMatch(/could not be read|did not answer/);
    });

    /** A community that can be handed over, where `STRANGER` gets `role` in the transaction `during` of the step. */
    const grantedDuring = async (
      role: string,
      during: (call: any) => boolean,
      unread = false,
      { admin: isAdmin = true, from = false, registry = true, safe = false }: { admin?: boolean; from?: boolean; registry?: boolean; safe?: boolean } = {},
    ) => {
      // The wallet also has a timelock role that the design does not give it
      const held = { admin: isAdmin, timelock: [ROLE_IDS.PROPOSER_ROLE, ROLE_IDS.DEFAULT_ADMIN_ROLE], stranger: from && !unread, unread: from && unread, safeOwner: DEPLOYER };
      const c = chain((name, args, address) => {
        const [roleId, account] = args;
        if (name === "communityAdmins" && !registry) return false;
        if (safe && name === "getCommunityModules") return { ...expectedModules(), treasuryVault: SAFE };
        if (name === "getOwners") return [held.safeOwner];
        if (name === "getThreshold") return 1n;
        if (name === "getAccess" && roleId === 24n && account === STRANGER) return [held.stranger && role === "ENGAGEMENTS_JURY_ASSIGNER_ROLE" ? 1 : 0, 0, 0, 0];
        const admin = [DEPLOYER, TIMELOCK].includes(account as string) && (account !== DEPLOYER || held.admin);
        if (name === "getAccess" && roleId === 0n) return [admin || (held.stranger && role === "ADMIN_ROLE" && account === STRANGER) ? 1 : 0, 0, 0, 0];
        if (name === "hasRole" && address === MANAGER && roleId === 0n) return [admin, 0];
        if (name === "hasRole" && address === TIMELOCK && account === DEPLOYER) return held.timelock.includes(roleId as string);
        return timelockReads(held.stranger ? role : undefined, STRANGER)(name, args, address);
      }, 77n);
      c.publicClient.waitForTransactionReceipt.mockResolvedValue({ status: "success" });
      c.publicClient.getContractEvents.mockImplementation(async () => {
        if (held.unread) throw refusal;
        return grantLogs([STRANGER_TO_NOTHING, ...(held.stranger ? [STRANGER] : [])], TIMELOCK);
      });
      c.writeContractAsync.mockImplementation(async (call: any) => {
        if (during(call)) Object.assign(held, unread ? { unread: true } : { stranger: true });
        if (call.functionName === "execTransaction") held.safeOwner = TIMELOCK;
        if (call.functionName === "renounceRole") held.timelock = held.timelock.filter((id) => id !== call.args[0]);
        if (call.functionName === "revokeRole" && call.args[1] === DEPLOYER) held.admin = false;
        return `0x${"a".repeat(64)}`;
      });
      const session = makeSession();
      if (safe) Object.assign(session.deploymentAddresses, { treasurySafe: SAFE, safeHandoffHelper: "0x7900000000000000000000000000000000000079" });
      session.deploymentConfig = { authorityMode: "governance_managed" };
      const error = await withoutWaiting(() => c.executor("FINALIZE_AUTHORITY_MODE", session, makeContext())).then(() => undefined, (reason: Error) => reason);
      return { message: error?.message, held, sent: c.sent().map((call: any) => call.functionName) };
    };
    const renounces = (role: string) => (call: any) => call.functionName === "renounceRole" && call.args[0] === ROLE_IDS[role];

    it("reads the new grants again right before the wallet gives its powers up", async () => {
      const correct = await grantedDuring("ADMIN_ROLE", () => false);
      expect(correct).toMatchObject({ message: undefined, held: { admin: false, timelock: [] } });
      expect(correct.sent).toEqual(["renounceRole", "renounceRole", "revokeRole"]);

      for (const role of ["ADMIN_ROLE", "PROPOSER_ROLE"]) {
        // Before it gives up the admin role of the timelock, and before it gives up the one of the AccessManager
        for (const [after, sent] of [["PROPOSER_ROLE", 1], ["DEFAULT_ADMIN_ROLE", 2]] as const) {
          const result = await grantedDuring(role, renounces(after));
          // Without the admin role of the timelock, the wallet cannot revoke PROPOSER_ROLE any more
          const proposal = role === "PROPOSER_ROLE" && after === "DEFAULT_ADMIN_ROLE";
          expect(result.message).toMatch(new RegExp(`${STRANGER} holds ${role}.*${proposal ? "a proposal must call revokeRole" : "cast send"}.*still holds ADMIN_ROLE`));
          if (proposal) expect(result.message).not.toMatch(/cast send/);
          expect(result.message).not.toMatch(/No role was revoked/);
          expect(result.sent).toHaveLength(sent);
          expect(result.held.admin).toBe(true);
        }
      }
      const unread = await grantedDuring("ADMIN_ROLE", renounces("DEFAULT_ADMIN_ROLE"), true);
      expect(unread.message).toMatch(/grants .*could not be read.*still holds ADMIN_ROLE/);
      expect(unread.held.admin).toBe(true);
    });

    it("also reads them before the Safe and the registry admin move", async () => {
      const moves = { registry: false, safe: true };
      const all = ["renounceRole", "renounceRole", "execTransaction", "transferCommunityAdmin", "revokeRole"];
      expect((await grantedDuring("ADMIN_ROLE", () => false, false, moves)).sent).toEqual(all);
      for (const [during, sent] of [[renounces("DEFAULT_ADMIN_ROLE"), 2], [(call: any) => call.functionName === "execTransaction", 3], [(call: any) => call.functionName === "transferCommunityAdmin", 4]] as const) {
        const result = await grantedDuring("ADMIN_ROLE", during, false, moves);
        expect(result.message).toMatch(new RegExp(`${STRANGER} holds ADMIN_ROLE`));
        expect(result.sent).toEqual(all.slice(0, sent));
      }
    });

    it("after a handoff of the page that stopped before it left the timelock, stops only for what the wallet can still revoke", async () => {
      const resumed = { admin: false, from: true };
      for (const role of ["DEFAULT_ADMIN_ROLE", "PROPOSER_ROLE", "CANCELLER_ROLE"]) {
        const { message, sent } = await grantedDuring(role, () => false, false, resumed);
        expect(message).toMatch(new RegExp(`${STRANGER} holds ${role}.*cast send`));
        expect(sent).toEqual([]);
      }
      const during = await grantedDuring("CANCELLER_ROLE", renounces("PROPOSER_ROLE"), false, { admin: false });
      expect(during.message).toMatch(new RegExp(`${STRANGER} holds CANCELLER_ROLE.*cast send`));
      expect(during.message).not.toMatch(/still holds ADMIN_ROLE/);
      expect(during.held.timelock).toEqual([ROLE_IDS.DEFAULT_ADMIN_ROLE]);

      for (const [role, unread] of [["ADMIN_ROLE", false], ["ENGAGEMENTS_JURY_ASSIGNER_ROLE", false], ["ADMIN_ROLE", true]] as const) {
        expect(await grantedDuring(role, () => false, unread, resumed)).toMatchObject({ message: undefined, held: { timelock: [] } });
      }
    });

    it("reads the parts from the block where its receipt proves that the AccessManager was deployed", async () => {
      const c = chain(correctReads, 77n);
      c.publicClient.getBlockNumber.mockResolvedValue(50_000n);
      c.publicClient.getTransactionReceipt.mockImplementation(async ({ hash }: { hash: string }) =>
        /[2c]$/.test(hash) ? { contractAddress: MANAGER, blockNumber: 45_000n } : { contractAddress: null, blockNumber: 44_000n },
      );
      c.publicClient.getContractEvents.mockImplementation(async ({ fromBlock }: { fromBlock: bigint }) => {
        if (fromBlock === 0n) throw refusal;
        return grantLogs([STRANGER_TO_NOTHING], TIMELOCK);
      });
      const session = makeSession();
      session.deploymentConfig = { authorityMode: "governance_managed" };
      session.steps = [{ key: "DEPLOY_STACK", status: "succeeded", expectedTxCount: 2, confirmedTxCount: 2, txHashes: [`0x${"1".repeat(64)}`, `0x${"2".repeat(64)}`] }];
      const error: Error | undefined = await c.executor("FINALIZE_AUTHORITY_MODE", session, makeContext()).then(() => undefined, (reason) => reason);
      expect(error?.message ?? "").not.toMatch(/Cannot finalize/);
      expect(c.publicClient.getContractEvents.mock.calls.map(([call]: any[]) => call.fromBlock)).toEqual([0n, 45_000n, 49_000n, 49_000n]); // the later ones, only the new blocks
    });

    it("says that the node did not answer instead of naming a wrong setting, and still sends nothing", async () => {
      vi.useFakeTimers();
      try {
        for (const failing of ["hasRole", "getRevenuePolicy", "isTargetClosed"]) {
          const { c, done } = finalize((name, args, address) => {
            if (name === failing && address !== TIMELOCK) throw new HttpRequestError({ url: "http://node", status: 429 });
            return timelockReads()(name, args, address);
          }, "governance_managed");
          const caught = done.then(() => new Error("it finalized"), (reason) => reason as Error);
          await vi.runAllTimersAsync();
          const { message } = await caught;
          expect(message, failing).toMatch(/did not answer.*try again.*No role was revoked/is);
          expect(message, failing).not.toMatch(/incomplete/);
          expect(c.sent()).toEqual([]);
        }
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("stops before any role moves when the provider obeys another AccessManager", async () => {
    process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR = "0x2000000000000000000000000000000000000002";
    const c = chain((functionName, _args, address) => (functionName === "authority" && address === PROVIDER ? ZERO : undefined));
    await expect(c.executor("CONFIGURE_ACCESS_PERMISSIONS", makeSession(), makeContext())).rejects.toThrow(/Community ID mismatch: JuryRandomness/);
    expect(c.sent().map((call) => call.functionName)).toEqual(["bootstrapCommunity"]);
    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
  });

  it("gives role 23 to Engagements and role 24 to JuryRandomness, and binds their selectors", async () => {
    const access = (await configure(ZERO, "admin_managed")).find((call) => call.functionName === "bootstrapAccessAndRuntime");
    const rows = access.args[1] as Array<{ target: string; selectors: string[]; role: number }>;
    const roleOf = (target: string, signature: string) =>
      Number(rows.find((row) => row.target === target && row.selectors.includes(toFunctionSelector(signature)))?.role);
    expect(roleOf(PROVIDER, "request(uint256,uint256)")).toBe(23);
    expect(roleOf(ENGAGEMENTS, "assignJury(uint256,uint256)")).toBe(24);
    expect(roleOf(ENGAGEMENTS, "setJuryRandomness(address)")).toBe(0);
    const grants = (access.args.flat() as Array<{ role?: bigint; account?: string }>).filter((g) => g?.account && [23, 24].includes(Number(g.role)));
    expect(grants.map((g) => [Number(g.role), g.account])).toEqual([[23, ENGAGEMENTS], [24, PROVIDER]]);
  });

  describe("DEPLOY_STACK", () => {
    const interrupted = () => {
      const session = makeSession();
      for (const key of ["requestHub", "draftsManager", "membershipInvites", "workOffers", "juryRandomness"]) delete session.deploymentAddresses[key];
      session.steps = [{ key: "DEPLOY_STACK", status: "failed", expectedTxCount: 7, confirmedTxCount: 6, txHashes: [`0x${"1".repeat(64)}`] }];
      return session;
    };

    it("deploys the provider with the settings of the network", async () => {
      const c = chain((functionName) => {
        if (functionName === "lastDeploymentByCaller") throw new Error("never deployed");
        return undefined;
      });
      c.publicClient.getTransaction.mockResolvedValue({ to: ZERO });
      c.writeContractAsync.mockRejectedValue(new Error("stop here"));
      await expect(c.executor("DEPLOY_STACK", interrupted(), makeContext())).rejects.toThrow(/stop here/);
      const call = c.sent()[0];
      expect([call.address, call.functionName]).toEqual([COORDINATION, "deployLayer"]);
      expect(call.args.at(-1)).toEqual({
        creationCode: expect.stringMatching(/^0x[0-9a-f]{100,}$/),
        wrapper: CHAINS[84532].juryVrf!.wrapper,
        confirmations: 100
      });
    });

    it("resumes with the provider the factory remembers when the layer was sent but not recorded", async () => {
      const c = chain();
      const result = await c.executor("DEPLOY_STACK", interrupted(), makeContext());
      expect(c.sent()).toEqual([]);
      expect(result.deploymentAddresses?.juryRandomness).toBe(PROVIDER);
    });

    it.each(["PROVISION_TREASURY_SAFE", "DEPLOY_STACK"] as const)("%s sends nothing on a network without a wrapper", async (step) => {
      const network = CHAINS[84532];
      const saved = network.juryVrf;
      const c = chain();
      try {
        network.juryVrf = null;
        document.cookie = "shift_locale=en";
        await expect(c.executor(step, interrupted(), makeContext())).rejects.toThrow(/has no Chainlink VRF wrapper/);
        document.cookie = "shift_locale=es";
        await expect(c.executor(step, interrupted(), makeContext())).rejects.toThrow(/no tiene un wrapper de Chainlink VRF/);
      } finally {
        network.juryVrf = saved;
        document.cookie = "shift_locale=; max-age=0";
      }
      c.publicClient.getBytecode.mockResolvedValue("0x");
      await expect(c.executor(step, interrupted(), makeContext())).rejects.toThrow(CHAINS[84532].juryVrf!.wrapper);
      expect(c.sent()).toEqual([]);
    });
  });
});

describe("SHI-337: the modules and the registered community must have the same id", () => {
  const DEPLOYER = "0xabc1230000000000000000000000000000000000";
  const STRANGER = "0xbad0000000000000000000000000000000000000";
  const REGISTRY = "0x1000000000000000000000000000000000000001";
  const BUILT = 6n;

  type Chain = {
    /** The id the registry would assign next (the modules were built for 6). */
    next?: bigint;
    /** Who the registry's event names as the creator of community 6. */
    creator?: string;
    registeredModules?: Record<string, string>;
    /** The id in the receipt of a bootstrapCommunity sent now. */
    receiptId?: bigint;
    simulatedId?: bigint;
    moduleId?: (address: string) => unknown;
    moduleRegistry?: (address: string) => unknown;
    eventsFail?: boolean;
    /** A lagging node: what it answers the first `times` reads of one function. */
    lag?: { read: string; answer: unknown; times: number };
  };

  function setup(o: Chain = {}) {
    let lagged = 0;
    const late = (read: string) => o.lag?.read === read && lagged++ < o.lag.times;
    const ZERO = "0x0000000000000000000000000000000000000000";
    const publicClient = {
      getTransactionCount: vi.fn().mockResolvedValue(1n),
      getBytecode: vi.fn().mockResolvedValue("0x1234"),
      getTransaction: vi.fn().mockResolvedValue({ to: ZERO }),
      getTransactionReceipt: vi.fn().mockRejectedValue(new Error("receipt not found")),
      getBlock: vi.fn(async ({ blockNumber }: { blockNumber?: bigint } = {}) => ({ number: blockNumber ?? 9n, timestamp: blockNumber ?? 9n })),
      getContractEvents: vi.fn(async ({ args, fromBlock, toBlock }: any) => {
        if (fromBlock > 4n || toBlock < 4n) return []; // registered in block 4
        if (o.eventsFail) throw new Error("rpc down");
        if (late("getContractEvents")) return o.lag!.answer;
        const creator = o.creator ?? DEPLOYER;
        return args.creator.toLowerCase() === creator.toLowerCase() ? [{ args: { communityId: args.communityId, creator } }] : [];
      }),
      readContract: vi.fn(async ({ address, functionName }: { address: string; functionName: string }) => {
        if (late(functionName)) return o.lag!.answer;
        if (functionName === "nextCommunityId") return o.next ?? BUILT;
        if (functionName === "communityId") return o.moduleId ? o.moduleId(address) : BUILT;
        if (functionName === "communityRegistry") return o.moduleRegistry ? o.moduleRegistry(address) : REGISTRY;
        if (functionName === "getCommunity") return { createdAt: 4n };
        if (functionName === "communityAdmins") return true; // a stranger can make this wallet an admin
        if (functionName === "getCommunityModules") return o.registeredModules ?? expectedModules();
        if (functionName === "extensionModules") return ZERO;
        if (functionName === "ADMIN_ROLE") return 0n;
        if (functionName === "authority") return "0x1000000000000000000000000000000000000003";
        if (functionName === "hasRole") return [true, 0];
        return true;
      }),
      simulateContract: vi.fn(async () => ({ result: o.simulatedId })),
      estimateContractGas: vi.fn().mockResolvedValue(21000n),
      waitForTransactionReceipt: vi.fn().mockResolvedValue(registrationReceipt(o.receiptId ?? BUILT)),
    } as any;
    const writeContractAsync = vi.fn().mockResolvedValue(`0x${"d".repeat(64)}`);
    const executor = createFactoryDeployStepExecutor({ publicClient, writeContractAsync, deployContractAsync: vi.fn(), connectedAddress: DEPLOYER });
    const sent = () => writeContractAsync.mock.calls.map(([call]: any[]) => call.functionName);
    return { executor, sent };
  }

  function session(step: string, txHashes: string[] = []) {
    const value = makeSession();
    value.communityId = undefined;
    value.steps = [{ key: step, status: "failed", expectedTxCount: 1, confirmedTxCount: txHashes.length, txHashes }];
    return value;
  }
  let waits: { mockRestore: () => void };
  const configure = (chain: ReturnType<typeof setup>, value = session("CONFIGURE_ACCESS_PERMISSIONS")) =>
    chain.executor("CONFIGURE_ACCESS_PERMISSIONS", value, makeContext());

  beforeEach(() => {
    process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR = "0x2000000000000000000000000000000000000002";
    waits = vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void) => {
      queueMicrotask(run);
      return 0;
    }) as never);
  });
  afterEach(() => waits.mockRestore());

  it.each([
    ["not admin", "communityAdmins", false],
    ["empty modules", "getCommunityModules", {}],
    ["no creation time", "getCommunity", { createdAt: 0n }],
    ["no event", "getContractEvents", []],
  ])("a lagging node that first answers %s is asked again before deciding", async (_name, read, answer) => {
    const chain = setup({ next: 7n, lag: { read, answer, times: 2 } });
    expect((await configure(chain)).communityId).toBe(6);
    expect(chain.sent()).not.toContain("bootstrapCommunity");
    expect(waits).toHaveBeenCalled();
  });

  it("after the reads run out it suggests Resume first, and claims only what this attempt did", async () => {
    const chain = setup({ next: 7n, lag: { read: "communityAdmins", answer: false, times: 99 } });
    // an earlier attempt already finished part of the configuration
    const message = await configure(chain, session("CONFIGURE_ACCESS_PERMISSIONS", [`0x${"1".repeat(64)}`])).then(() => "", (e: Error) => e.message);
    expect(message).toMatch(/Use Resume first.*"Start over" only if/s);
    expect(message).toMatch(/This attempt moved no role or money/);
    expect(message).not.toMatch(/No role or money was moved|Resume cannot/);
    expect(chain.sent()).toEqual([]);
  });

  it("a lost receipt: continues with the community this run already registered and registers no other", async () => {
    const chain = setup({ next: 7n });
    expect((await configure(chain)).communityId).toBe(6);
    expect(chain.sent()).not.toContain("bootstrapCommunity");
    expect(chain.sent()).toContain("bootstrapAccessAndRuntime");
  });

  it("a lost receipt followed by other confirmed transactions still recovers the same community", async () => {
    const chain = setup({ next: 9n });
    const value = session("CONFIGURE_ACCESS_PERMISSIONS", [`0x${"1".repeat(64)}`]);
    expect((await configure(chain, value)).communityId).toBe(6);
    expect(chain.sent()).not.toContain("bootstrapCommunity");
  });

  it("a second registration that lands after the lost one is ignored: the run keeps the community its modules serve", async () => {
    const chain = setup({ receiptId: 7n });
    expect((await configure(chain)).communityId).toBe(6);
  });

  it("a stranger's community: stops and sends nothing, even when it points at these modules and names this wallet admin", async () => {
    const chain = setup({ next: 7n, creator: STRANGER });
    await expect(configure(chain)).rejects.toThrow(/Community ID mismatch.*community 6 .*community first/s);
    expect(chain.sent()).toEqual([]);
  });

  it("another run of the same wallet took the id: stops and sends nothing", async () => {
    const chain = setup({ next: 7n, registeredModules: { ...expectedModules(), timelock: STRANGER } });
    await expect(configure(chain)).rejects.toThrow(/Community ID mismatch/);
    expect(chain.sent()).toEqual([]);
  });

  it("stops before sending when the simulation would assign another id", async () => {
    const chain = setup({ simulatedId: 7n, creator: STRANGER });
    await expect(configure(chain)).rejects.toThrow(/Community ID mismatch/);
    expect(chain.sent()).toEqual([]);
  });

  it("loses the race while registering: stops right after it, before any role or money moves", async () => {
    const chain = setup({ receiptId: 7n, creator: STRANGER });
    await expect(configure(chain)).rejects.toThrow(/Community ID mismatch/);
    expect(chain.sent()).toEqual(["bootstrapCommunity"]);
  });

  it("asks to retry, and sends nothing, when the registration event cannot be read", async () => {
    const chain = setup({ next: 7n, eventsFail: true });
    const message = await configure(chain).then(() => "", (error: Error) => error.message);
    expect(message).toMatch(/Cannot confirm who registered community 6.*rpc down/s);
    expect(message).not.toMatch(/mismatch/);
    expect(chain.sent()).toEqual([]);
  });

  it("asks to retry when the node is behind the layer deploys", async () => {
    const chain = setup({ next: 5n });
    await expect(configure(chain)).rejects.toThrow(/behind/);
    expect(chain.sent()).toEqual([]);
  });

  it("stops when the layers were built for different ids or another registry, and when a module cannot be read", async () => {
    const adapter = makeSession().deploymentAddresses.treasuryAdapter;
    for (const [chain, reason] of [
      [setup({ moduleId: (at) => (at === adapter ? 5n : BUILT) }), /Community ID mismatch.*TreasuryAdapter belongs to community 5/s],
      [setup({ moduleRegistry: (at) => (at === adapter ? STRANGER : REGISTRY) }), /Community ID mismatch.*TreasuryAdapter uses registry/s],
      [setup({ moduleId: (at) => (at === adapter ? undefined : BUILT) }), /Cannot confirm.*TreasuryAdapter could not be read/s],
    ] as const) {
      await expect(configure(chain)).rejects.toThrow(reason);
      expect(chain.sent()).toEqual([]);
    }
  });

  it("DEPLOY_STACK stops before more layers when the ones already deployed are for an id that is gone", async () => {
    const chain = setup({ next: 7n });
    await expect(
      chain.executor("DEPLOY_STACK", session("DEPLOY_STACK", [`0x${"1".repeat(64)}`]), makeContext()),
    ).rejects.toThrow(/Community ID mismatch/);
    expect(chain.sent()).toEqual([]);
  });

  describe.each(["admin_managed", "governance_managed"])("FINALIZE_AUTHORITY_MODE (%s)", (authorityMode) => {
    const bound = COMMUNITY_BOUND_MODULES.filter((module) => module.key !== "treasuryGuard");
    it.each(bound.map((module) => [module.name, module.key] as const))("moves nothing when %s serves another community", async (name, key) => {
      const at = makeSession().deploymentAddresses[key];
      const chain = setup({ moduleId: (address) => (address === at ? 5n : 77n) });
      await expect(
        chain.executor("FINALIZE_AUTHORITY_MODE", { ...makeSession(), deploymentConfig: { authorityMode } }, makeContext()),
      ).rejects.toThrow(new RegExp(`Community ID mismatch.*${name} belongs to community 5`, "s"));
      expect(chain.sent()).toEqual([]);
    });
  });
});
