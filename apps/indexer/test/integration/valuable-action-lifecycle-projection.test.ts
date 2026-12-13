import { describe, expect, it } from "vitest";

import { reduceValuableActionLifecycle } from "../../src/valuable-actions/projection";

describe("valuable-action lifecycle projection", () => {
  it("applies create/update/activate/deactivate in order", () => {
    const created = reduceValuableActionLifecycle(null, {
      kind: "created",
      communityId: 1,
      actionId: 2,
      titleTemplate: "A",
      evidenceSpecCid: "cid-a",
      metadataSchemaId: "schema-a",
      proposer: null,
      blockNumber: 10n,
      txHash: "0x1",
    });

    const updated = reduceValuableActionLifecycle(created, {
      kind: "updated",
      communityId: 1,
      actionId: 2,
      titleTemplate: "B",
      evidenceSpecCid: "cid-b",
      metadataSchemaId: "schema-b",
      blockNumber: 11n,
      txHash: "0x2",
    });

    const activated = reduceValuableActionLifecycle(updated, {
      kind: "activated",
      communityId: 1,
      actionId: 2,
      blockNumber: 12n,
      txHash: "0x3",
    });

    const deactivated = reduceValuableActionLifecycle(activated, {
      kind: "deactivated",
      communityId: 1,
      actionId: 2,
      blockNumber: 13n,
      txHash: "0x4",
    });

    expect(deactivated.titleTemplate).toBe("B");
    expect(deactivated.isActive).toBe(false);
    expect(deactivated.activatedAtBlock).toBe(12n);
    expect(deactivated.deactivatedAtBlock).toBe(13n);
    expect(deactivated.lastEventName).toBe("ValuableActionDeactivated");
  });

  const pending = () =>
    reduceValuableActionLifecycle(null, {
      kind: "created",
      communityId: 1,
      actionId: 3,
      titleTemplate: "A",
      evidenceSpecCid: "cid-a",
      metadataSchemaId: "schema-a",
      proposer: "0xabc",
      blockNumber: 10n,
      txHash: "0x1",
    });

  it("projects a member proposal as pending with its proposer, and activation moves it to active", () => {
    const created = pending();
    expect(created.status).toBe("pending");
    expect(created.proposer).toBe("0xabc");
    expect(created.isActive).toBe(false);

    const activated = reduceValuableActionLifecycle(created, {
      kind: "activated",
      communityId: 1,
      actionId: 3,
      blockNumber: 12n,
      txHash: "0x3",
    });
    expect(activated.status).toBe("active");
    expect(activated.isActive).toBe(true);
  });

  it("projects ValuableActionPendingCancelled as cancelled and never active", () => {
    const cancelled = reduceValuableActionLifecycle(pending(), {
      kind: "cancelled",
      communityId: 1,
      actionId: 3,
      blockNumber: 11n,
      txHash: "0x2",
    });
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.isActive).toBe(false);
    expect(cancelled.cancelledAtBlock).toBe(11n);
    expect(cancelled.lastEventName).toBe("ValuableActionPendingCancelled");
  });

  it("projects ValuableActionPendingRejected as rejected and never active", () => {
    const rejected = reduceValuableActionLifecycle(pending(), {
      kind: "rejected",
      communityId: 1,
      actionId: 3,
      blockNumber: 11n,
      txHash: "0x2",
    });
    expect(rejected.status).toBe("rejected");
    expect(rejected.isActive).toBe(false);
    expect(rejected.rejectedAtBlock).toBe(11n);
    expect(rejected.lastEventName).toBe("ValuableActionPendingRejected");
  });

  it("keeps the authority-proposed lifecycle (no proposer) working and deactivation sets inactive", () => {
    const created = reduceValuableActionLifecycle(null, {
      kind: "created",
      communityId: 1,
      actionId: 4,
      titleTemplate: null,
      evidenceSpecCid: null,
      metadataSchemaId: null,
      proposer: null,
      blockNumber: 1n,
      txHash: "0x1",
    });
    const active = reduceValuableActionLifecycle(created, { kind: "activated", communityId: 1, actionId: 4, blockNumber: 2n, txHash: "0x2" });
    const off = reduceValuableActionLifecycle(active, { kind: "deactivated", communityId: 1, actionId: 4, blockNumber: 3n, txHash: "0x3" });
    expect(off.status).toBe("inactive");
    expect(off.proposer).toBeNull();
  });
});
