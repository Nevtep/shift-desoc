import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HttpRequestError, TransactionNotFoundError, TransactionReceiptNotFoundError, decodeFunctionData, encodeAbiParameters, encodeEventTopics, keccak256, stringToBytes, toFunctionSelector, type Abi, type AbiEvent } from "viem";

import bootstrapCoordinatorArtifact from "../../../../abis/BootstrapCoordinator.json";
import helperArtifact from "../../../../lib/deploy/bundled-contracts/SafeHandoffHelper.json";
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

/** What the transactions do: the calls inside the one that sets the community up, instead of the multicall that carries them. */
const callsOf = (write: { mock: { calls: any[][] } }): Array<{ address: string; functionName: string; args: any[] }> =>
  write.mock.calls.flatMap(([call]) =>
    call.functionName === "multicall"
      ? call.args[0].map((data: `0x${string}`) => {
          const { functionName, args } = decodeFunctionData({ abi: bootstrapCoordinatorArtifact.abi as Abi, data });
          return { address: call.address, functionName, args: [...(args ?? [])] };
        })
      : [call],
  );
const connectionsOf = (write: { mock: { calls: any[][] } }) => callsOf(write).find((call) => call.functionName === "connectModules")?.args[1];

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
      connectedAddress: "0xabc1230000000000000000000000000000000000"
    });

    const result = await executor("CONFIGURE_ACCESS_PERMISSIONS", resumedSession, makeContext());

    expect(result.communityId).toBe(3);

    const calledFunctionNames = writeContractAsync.mock.calls.map(([args]) => args?.functionName);
    expect(calledFunctionNames.includes("bootstrapCommunity")).toBe(false);
    expect(calledFunctionNames).toEqual(["multicall"]);

    delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
  });

  const LAYER_TX = `0x${"1".repeat(64)}` as const;

  it.each([
    { name: "was recorded", lost: false },
    { name: "was lost with the page", lost: true },
  ])("resumes DEPLOY_STACK without redeploying a layer whose confirmation $name", async ({ lost }) => {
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
        txHashes: lost ? [] : [LAYER_TX]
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

    if (lost) resumedSession.lastSentTx = LAYER_TX;

    const governanceFactoryAddress = "0x1000000000000000000000000000000000000020";

    const publicClient = {
      getTransaction: vi.fn().mockResolvedValue({ to: governanceFactoryAddress }),
      getTransactionReceipt: vi.fn().mockResolvedValue({ status: "success", logs: [], contractAddress: null }),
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
    const confirmed: string[] = [];

    const executor = createFactoryDeployStepExecutor({
      publicClient,
      writeContractAsync,
      connectedAddress: "0xabc1230000000000000000000000000000000000"
    });

    const result = await executor("DEPLOY_STACK", resumedSession, { ...makeContext(), onTxConfirmed: (hash: string) => confirmed.push(hash) });

    expect(result.txHashes).toEqual([]);
    expect(result.deploymentAddresses).toMatchObject({ governor: "0x3000000000000000000000000000000000000003" });
    expect(writeContractAsync).not.toHaveBeenCalled();
    expect(confirmed).toEqual(lost ? [LAYER_TX] : []);
  });

  it.each(["DEPLOY_STACK", "CONFIGURE_ACCESS_PERMISSIONS", "FINALIZE_AUTHORITY_MODE"] as const)("%s waits for a transaction that is still pending", async (step) => {
    const publicClient = {
      getTransactionReceipt: vi.fn().mockRejectedValue(new TransactionReceiptNotFoundError({ hash: LAYER_TX })),
      getTransaction: vi.fn().mockResolvedValue({ hash: LAYER_TX }),
    } as any;
    const writeContractAsync = vi.fn();
    const executor = createFactoryDeployStepExecutor({ publicClient, writeContractAsync, connectedAddress: "0xabc1230000000000000000000000000000000000" });
    await expect(executor(step, { ...makeSession(), lastSentTx: LAYER_TX }, makeContext())).rejects.toThrow(/still pending/);
    expect(writeContractAsync).not.toHaveBeenCalled();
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
  function setup(holders: Record<string, boolean>, timelockHolders: Record<string, boolean> = {}, granted: string[] = []) {
    const state = { ...holders };
    // The community AccessManager is the admin of its timelock (SHI-443)
    const timelockState = { [`DEFAULT_ADMIN_ROLE:${ACCESS_MANAGER.toLowerCase()}`]: true, ...timelockHolders };
    const roleName = (id: unknown) => Object.keys(TIMELOCK_ROLE_IDS).find((name) => TIMELOCK_ROLE_IDS[name] === id) ?? String(id);
    const publicClient = {
      getContractEvents: vi.fn().mockResolvedValue(grantLogs(["0x9900000000000000000000000000000000000099", ...granted], TIMELOCK)),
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
    // What the coordinator does in the chain; the contract tests cover it
    const writeContractAsync = vi.fn(async (call: any) => {
      if (call.functionName === "finishGovernanceManaged") Object.assign(state, { [TIMELOCK]: true, [DEPLOYER]: false, [COORDINATOR]: false });
      return `0x${"b".repeat(64)}`;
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
  afterEach(() => void delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR);

  const left = { [DEPLOYER]: true, [`approver:${DEPLOYER}`]: true };

  it("admin_managed: only checks the authority that the setup left", async () => {
    const { executor, writeContractAsync } = setup(left);
    const result = await executor("FINALIZE_AUTHORITY_MODE", sessionFor("admin_managed"), makeContext());
    expect(result.txHashes).toEqual([]);
    expect(writeContractAsync).not.toHaveBeenCalled();
  });

  it.each([
    ["the deployer lacks ADMIN", { [DEPLOYER]: false }, "deployer wallet does not hold admin role."],
    ["the deployer cannot approve credentials", { [`approver:${DEPLOYER}`]: false }, "deployer wallet cannot approve credentials."],
    ["the timelock holds ADMIN", { [TIMELOCK]: true }, "timelock holds admin role."],
    ["the coordinator still holds ADMIN", { [COORDINATOR]: true }, "the bootstrap coordinator still holds admin role."],
  ])("admin_managed: fails closed when %s", async (_name, change, message) => {
    const { executor, writeContractAsync } = setup({ ...left, ...change });
    await expect(executor("FINALIZE_AUTHORITY_MODE", sessionFor("admin_managed"), makeContext())).rejects.toThrow(
      `Admin-managed finalization failed: ${message}`,
    );
    expect(writeContractAsync).not.toHaveBeenCalled();
  });

  it("admin_managed: checks the coordinator persisted with the session even if the env value changed", async () => {
    process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR = "0x3000000000000000000000000000000000000003";
    const { executor } = setup({ ...left, [COORDINATOR]: true });
    const session = sessionFor("admin_managed");
    session.bootstrapCoordinator = COORDINATOR;
    await expect(executor("FINALIZE_AUTHORITY_MODE", session, makeContext())).rejects.toThrow(/coordinator still holds/);
  });

  it("SHI-443 governance_managed: closes with one call of the coordinator, and a second run sends nothing", async () => {
    const { executor, writeContractAsync } = setup({ [DEPLOYER]: true, [COORDINATOR]: true }, { [`DEFAULT_ADMIN_ROLE:${ACCESS_MANAGER}`]: true });
    const finalize = () => withoutWaiting(() => executor("FINALIZE_AUTHORITY_MODE", sessionFor("governance_managed"), makeContext()));
    expect((await finalize()).txHashes).toHaveLength(1);
    const { address, functionName, args } = writeContractAsync.mock.calls[0][0];
    expect([address, functionName, args]).toEqual([
      COORDINATOR,
      "finishGovernanceManaged",
      [ACCESS_MANAGER, TIMELOCK, makeSession().deploymentAddresses.governor],
    ]);
    expect((await finalize()).txHashes).toHaveLength(0);
    expect(writeContractAsync).toHaveBeenCalledTimes(1);
  });

  it("governance_managed: fails when the chain does not show the timelock as the admin", async () => {
    const { executor, writeContractAsync } = setup({ [DEPLOYER]: true, [COORDINATOR]: true });
    writeContractAsync.mockResolvedValue(`0x${"b".repeat(64)}`);
    await expect(withoutWaiting(() => executor("FINALIZE_AUTHORITY_MODE", sessionFor("governance_managed"), makeContext()))).rejects.toThrow(
      "Admin handoff failed: timelock missing admin role after handoff.",
    );
  });

  it("SHI-348 governance_managed: stops before the close when the wallet has a timelock role that it would keep", async () => {
    const { executor, writeContractAsync } = setup(
      { [DEPLOYER]: true, [COORDINATOR]: true },
      { [`DEFAULT_ADMIN_ROLE:${ACCESS_MANAGER}`]: true, [`PROPOSER_ROLE:${DEPLOYER}`]: true },
      [DEPLOYER],
    );
    // The AccessManager administers the timelock, so the command goes through it
    await expect(withoutWaiting(() => executor("FINALIZE_AUTHORITY_MODE", sessionFor("governance_managed"), makeContext()))).rejects.toThrow(
      new RegExp(`${DEPLOYER} holds PROPOSER_ROLE.*cast send ${ACCESS_MANAGER} "execute\\(address,bytes\\)" ${TIMELOCK}`),
    );
    expect(writeContractAsync).not.toHaveBeenCalled();
  });

  it("SHI-147: the transactions sent match the planned list for each authority mode", async () => {
    for (const mode of ["admin_managed", "governance_managed"] as const) {
      const { executor, writeContractAsync } = setup(
        mode === "admin_managed" ? left : { [DEPLOYER]: true, [COORDINATOR]: true },
        { [`DEFAULT_ADMIN_ROLE:${ACCESS_MANAGER}`]: true }
      );
      await withoutWaiting(() => executor("FINALIZE_AUTHORITY_MODE", sessionFor(mode), makeContext()));
      const sent = writeContractAsync.mock.calls.map(([c]) => c.functionName);
      expect(sent).toEqual(getPlannedTransactions("FINALIZE_AUTHORITY_MODE", mode, { eoaTreasury: true }).map((tx) => tx.functionName));
    }
  });

  it("fails closed without sending transactions when no authority mode was persisted", async () => {
    const { executor, writeContractAsync } = setup({ [DEPLOYER]: true });
    await expect(executor("FINALIZE_AUTHORITY_MODE", sessionFor(undefined), makeContext())).rejects.toThrow(
      "Cannot finalize authority without a selected authority mode."
    );
    expect(writeContractAsync).not.toHaveBeenCalled();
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

  it("SHI-203: a filled initialization form adds bootstrapInitialization to the setup with the parsed config, and no transaction", async () => {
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
      getPlannedTransactions("CONFIGURE_ACCESS_PERMISSIONS", undefined, { eoaTreasury: true }).map((tx) => tx.functionName)
    );
    const init = callsOf(writeContractAsync).find((c) => c.functionName === "bootstrapInitialization");
    const cfg = init!.args[1];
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
      getPlannedTransactions("CONFIGURE_ACCESS_PERMISSIONS", "governance_managed", { eoaTreasury: true }).map((tx) => tx.functionName)
    );
    const inits = callsOf(writeContractAsync).filter((c) => c.functionName === "bootstrapInitialization");
    expect(inits).toHaveLength(1);
    const cfg = inits[0].args[1];
    expect(cfg.members.map((member: string) => member.toLowerCase())).toEqual([session.deployerAddress, founderA, founderB]);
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
    const admissions = callsOf(writeContractAsync).filter((c) => c.functionName === "bootstrapMembership");
    expect(admissions.map((c) => c.args[1].founder.toLowerCase())).toEqual(
      [session.deployerAddress, founderA, founderB].map((a) => a.toLowerCase())
    );
    expect(sent.map((c) => c.functionName)).toEqual(
      getPlannedTransactions("CONFIGURE_ACCESS_PERMISSIONS", undefined, { eoaTreasury: true }).map(
        (tx) => tx.functionName
      )
    );
    expect(callsOf(writeContractAsync).map((c) => c.functionName).slice(1)).toEqual([
      "bootstrapAccessAndRuntime", "bootstrapMembership", "bootstrapMembership", "bootstrapMembership", "bootstrapInitialization", "connectModules",
    ]);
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

describe("the setup transaction of CONFIGURE_ACCESS_PERMISSIONS (SHI-443)", () => {
  const COORDINATOR = "0x2000000000000000000000000000000000000002";
  const DEPLOYER = "0xabc1230000000000000000000000000000000000";
  const TOKEN = "0x2222222222222222222222222222222222222222"; // the configured stablecoin the store sells in
  const ARBITRATOR = "0x3000000000000000000000000000000000000009";
  const ZERO = "0x0000000000000000000000000000000000000000";
  const run = makeSession().deploymentAddresses as Record<string, string>;

  beforeEach(() => void (process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR = COORDINATOR));
  afterEach(() => void delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR);

  async function configure(
    o: {
      registered?: string;
      config?: Record<string, unknown>;
      session?: ReturnType<typeof makeSession>;
      mode?: string;
      coordinatorIsAdmin?: boolean;
      timelockAdmin?: string;
      onWrite?: (call: unknown) => void;
    } = {},
  ) {
    const publicClient = {
      getTransactionCount: vi.fn().mockResolvedValue(1n),
      getBytecode: vi.fn().mockResolvedValue("0x1234"),
      readContract: vi.fn(async ({ address, functionName, args }: { address: string; functionName: string; args?: unknown[] }) => {
        const bound = boundTo(1n)(functionName);
        if (bound !== undefined) return bound;
        if (functionName === "ADMIN_ROLE") return 0n;
        if (functionName === "extensionModules") return o.registered ?? ZERO;
        if (functionName === "authority") return run.accessManager;
        if (functionName === "hasRole" && address === run.timelock) return args?.[1] === (o.timelockAdmin ?? run.accessManager);
        if (functionName === "hasRole") return [args?.[1] === COORDINATOR ? o.coordinatorIsAdmin ?? true : true, 0];
        if (functionName === "lastDeploymentByCaller") return [run.requestHub, run.draftsManager, run.membershipInvites, run.workOffers, run.juryRandomness];
        return true;
      }),
      simulateContract: vi.fn().mockResolvedValue({}),
      estimateContractGas: vi.fn().mockResolvedValue(21000n),
      waitForTransactionReceipt: vi.fn().mockResolvedValue(registrationReceipt(1n)),
    } as any;
    const write = vi.fn(async (call: any) => {
      o.onWrite?.(call);
      return `0x${"a".repeat(64)}` as const;
    });
    const executor = createFactoryDeployStepExecutor({ publicClient, writeContractAsync: write, connectedAddress: DEPLOYER });
    const session = o.session ?? makeSession();
    session.deploymentConfig = { authorityMode: o.mode ?? "governance_managed" };
    const context = makeContext();
    Object.assign(context.config, o.config);
    const addresses: Record<string, string>[] = [];
    context.onDeploymentAddresses = (patch: Record<string, string>) => addresses.push(patch);
    await executor("CONFIGURE_ACCESS_PERMISSIONS", session, context);
    return { write, addresses, sent: write.mock.calls.map(([call]: any[]) => call.functionName) };
  }

  it("connects every module in the same signature, with no arbitrator by default", async () => {
    const { write, sent } = await configure();
    expect(sent).toEqual(["bootstrapCommunity", "multicall"]);
    expect(connectionsOf(write)).toEqual({
      communityRegistry: run.communityRegistry,
      communityId: 1n,
      orderToken: TOKEN,
      treasuryGuard: ZERO,
      investorApproval: run.investorApproval,
      juryRandomness: run.juryRandomness,
      membershipInvites: run.membershipInvites,
      workOffers: run.workOffers,
      commerceArbitrator: ZERO,
      investmentArbitrator: ZERO,
      workOffersArbitrator: ZERO,
    });
  });

  it("sets each arbitrator that was configured", async () => {
    for (const key of ["commerceArbitrator", "investmentArbitrator", "workOffersArbitrator"]) {
      const connections = connectionsOf((await configure({ config: { [key]: ARBITRATOR } })).write);
      for (const other of ["commerceArbitrator", "investmentArbitrator", "workOffersArbitrator"]) {
        expect(connections[other], `${key}: ${other}`).toBe(other === key ? ARBITRATOR : ZERO);
      }
    }
  });

  it("ends the admin mode in the same transaction, and leaves the governance mode open", async () => {
    const close = async (mode: string) => callsOf((await configure({ mode })).write).at(-1)!;
    expect(await close("admin_managed")).toMatchObject({ functionName: "finishAdminManaged", args: [run.accessManager, run.timelock] });
    expect((await close("governance_managed")).functionName).toBe("connectModules");
  });

  it("sends nothing before it knows the authority mode", async () => {
    await expect(configure({ mode: "" })).rejects.toThrow("Cannot finalize authority without a selected authority mode.");
  });

  it("sends no setup when the chain already shows its last connection", async () => {
    expect((await configure({ registered: run.workOffers })).sent).toEqual(["bootstrapCommunity"]);
    expect((await configure({ registered: run.workOffers, mode: "admin_managed", coordinatorIsAdmin: false })).sent).toEqual(["bootstrapCommunity"]);
  });

  it("refuses a run of an earlier wizard: its coordinator or its AccessManager cannot reach the community", async () => {
    await expect(configure({ coordinatorIsAdmin: false })).rejects.toThrow(/missing ADMIN_ROLE.*earlier version of the wizard/);
    const writes: unknown[] = [];
    await expect(configure({ timelockAdmin: DEPLOYER, onWrite: (call) => writes.push(call) })).rejects.toThrow(/earlier version of the wizard/);
    expect(writes).toEqual([]); // not even the registration
  });

  describe("PROVISION_TREASURY_SAFE after a transaction whose confirmation was lost", () => {
    const HELPER = "0x7900000000000000000000000000000000000079";
    const SENT = `0x${"5".repeat(64)}` as const;
    const preparedReceipt = () => {
      const abi = bootstrapCoordinatorArtifact.abi as Abi;
      const event = abi.find((item) => item.type === "event" && item.name === "CommunityPrepared") as AbiEvent;
      const args: Record<string, string> = { operator: DEPLOYER, accessManager: run.accessManager, treasurySafe: ZERO };
      const plain = event.inputs.filter((input) => !input.indexed);
      return {
        status: "success",
        logs: [{ address: COORDINATOR, topics: encodeEventTopics({ abi, eventName: "CommunityPrepared", args }), data: encodeAbiParameters(plain, plain.map((input) => args[input.name!])) }],
      };
    };
    const provision = async (o: { mined?: boolean; pending?: boolean; sent?: boolean }) => {
      const publicClient = {
        getTransactionCount: vi.fn().mockResolvedValue(1n),
        getBytecode: vi.fn(async ({ address }: { address: string }) => (address === HELPER ? helperArtifact.deployedBytecode : "0x1234")),
        readContract: vi.fn(async ({ functionName }: { functionName: string }) => (functionName === "handoffHelper" ? HELPER : 1n)),
        simulateContract: vi.fn().mockResolvedValue({}),
        estimateContractGas: vi.fn().mockResolvedValue(21000n),
        getTransactionReceipt: vi.fn(async () => {
          if (o.mined) return preparedReceipt();
          throw new TransactionReceiptNotFoundError({ hash: SENT });
        }),
        getTransaction: vi.fn(async () => {
          if (o.pending) return { hash: SENT };
          throw new TransactionNotFoundError({ hash: SENT });
        }),
        waitForTransactionReceipt: vi.fn(async () => preparedReceipt()),
      } as any;
      const write = vi.fn().mockResolvedValue(`0x${"a".repeat(64)}`);
      const session = { ...makeSession(), deploymentAddresses: undefined, steps: [{ key: "PROVISION_TREASURY_SAFE", status: "failed", expectedTxCount: 1, confirmedTxCount: 0, txHashes: [] }], ...(o.sent === false ? {} : { lastSentTx: SENT }) } as any;
      const context = makeContext();
      const events: unknown[] = [];
      context.onTxSent = (hash: string) => events.push(["sent", hash]);
      context.onTxConfirmed = (hash: string) => events.push(["confirmed", hash]);
      context.onDeploymentAddresses = (patch: object) => events.push(patch);
      const executor = createFactoryDeployStepExecutor({ publicClient, writeContractAsync: write, connectedAddress: DEPLOYER });
      const result = await executor("PROVISION_TREASURY_SAFE", session, context).catch((error: Error) => error);
      return { result, write, events };
    };

    it("saves the hash as soon as the wallet sends it", async () => {
      const { result, events } = await provision({ sent: false });
      const hash = `0x${"a".repeat(64)}`;
      expect(result).toEqual({ txHashes: [hash] });
      expect(events).toEqual([["sent", hash], ["confirmed", hash], { accessManager: run.accessManager }]);
    });

    it("uses what it created, and signs nothing again", async () => {
      const { result, write, events } = await provision({ mined: true });
      expect(write).not.toHaveBeenCalled();
      expect(result).toEqual({ txHashes: [] });
      expect(events).toEqual([["confirmed", SENT], { accessManager: run.accessManager }]);
    });

    it("waits while it is pending, and signs again only when the network does not know it", async () => {
      const waiting = await provision({ pending: true });
      expect((waiting.result as Error).message).toMatch(/still pending.*use Resume/);
      expect(waiting.write).not.toHaveBeenCalled();
      expect((await provision({})).write).toHaveBeenCalledTimes(1);
    });
  });

  it("recovers the modules of the last layer from the factory when the session lost them", async () => {
    const session = makeSession();
    delete session.deploymentAddresses.workOffers;
    delete session.deploymentAddresses.juryRandomness;
    const { write, addresses } = await configure({ session });
    expect(connectionsOf(write)).toMatchObject({ workOffers: run.workOffers, juryRandomness: run.juryRandomness });
    expect(addresses).toContainEqual(expect.objectContaining({ workOffers: run.workOffers }));
  });

  it("gives the Marketplace INVESTOR_APPROVAL_OBJECTION_ROLE (22), and gates the work offers settings with ADMIN", async () => {
    const access = callsOf((await configure()).write).find((call) => call.functionName === "bootstrapAccessAndRuntime")!;
    const [, assignments, grants] = access.args;
    const rows = (target: string) =>
      assignments.filter((row: { target: string }) => row.target === target).map((row: { selectors: string[]; role: bigint }) => [Number(row.role), row.selectors]);
    expect(grants.filter((grant: { role: bigint }) => Number(grant.role) === 22).map((grant: { account: string }) => grant.account)).toEqual([run.marketplace]);
    expect(rows(run.investorApproval)).toEqual([[22, [toFunctionSelector("openObjection(bytes32,uint64)")]]]);
    expect(rows(run.workOffers)).toEqual([[0, ["setArbitrator(address,bytes)", "pause()", "unpause()"].map((signature) => toFunctionSelector(signature))]]);
  });

  it("bootstraps the community with the configured investor cap and work share, 50% and 50/50 by default", async () => {
    const policy = async (config: Record<string, unknown>) => {
      const { write } = await configure({ config, session: { ...makeSession(), communityId: undefined } as never });
      return callsOf(write).find((call) => call.functionName === "bootstrapCommunity")!.args[4];
    };
    expect(await policy({})).toMatchObject({ investorShareCapBps: 5000, workShareBps: 5000 });
    expect(await policy({ investorShareCapBps: 2500, workShareBps: 8000 })).toMatchObject({ investorShareCapBps: 2500, workShareBps: 8000 });
  });

  it("refuses an arbitrator without contract code before creating anything", async () => {
    const write = vi.fn();
    const executor = createFactoryDeployStepExecutor({
      publicClient: { getBytecode: vi.fn().mockResolvedValue("0x") } as any,
      writeContractAsync: write,
      connectedAddress: DEPLOYER,
    });
    for (const [field, message] of [
      ["workOffersArbitrator", /Work offers arbitrator 0x30+9 has no contract code/],
      ["investmentArbitrator", /Investment arbitrator 0x30+9 has no contract code/],
    ] as const) {
      const context = makeContext();
      context.config[field] = ARBITRATOR;
      for (const step of ["PROVISION_TREASURY_SAFE", "DEPLOY_STACK"] as const) {
        await expect(executor(step, makeSession(), context)).rejects.toThrow(message);
      }
    }
    expect(write).not.toHaveBeenCalled();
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
    const executor = createFactoryDeployStepExecutor({ publicClient, writeContractAsync, connectedAddress: DEPLOYER });
    const sent = () => writeContractAsync.mock.calls.map(([call]: any[]) => call);
    return { executor, publicClient, writeContractAsync, sent };
  }

  async function configure(session = makeSession()) {
    process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR = "0x2000000000000000000000000000000000000002";
    try {
      const c = chain((functionName, args) =>
        functionName === "extensionModules" ? ZERO : functionName === "hasRole" && args[1] === MANAGER ? true : undefined,
      );
      session.deploymentConfig = { authorityMode: "governance_managed" };
      await c.executor("CONFIGURE_ACCESS_PERMISSIONS", session, makeContext());
      return callsOf(c.writeContractAsync);
    } finally {
      delete process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR;
    }
  }

  describe.each(MODES)("%s", (mode) => {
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
    /** A timelock whose roles belong to the Governor, and its admin role to the AccessManager; `extra` also holds `role`. */
    const timelockReads = (role?: string, extra?: string) => (name: string, args: readonly unknown[], address: string) => {
      if (address !== TIMELOCK) return undefined;
      if (ROLE_IDS[name]) return ROLE_IDS[name];
      if (name !== "hasRole") return undefined;
      if (args[1] === MANAGER) return args[0] === ROLE_IDS.DEFAULT_ADMIN_ROLE;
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

    it("refuses a run of an earlier wizard, without telling the wallet to revoke its timelock role", async () => {
      for (const mode of MODES) {
        const { c, done } = finalize((name, args, address) => {
          if (address === TIMELOCK && name === "hasRole" && args[0] === ROLE_IDS.DEFAULT_ADMIN_ROLE) return args[1] === DEPLOYER;
          return correctReads(name, args, address);
        }, mode);
        const error: Error = await done.then(() => new Error("it finalized"), (reason) => reason);
        expect(error.message).toMatch(/earlier version of the wizard/);
        expect(error.message).not.toMatch(/cast send/);
        expect(c.sent()).toEqual([]);
      }
    });

    it("closes only with the treasury guard connected and, in the governance mode, a Safe that only the timelock owns", async () => {
      const GUARD = "0x7a0000000000000000000000000000000000007a";
      const close = async (mode: (typeof MODES)[number], safe: { owners?: string[]; threshold?: bigint; bound?: string }) => {
        const c = chain((name, args, address) => {
          if (address === SAFE && name === "getOwners") return safe.owners ?? [TIMELOCK];
          if (address === SAFE && name === "getThreshold") return safe.threshold ?? 1n;
          if (name === "guard") return safe.bound ?? GUARD;
          if (name === "getCommunityModules") return { ...expectedModules(), treasuryVault: SAFE };
          return correctReads(name, args, address);
        }, 77n);
        c.publicClient.getContractEvents.mockResolvedValue(grantLogs([STRANGER_TO_NOTHING], TIMELOCK));
        const session = makeSession();
        Object.assign(session.deploymentAddresses, { treasurySafe: SAFE, treasuryGuard: GUARD });
        session.deploymentConfig = { authorityMode: mode };
        const error = await withoutWaiting(() => c.executor("FINALIZE_AUTHORITY_MODE", session, makeContext())).then(() => undefined, (reason: Error) => reason);
        return error?.message ?? "";
      };
      const ownership = /treasury Safe not owned only by the timelock/;
      expect(await close("governance_managed", {})).not.toMatch(/treasury (Safe|guard) not/);
      expect(await close("governance_managed", { owners: [DEPLOYER] })).toMatch(ownership);
      expect(await close("governance_managed", { owners: [TIMELOCK, STRANGER] })).toMatch(ownership);
      expect(await close("governance_managed", { threshold: 2n })).toMatch(ownership);
      expect(await close("admin_managed", { owners: [DEPLOYER] })).not.toMatch(/treasury (Safe|guard) not/);
      for (const mode of MODES) expect(await close(mode, { bound: ZERO })).toMatch(/treasury guard not connected/);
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

    it("reads the new grants again right before the transaction that takes the powers of the wallet", async () => {
      for (const role of ["ADMIN_ROLE", "PROPOSER_ROLE"]) {
        for (const unread of [false, true]) {
          let reads = 0;
          const granted = () => reads > 1; // after the first check
          const c = chain((name, args, address) => {
            if (granted() && !unread && role === "ADMIN_ROLE" && name === "getAccess" && args[0] === 0n && args[1] === STRANGER) return [1, 0, 0, 0];
            return address === TIMELOCK && granted() && !unread ? timelockReads(role, STRANGER)(name, args, address) : correctReads(name, args, address);
          }, 77n);
          c.publicClient.getContractEvents.mockImplementation(async () => {
            reads += 1;
            if (granted() && unread) throw refusal;
            return grantLogs([STRANGER_TO_NOTHING, ...(granted() ? [STRANGER] : [])], TIMELOCK);
          });
          const session = makeSession();
          session.deploymentConfig = { authorityMode: "governance_managed" };
          const error = await withoutWaiting(() => c.executor("FINALIZE_AUTHORITY_MODE", session, makeContext())).then(() => undefined, (reason: Error) => reason);
          expect(error?.message, role).toMatch(unread ? /grants .*could not be read/ : new RegExp(`${STRANGER} holds ${role}`));
          expect(c.sent()).toEqual([]);
        }
      }
    });

    it("reads the parts from the block where its receipt proves that the AccessManager was deployed", async () => {
      // The timelock is already admin, so the step does not wait for it
      const c = chain((name, args, address) => (name === "hasRole" && address === MANAGER && args[1] === TIMELOCK ? [true, 0] : correctReads(name, args, address)), 77n);
      c.publicClient.getBlockNumber.mockResolvedValue(50_000n);
      c.publicClient.getTransactionReceipt.mockImplementation(async ({ hash }: { hash: string }) =>
        /[2c]$/.test(hash) ? { contractAddress: MANAGER, blockNumber: 45_000n, logs: [{ address: MANAGER, topics: [], data: "0x" }] } : { blockNumber: 44_000n, logs: [{ address: SAFE, topics: [], data: "0x" }] },
      );
      c.publicClient.getContractEvents.mockImplementation(async ({ fromBlock }: { fromBlock: bigint }) => {
        if (fromBlock === 0n) throw refusal;
        return grantLogs([STRANGER_TO_NOTHING], TIMELOCK);
      });
      const session = makeSession();
      session.deploymentConfig = { authorityMode: "governance_managed" };
      session.steps = [{ key: "PROVISION_TREASURY_SAFE", status: "succeeded", expectedTxCount: 2, confirmedTxCount: 2, txHashes: [`0x${"1".repeat(64)}`, `0x${"2".repeat(64)}`] }];
      const error: Error | undefined = await c.executor("FINALIZE_AUTHORITY_MODE", session, makeContext()).then(() => undefined, (reason) => reason);
      expect(error?.message ?? "").not.toMatch(/Cannot finalize/);
      expect(c.publicClient.getContractEvents.mock.calls.map(([call]: any[]) => call.fromBlock)).toEqual([0n, 45_000n, 49_000n]); // the second check, only the new blocks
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
    const access = (await configure()).find((call) => call.functionName === "bootstrapAccessAndRuntime");
    const rows = access!.args[1] as Array<{ target: string; selectors: string[]; role: number }>;
    const roleOf = (target: string, signature: string) =>
      Number(rows.find((row) => row.target === target && row.selectors.includes(toFunctionSelector(signature)))?.role);
    expect(roleOf(PROVIDER, "request(uint256,uint256)")).toBe(23);
    expect(roleOf(ENGAGEMENTS, "assignJury(uint256,uint256)")).toBe(24);
    expect(roleOf(ENGAGEMENTS, "setJuryRandomness(address)")).toBe(0);
    const grants = (access!.args.flat() as Array<{ role?: bigint; account?: string }>).filter((g) => g?.account && [23, 24].includes(Number(g.role)));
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
        if (functionName === "hasCommunityRole") return true; // a stranger can make this wallet an admin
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
    const executor = createFactoryDeployStepExecutor({ publicClient, writeContractAsync, connectedAddress: DEPLOYER });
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
    ["not admin", "hasCommunityRole", false],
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
    const chain = setup({ next: 7n, lag: { read: "hasCommunityRole", answer: false, times: 99 } });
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
    expect(chain.sent()).toEqual(["multicall"]);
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
