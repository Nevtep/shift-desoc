"use client";

import { useMemo } from "react";
import { getAbiItem, toFunctionSelector, type Abi, type Hex } from "viem";

import { CONTRACTS } from "../lib/contracts";
import type { CanCallReader } from "../lib/admin/can-call";
import { mapCanCallToDirectAuthority, type CanCallStatus } from "../lib/admin/write-surface";
import { useModuleCallAuthority } from "./useModuleCallAuthority";
import type { ValuableActionAuthorityMode } from "../lib/community-overview/types";

export type ValuableActionOperation = "create" | "edit" | "activate" | "deactivate";

export type ValuableActionAuthorityEvaluation = {
  operation: ValuableActionOperation;
  mode: ValuableActionAuthorityMode;
  reasonCode?: string;
  reasonMessage?: string;
};

export function evaluateValuableActionAuthorityMode(input: {
  operation: ValuableActionOperation;
  boundaryValid: boolean;
  hasDirectWrite: boolean;
  hasGovernancePath: boolean;
  isConnected: boolean;
}): ValuableActionAuthorityEvaluation {
  if (!input.boundaryValid) {
    return {
      operation: input.operation,
      mode: "blocked",
      reasonCode: "boundary_invalid",
      reasonMessage: "Action cannot cross community boundaries.",
    };
  }

  if (!input.isConnected) {
    return {
      operation: input.operation,
      mode: "blocked",
      reasonCode: "wallet_disconnected",
      reasonMessage: "Connect wallet to continue.",
    };
  }

  if (input.hasDirectWrite) {
    return {
      operation: input.operation,
      mode: "direct_write",
    };
  }

  if (input.hasGovernancePath) {
    return {
      operation: input.operation,
      mode: "governance_required",
      reasonCode: "timelock_required",
      reasonMessage: "Submit this change through governance proposal flow.",
    };
  }

  return {
    operation: input.operation,
    mode: "blocked",
    reasonCode: "no_authority_path",
    reasonMessage: "No authorized execution path is available.",
  };
}

export function useValuableActionAuthorityMode(input: {
  operation: ValuableActionOperation;
  boundaryValid: boolean;
  hasDirectWrite: boolean;
  hasGovernancePath: boolean;
  isConnected: boolean;
}) {
  return useMemo(() => evaluateValuableActionAuthorityMode(input), [
    input.boundaryValid,
    input.hasDirectWrite,
    input.hasGovernancePath,
    input.isConnected,
    input.operation,
  ]);
}

/**
 * Canonical ValuableActionRegistry function guarding each Manager admin operation.
 * The mapping mirrors the AccessManaged (`restricted`) surface of the contract;
 * it does not introduce any app-side shadow authority.
 */
export const VALUABLE_ACTION_OPERATION_FUNCTION: Record<ValuableActionOperation, string> = {
  create: "proposeValuableAction",
  edit: "update",
  activate: "activateFromGovernance",
  deactivate: "deactivate",
};

export function resolveValuableActionOperationSelector(operation: ValuableActionOperation): Hex | null {
  const functionName = VALUABLE_ACTION_OPERATION_FUNCTION[operation];
  if (!functionName) return null;

  try {
    const abiItem = getAbiItem({ abi: CONTRACTS.valuableActionRegistry.abi, name: functionName });
    if (!abiItem || abiItem.type !== "function") return null;
    return toFunctionSelector(abiItem);
  } catch {
    return null;
  }
}

export type ValuableActionDirectAuthorityStatus = CanCallStatus;

/** Re-exported: the fail-closed `canCall` mapping lives in lib/admin/write-surface (single implementation). */
export { mapCanCallToDirectAuthority };

export type ValuableActionDirectWriteAuthority = {
  status: ValuableActionDirectAuthorityStatus;
  hasDirectWrite: boolean;
  isChecking: boolean;
};

/**
 * @deprecated Thin adapter over `useModuleCallAuthority` (the only wallet `canCall` hook); new Manager
 * writes use `useWriteSurface`. Fails closed on any missing wiring or read error.
 */
export function useValuableActionDirectWriteAuthority(input: {
  operation: ValuableActionOperation;
  walletAddress?: string;
  registryAddress?: string;
  accessManagerAddress?: string;
  publicClient?: CanCallReader | null;
  enabled?: boolean;
}): ValuableActionDirectWriteAuthority {
  return useModuleCallAuthority({
    walletAddress: input.walletAddress,
    target: input.registryAddress,
    accessManager: input.accessManagerAddress,
    abi: CONTRACTS.valuableActionRegistry.abi as Abi,
    functionName: VALUABLE_ACTION_OPERATION_FUNCTION[input.operation],
    publicClient: input.publicClient,
    enabled: input.enabled,
  });
}
