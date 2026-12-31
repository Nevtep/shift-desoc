import { BaseError, ContractFunctionRevertedError, encodeErrorResult, zeroAddress, type Address } from "viem";
import { vi } from "vitest";

import { JURY_CALL_ABI } from "../../../lib/engagements/jury-abi";

export const ENGAGEMENTS = "0x0000000000000000000000000000000000000008" as Address;
export const RANDOMNESS = "0x00000000000000000000000000000000000000c1" as Address;
export const who = (n: number) => `0x${n.toString(16).padStart(40, "a")}` as Address;

/** A revert as viem reports it, with the custom error decoded. */
export function revert(errorName: string, args: readonly unknown[] = []) {
  const data = encodeErrorResult({ abi: JURY_CALL_ABI, errorName, args } as never);
  const cause = new ContractFunctionRevertedError({ abi: JURY_CALL_ABI, data, functionName: "submit" });
  return new BaseError("The contract function reverted.", { cause });
}

export type JuryReads = Record<string, unknown | ((args: readonly unknown[]) => unknown)>;

/** The contracts that decide a draw: five verifiers, panels of three, 1 gwei, and a price of 1,000 gas units. */
export function juryChain(reads: JuryReads = {}, wallet: { balance?: bigint; gasPrice?: bigint; tip?: bigint; gas?: bigint } = {}) {
  const state = {
    reads: {
      juryRandomness: RANDOMNESS,
      verifierManager: who(101),
      actionRegistry: who(102),
      getValuableAction: { panelSize: 3, jurorsMin: 2, maxConcurrent: 2, verifyWindow: 3600 },
      verifierElection: who(103),
      MAX_CANDIDATES: 767n,
      getEligibleVerifiers: [[1, 2, 3, 4, 5].map(who), [1n, 1n, 1n, 1n, 1n]],
      getEngagementJurors: [],
      juryPrice: (args: readonly unknown[]) => (args[1] as bigint) * 1_000n,
      getParticipantCooldown: 0n,
      activeEngagementCounts: 0n,
      ...reads,
    } as JuryReads,
  };
  return {
    state,
    readContract: vi.fn(async ({ functionName, args = [] }: { address: string; functionName: string; args?: readonly unknown[] }) => {
      if (!(functionName in state.reads)) throw new Error(`unexpected read ${functionName}`);
      const value = state.reads[functionName];
      const out = typeof value === "function" ? (value as (a: readonly unknown[]) => unknown)(args) : value;
      if (out instanceof Error) throw out;
      return out;
    }),
    getGasPrice: vi.fn(async () => wallet.gasPrice ?? 1_000_000_000n),
    estimateMaxPriorityFeePerGas: vi.fn(async () => wallet.tip ?? 100_000_000n),
    getBalance: vi.fn(async () => wallet.balance ?? 10n ** 18n),
    estimateContractGas: vi.fn(async (_request: Record<string, unknown>): Promise<bigint> => wallet.gas ?? 500_000n),
    simulateContract: vi.fn(async (_request: Record<string, unknown>): Promise<unknown> => ({})),
    getBlock: vi.fn(async () => ({ timestamp: BigInt(Math.floor(Date.now() / 1000)) })),
    waitForTransactionReceipt: vi.fn(async (): Promise<unknown> => ({ status: "success", logs: [] })),
  };
}

export const NO_PROVIDER = zeroAddress;
