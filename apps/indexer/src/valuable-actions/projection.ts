import { InconsistentEvent } from "../store/event-rows";

export type ValuableActionStatus = "pending" | "active" | "inactive" | "cancelled" | "rejected";

export type ValuableActionProjectionState = {
  communityId: number;
  actionId: number;
  titleTemplate: string | null;
  evidenceSpecCid: string | null;
  metadataSchemaId: string | null;
  isActive: boolean;
  /** pending -> active/cancelled/rejected; active <-> inactive. Expiry is a contract view (pendingExpiresAt). */
  status: ValuableActionStatus;
  /** The ValuableActionCreated `creator`: the member for member proposals, the authority otherwise. */
  proposer: string | null;
  createdAtBlock: bigint;
  updatedAtBlock: bigint;
  activatedAtBlock: bigint | null;
  deactivatedAtBlock: bigint | null;
  cancelledAtBlock: bigint | null;
  rejectedAtBlock: bigint | null;
  lastEventTxHash: string;
  lastEventName: string;
};

export type ValuableActionLifecycleEvent =
  | {
      kind: "created";
      communityId: number;
      actionId: number;
      titleTemplate: string | null;
      evidenceSpecCid: string | null;
      metadataSchemaId: string | null;
      proposer?: string | null;
      blockNumber: bigint;
      txHash: string;
    }
  | {
      kind: "updated";
      communityId: number;
      actionId: number;
      titleTemplate: string | null;
      evidenceSpecCid: string | null;
      metadataSchemaId: string | null;
      blockNumber: bigint;
      txHash: string;
    }
  | {
      kind: "activated";
      communityId: number;
      actionId: number;
      blockNumber: bigint;
      txHash: string;
    }
  | {
      kind: "deactivated";
      communityId: number;
      actionId: number;
      blockNumber: bigint;
      txHash: string;
    }
  | {
      kind: "cancelled" | "rejected";
      communityId: number;
      actionId: number;
      blockNumber: bigint;
      txHash: string;
    };

/** Status of a row projected before `status` existed (SHI-238): an action that was ever activated is not pending. */
export function deriveLegacyStatus(row: {
  isActive?: boolean | null;
  activatedAtBlock?: bigint | null;
  deactivatedAtBlock?: bigint | null;
}): ValuableActionStatus {
  if (row.isActive) return "active";
  return row.activatedAtBlock != null || row.deactivatedAtBlock != null ? "inactive" : "pending";
}

export function reduceValuableActionLifecycle(
  current: ValuableActionProjectionState | null,
  event: ValuableActionLifecycleEvent
): ValuableActionProjectionState {
  if (event.kind === "created" || !current) {
    if (event.kind !== "created") {
      throw new InconsistentEvent("lifecycle out of order: non-create event without create");
    }

    return {
      communityId: event.communityId,
      actionId: event.actionId,
      titleTemplate: event.titleTemplate,
      evidenceSpecCid: event.evidenceSpecCid,
      metadataSchemaId: event.metadataSchemaId,
      isActive: false,
      status: "pending",
      proposer: event.proposer ?? null,
      createdAtBlock: event.blockNumber,
      updatedAtBlock: event.blockNumber,
      activatedAtBlock: null,
      deactivatedAtBlock: null,
      cancelledAtBlock: null,
      rejectedAtBlock: null,
      lastEventTxHash: event.txHash,
      lastEventName: "ValuableActionCreated",
    };
  }

  if (current.communityId !== event.communityId) {
    throw new Error("community boundary violation");
  }

  if (current.actionId !== event.actionId) {
    throw new Error("action id mismatch");
  }

  switch (event.kind) {
    case "updated":
      return {
        ...current,
        titleTemplate: event.titleTemplate,
        evidenceSpecCid: event.evidenceSpecCid,
        metadataSchemaId: event.metadataSchemaId,
        updatedAtBlock: event.blockNumber,
        lastEventTxHash: event.txHash,
        lastEventName: "ValuableActionUpdated",
      };
    case "activated":
      return {
        ...current,
        isActive: true,
        status: "active",
        updatedAtBlock: event.blockNumber,
        activatedAtBlock: event.blockNumber,
        lastEventTxHash: event.txHash,
        lastEventName: "ValuableActionActivated",
      };
    case "deactivated":
      return {
        ...current,
        isActive: false,
        status: "inactive",
        updatedAtBlock: event.blockNumber,
        deactivatedAtBlock: event.blockNumber,
        lastEventTxHash: event.txHash,
        lastEventName: "ValuableActionDeactivated",
      };
    case "cancelled":
      return {
        ...current,
        isActive: false,
        status: "cancelled",
        updatedAtBlock: event.blockNumber,
        cancelledAtBlock: event.blockNumber,
        lastEventTxHash: event.txHash,
        lastEventName: "ValuableActionPendingCancelled",
      };
    case "rejected":
      return {
        ...current,
        isActive: false,
        status: "rejected",
        updatedAtBlock: event.blockNumber,
        rejectedAtBlock: event.blockNumber,
        lastEventTxHash: event.txHash,
        lastEventName: "ValuableActionPendingRejected",
      };
    default:
      return current;
  }
}

export function toValuableActionProjectionId(communityId: number, actionId: number) {
  return `${communityId}:${actionId}`;
}
