import { ContractFunctionExecutionError, ContractFunctionRevertedError, encodeErrorResult, type Abi } from "viem";

import sbtArtifact from "../../abis/ValuableActionSBT.json";
import { WriteFailedError, writeFailureReason } from "../../lib/admin/write-surface";

/** The error `useWriteSurface.execute` throws when the SBT reverts with `InvalidInput(reason)`. */
export function refusal(reason: string): WriteFailedError {
  const abi = sbtArtifact.abi as Abi;
  const data = encodeErrorResult({ abi, errorName: "InvalidInput", args: [reason] });
  const revert = new ContractFunctionRevertedError({ abi, data, functionName: "addAddon" });
  const cause = new ContractFunctionExecutionError(revert, { abi, args: [], functionName: "addAddon" });
  return new WriteFailedError(writeFailureReason(cause), { cause });
}
