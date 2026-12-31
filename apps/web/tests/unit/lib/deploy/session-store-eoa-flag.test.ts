import { beforeEach, describe, expect, it } from "vitest";

import { getSession, listSessions, saveSession } from "../../../../lib/deploy/session-store";
import type { DeploymentWizardSession } from "../../../../lib/deploy/types";

function session(): DeploymentWizardSession {
  return {
    sessionId: "s1",
    deployerAddress: "0x1111111111111111111111111111111111111111",
    chainId: 84532,
    status: "in-progress",
    steps: [],
    updatedAt: "2026-01-01T00:00:00.000Z",
    deploymentConfig: { communityName: "x", allowEoaTreasury: true, treasuryVault: "0x2222222222222222222222222222222222222222" },
  } as unknown as DeploymentWizardSession;
}

describe("SHI-303: the EOA-treasury opt-in is never persisted with a stored session", () => {
  beforeEach(() => window.localStorage.clear());

  it("drops the flag when saving, so a stored session cannot silently re-enable an EOA treasury", () => {
    saveSession(session());
    expect(JSON.parse(window.localStorage.getItem("shift.manager.deploy.sessions.v1")!).s1.deploymentConfig.allowEoaTreasury).toBeUndefined();
    expect(getSession("s1")?.deploymentConfig?.allowEoaTreasury).toBeUndefined();
  });

  it("ignores the flag in an older stored session when loading", () => {
    window.localStorage.setItem("shift.manager.deploy.sessions.v1", JSON.stringify({ s1: session() }));
    expect(getSession("s1")?.deploymentConfig?.allowEoaTreasury).toBeUndefined();
    expect(listSessions()[0].deploymentConfig?.allowEoaTreasury).toBeUndefined();
  });
});
