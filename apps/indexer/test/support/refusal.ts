import { ContractFunctionExecutionError, ContractFunctionRevertedError } from "viem";

/** What viem throws when a contract reverts a read. */
export const refusal = (functionName: string) =>
  new ContractFunctionExecutionError(new ContractFunctionRevertedError({ abi: [], functionName, message: "execution reverted" }), {
    abi: [],
    args: [],
    functionName,
  });
