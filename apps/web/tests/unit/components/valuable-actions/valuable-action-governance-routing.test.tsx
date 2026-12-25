import { describe, expect, it } from "vitest";

import { buildValuableActionContractPayload, executeMutationByMode } from "../../../../hooks/useValuableActionAdminMutations";
import { STARTER_VALUABLE_ACTION } from "../../../../lib/deploy/initialization";

const REMOVED_FIELDS = ["verifierRewardWeight", "slashVerifierBps", "evidenceTypes", "proposalThreshold", "automationRules"];

describe("valuable action governance routing", () => {
  it.each([
    ["the admin form", buildValuableActionContractPayload({ communityId: 1, title: "Action", metadataCid: "cid" })],
    ["the deploy wizard", STARTER_VALUABLE_ACTION],
  ])("sends none of the fields removed from the contract: %s", (_, action) => {
    expect(Object.keys(action).filter((key) => REMOVED_FIELDS.includes(key))).toEqual([]);
  });

  it("produces governance route result when mode is governance_required", async () => {
    const result = await executeMutationByMode("governance_required", {
      communityId: 1,
      actionId: 2,
      title: "Update action",
      metadataCid: "bafy-test-cid",
      category: "ENGAGEMENT_ONE_SHOT",
      verifierPolicy: "JURY",
      membershipTokenReward: 1,
      jurorsMin: 3,
      panelSize: 5,
      verifyWindow: 3600,
      cooldownPeriod: 300,
    });

    expect(result.route).toBe("governance");
    expect(result.status).toBe("pending");
    expect(result.contractPayload?.membershipTokenReward).toBe(1);
    expect(result.contractPayload?.jurorsMin).toBe(3);
    expect(result.contractPayload?.panelSize).toBe(5);
  });

  it("rejects payloads that violate contract validation rules", async () => {
    await expect(
      executeMutationByMode("governance_required", {
        communityId: 1,
        title: "Invalid action",
        metadataCid: "",
        category: "ENGAGEMENT_ONE_SHOT",
        verifierPolicy: "JURY",
        membershipTokenReward: 0,
        jurorsMin: 0,
        panelSize: 0,
        verifyWindow: 0,
        cooldownPeriod: 0,
      })
    ).rejects.toThrow("MembershipToken reward cannot be zero.");
  });

  it("rejects a time to vote under one hour, like the contract", async () => {
    const payload = {
      communityId: 1, title: "Quick vote", metadataCid: "cid", category: "ENGAGEMENT_ONE_SHOT", verifierPolicy: "JURY",
      membershipTokenReward: 1, jurorsMin: 1, panelSize: 1, cooldownPeriod: 1,
    } as const;
    await expect(executeMutationByMode("governance_required", { ...payload, verifyWindow: 3599 })).rejects.toThrow("at least 1 hour");
    await expect(executeMutationByMode("governance_required", { ...payload, verifyWindow: 3600 })).resolves.toMatchObject({ route: "governance" });
  });
});
