import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { HandoffVerification } from "../../../components/communities/overview/handoff-verification";
import { ACCESS_WIRING_CHECKS, evaluateAccessInspection, type AccessReadResults } from "../../../lib/community-overview/access-inspection";
import { evaluateHandoffVerification } from "../../../lib/community-overview/handoff-verification";
import type { CommunityModules } from "../../../hooks/useCommunityModules";

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const TIMELOCK = addr(2);
const WALLET = addr(77);
const CREATOR = addr(55);

function modules(): CommunityModules {
  const m: Record<string, `0x${string}`> = { accessManager: addr(1), timelock: TIMELOCK, engagementsManager: addr(9) };
  let i = 10;
  for (const c of ACCESS_WIRING_CHECKS) if (c.targetKey !== "engagements") m[c.targetKey] ??= addr(i++);
  return m as CommunityModules;
}

function reads(opts: { timelockAdmin: boolean | null; walletAdmin: boolean | null; bootstrapAdmin?: boolean | null; creator?: `0x${string}` | null; walletHoldsAdmin?: boolean | null }): AccessReadResults {
  const functionRoles: AccessReadResults["functionRoles"] = {};
  ACCESS_WIRING_CHECKS.forEach((c, i) => {
    functionRoles[i] = BigInt(c.role === "ADMIN" ? 0 : c.role);
  });
  return {
    adminRole: 0n,
    functionRoles,
    timelockHasRole: { "0": opts.timelockAdmin },
    connectedWallet: WALLET,
    connectedWalletHasAdmin: opts.walletHoldsAdmin === undefined ? false : opts.walletHoldsAdmin,
    formerAdmin: opts.creator === undefined ? CREATOR : opts.creator,
    formerAdminHasAdmin: opts.creator === null ? null : opts.walletAdmin,
    bootstrapCoordinator: addr(88),
    bootstrapHasAdmin: opts.bootstrapAdmin === undefined ? false : opts.bootstrapAdmin
  };
}

const handoff = (r: AccessReadResults | null, wallet: `0x${string}` | null = WALLET) =>
  evaluateHandoffVerification(evaluateAccessInspection(modules(), r, wallet), r);
const state = (h: ReturnType<typeof handoff>, key: string) => h.checks.find((c) => c.key === key)!.state;

describe("evaluateHandoffVerification", () => {
  it("reports a completed governance-managed handoff only when positive and negative checks pass", () => {
    const h = handoff(reads({ timelockAdmin: true, walletAdmin: false }));
    expect(h.status).toBe("complete");
    expect(state(h, "timelockAdmin")).toBe("pass");
    expect(state(h, "restrictedSelectors")).toBe("pass");
    expect(state(h, "formerAdmin")).toBe("pass");
    expect(state(h, "bootstrapCoordinator")).toBe("pass");
  });

  it("fails when the bootstrap coordinator still holds ADMIN", () => {
    const h = handoff(reads({ timelockAdmin: true, walletAdmin: false, bootstrapAdmin: true }));
    expect(h.status).toBe("failed");
    expect(state(h, "bootstrapCoordinator")).toBe("fail");
  });

  it("surfaces a lingering former admin as a failure", () => {
    const h = handoff(reads({ timelockAdmin: true, walletAdmin: true }));
    expect(h.status).toBe("failed");
    expect(state(h, "formerAdmin")).toBe("fail");
  });

  it("probes the real community creator, not the connected wallet", () => {
    const h = handoff(reads({ timelockAdmin: true, walletAdmin: true, walletHoldsAdmin: false }));
    expect(h.status).toBe("failed");
    expect(state(h, "formerAdmin")).toBe("fail");
    expect(h.checks.find((c) => c.key === "formerAdmin")!.detail).toBe(CREATOR);
  });

  it("ignores the connected wallet entirely for the former-admin check", () => {
    const h = handoff(reads({ timelockAdmin: true, walletAdmin: false, walletHoldsAdmin: true }));
    expect(state(h, "formerAdmin")).toBe("pass");
    expect(h.status).toBe("complete");
    expect(handoff(reads({ timelockAdmin: true, walletAdmin: false }), null).status).toBe("complete");
  });

  it("is unknown when the creator cannot be read, even if the wallet lacks ADMIN", () => {
    const h = handoff(reads({ timelockAdmin: true, walletAdmin: false, creator: null }));
    expect(state(h, "formerAdmin")).toBe("unknown");
    expect(h.checks.find((c) => c.key === "formerAdmin")!.detail).toBeNull();
    expect(h.status).toBe("unknown");
  });

  it("never passes unreadable probes: they are unknown", () => {
    const h = handoff(reads({ timelockAdmin: true, walletAdmin: null }));
    expect(h.status).toBe("unknown");
    expect(state(h, "formerAdmin")).toBe("unknown");
    expect(handoff(null).status).toBe("unknown");
    expect(state(handoff(null), "timelockAdmin")).toBe("unknown");
  });

  it("keeps the bootstrap coordinator unknown when its read failed or has no address", () => {
    const h = handoff(reads({ timelockAdmin: true, walletAdmin: false, bootstrapAdmin: null }));
    expect(state(h, "bootstrapCoordinator")).toBe("unknown");
    expect(h.status).toBe("unknown");
    const none = { ...reads({ timelockAdmin: true, walletAdmin: false }), bootstrapCoordinator: null, bootstrapHasAdmin: true };
    expect(state(handoff(none), "bootstrapCoordinator")).toBe("unknown");
  });

  it("reports handoff not performed for an admin-managed community with the same evidence format", () => {
    const h = handoff(reads({ timelockAdmin: false, walletAdmin: true }));
    expect(h.status).toBe("not_performed");
    expect(h.checks.map((c) => c.key)).toEqual(handoff(reads({ timelockAdmin: true, walletAdmin: false })).checks.map((c) => c.key));
    expect(state(h, "timelockAdmin")).toBe("fail");
  });
});

describe("HandoffVerification", () => {
  const render_ = (h: ReturnType<typeof handoff>, loading = false) => render(<HandoffVerification handoff={h} loading={loading} />);

  it("never renders complete while a probe is unknown", () => {
    render_(handoff(reads({ timelockAdmin: true, walletAdmin: false, bootstrapAdmin: null })));
    expect(screen.getByTestId("handoff-status")).toHaveTextContent("unknown");
    expect(screen.getByTestId("handoff-check-bootstrapCoordinator")).toHaveTextContent("unknown");
    expect(screen.getByTestId("handoff-check-timelockAdmin")).toHaveTextContent("pass");
  });

  it("renders a completed handoff", () => {
    render_(handoff(reads({ timelockAdmin: true, walletAdmin: false })));
    expect(screen.getByTestId("handoff-status")).toHaveTextContent("Handoff complete");
  });

  it("renders failure and not-performed states and a checking state while loading", () => {
    const { rerender } = render_(handoff(reads({ timelockAdmin: true, walletAdmin: true })));
    expect(screen.getByTestId("handoff-status")).toHaveTextContent("Former admin authority lingering");
    expect(screen.getByTestId("handoff-check-formerAdmin")).toHaveTextContent("fail");
    rerender(<HandoffVerification handoff={handoff(reads({ timelockAdmin: false, walletAdmin: true }))} loading={false} />);
    expect(screen.getByTestId("handoff-status")).toHaveTextContent("Handoff not performed");
    rerender(<HandoffVerification handoff={handoff(null)} loading />);
    expect(screen.getByTestId("handoff-status")).toHaveTextContent("checking");
  });
});
