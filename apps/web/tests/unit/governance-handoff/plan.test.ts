import { describe, expect, it } from "vitest";

import {
  HANDOFF_CONFIRMATION_PHRASE,
  buildHandoffSteps,
  evaluatePreconditions,
  getHandoffPhase,
  isConfirmationValid,
  type HandoffChainState,
} from "../../../lib/governance-handoff/plan";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const WALLET = A(0xa1);
const ZERO = A(0);

function state(overrides: Partial<HandoffChainState> = {}): HandoffChainState {
  return {
    communityId: 7,
    wallet: WALLET,
    addresses: {
      accessManager: A(1),
      membershipToken: A(2),
      timelock: A(3),
      governor: A(4),
      communityRegistry: A(5),
      credentialManager: A(6),
    },
    walletHasAdmin: true,
    timelockHasAdmin: false,
    walletHasMinterRole: false,
    walletHasApproverRole: true,
    totalSupply: 100n,
    walletBalance: 100n,
    walletDelegate: WALLET,
    governorTimelockRoles: { proposer: true, executor: true, canceller: true },
    walletTimelockAdmin: true,
    memberCourse: { exists: true, verifierIsTimelock: false },
    timelockIsRegistryAdmin: false,
    walletIsRegistryAdmin: true,
    registryAdminCount: 1n,
    timelockAdminExecutionDelay: 0,
    formerAdmin: WALLET,
    wiringChecks: [],
    ...overrides,
  };
}

const ids = (steps: { id: string }[]) => steps.map((s) => s.id);

describe("handoff phase", () => {
  it("is admin_managed when the wallet holds ADMIN and the timelock does not", () => {
    expect(getHandoffPhase(state())).toBe("admin_managed");
  });
  it("is governance_managed when only the timelock holds ADMIN", () => {
    expect(getHandoffPhase(state({ walletHasAdmin: false, timelockHasAdmin: true }))).toBe("governance_managed");
  });
  it("is in_progress when both hold ADMIN (interrupted handoff)", () => {
    expect(getHandoffPhase(state({ timelockHasAdmin: true }))).toBe("in_progress");
  });
  it("is unknown when nobody holds ADMIN", () => {
    expect(getHandoffPhase(state({ walletHasAdmin: false }))).toBe("unknown");
  });
});

describe("preconditions", () => {
  it("passes with founder power, delegation and clean wiring", () => {
    const result = evaluatePreconditions(state(), {});
    expect(result.canStart).toBe(true);
    expect(result.items.every((i) => i.status === "pass")).toBe(true);
  });

  it("refuses when totalSupply is 0 and no mint is requested", () => {
    const result = evaluatePreconditions(state({ totalSupply: 0n, walletBalance: 0n, walletDelegate: ZERO }), {});
    expect(result.canStart).toBe(false);
    expect(result.items.find((i) => i.id === "founderPower")?.status).toBe("fail");
  });

  it("accepts a requested mint as a planned fix (and plans the self-delegation)", () => {
    const s = state({ totalSupply: 0n, walletBalance: 0n, walletDelegate: ZERO });
    const result = evaluatePreconditions(s, { mintAmount: 5n });
    expect(result.canStart).toBe(true);
    expect(result.items.find((i) => i.id === "founderPower")?.status).toBe("planned");
    expect(result.items.find((i) => i.id === "founderDelegated")?.status).toBe("planned");
  });

  it("rejects a zero mint amount", () => {
    const s = state({ totalSupply: 0n, walletBalance: 0n, walletDelegate: ZERO });
    expect(evaluatePreconditions(s, { mintAmount: 0n }).canStart).toBe(false);
  });

  it("plans a self-delegation when the wallet holds undelegated tokens", () => {
    const result = evaluatePreconditions(state({ walletDelegate: ZERO }), {});
    expect(result.canStart).toBe(true);
    expect(result.items.find((i) => i.id === "founderDelegated")?.status).toBe("planned");
  });

  it("refuses without a connected wallet or without ADMIN", () => {
    expect(evaluatePreconditions(state({ wallet: undefined }), {}).canStart).toBe(false);
    expect(evaluatePreconditions(state({ walletHasAdmin: false }), {}).canStart).toBe(false);
  });

  it("refuses when the community is already governance-managed", () => {
    expect(evaluatePreconditions(state({ walletHasAdmin: false, timelockHasAdmin: true, walletTimelockAdmin: false }), {}).canStart).toBe(false);
  });

  it("refuses on a failed wiring check and names it", () => {
    const result = evaluatePreconditions(
      state({ wiringChecks: [{ key: "ROLE_RR_DISTRIBUTOR", label: "x", passed: false, failureReason: "Marketplace missing REVENUE_ROUTER_DISTRIBUTOR_ROLE" }] }),
      {},
    );
    expect(result.canStart).toBe(false);
    const item = result.items.find((i) => i.id === "wiring:ROLE_RR_DISTRIBUTOR");
    expect(item?.status).toBe("fail");
    expect(item?.detail).toMatch(/REVENUE_ROUTER_DISTRIBUTOR_ROLE/);
  });

  it("skips admin-managed wiring checks mid-handoff (they cannot pass) but still needs ADMIN", () => {
    const failing = [{ key: "AUTHORITY_TIMELOCK_ADMIN" as const, label: "x", passed: false, failureReason: "Timelock still holds" }];
    const result = evaluatePreconditions(state({ timelockHasAdmin: true, wiringChecks: failing }), {});
    // SHI-348: the warning of a check that passed is shown too
    const warned = evaluatePreconditions(state({ wiringChecks: [{ key: "AUTHORITY_OTHER_HOLDERS", label: "x", passed: true, warning: "Only the known accounts" }] }), {});
    expect(warned.items).toContainEqual({ id: "wiring:AUTHORITY_OTHER_HOLDERS", status: "pass", detail: "Only the known accounts" });
    expect(result.items.some((i) => i.id.startsWith("wiring:"))).toBe(false);
    expect(result.canStart).toBe(true);
  });
});

describe("mid-handoff wiring (Copilot 3)", () => {
  const failed = (key: string) => ({ key: key as never, label: key, passed: false, failureReason: `${key} failed` });
  it("still enforces unrelated wiring failures when both accounts hold ADMIN", () => {
    const r = evaluatePreconditions(state({ timelockHasAdmin: true, wiringChecks: [failed("ROLE_RR_DISTRIBUTOR"), failed("AUTHORITY_TIMELOCK_ADMIN")] }), {});
    expect(r.canStart).toBe(false);
    expect(r.items.map((i) => i.id)).toEqual(expect.arrayContaining(["wiring:ROLE_RR_DISTRIBUTOR"]));
    expect(r.items.map((i) => i.id)).not.toContain("wiring:AUTHORITY_TIMELOCK_ADMIN");
  });
  it("exempts only the transitional authority checks", () => {
    const r = evaluatePreconditions(state({ timelockHasAdmin: true, wiringChecks: [failed("AUTHORITY_TIMELOCK_ADMIN"), failed("ADMIN_APPROVER_ROLE")] }), {});
    expect(r.canStart).toBe(true);
  });
  it("keeps an invalid treasury guard blocking mid-handoff", () => {
    expect(evaluatePreconditions(state({ timelockHasAdmin: true, wiringChecks: [failed("TREASURY_GUARD_INSTALLED")] }), {}).canStart).toBe(false);
  });
});

describe("handoff steps", () => {
  it("builds the full ordered plan for a fresh community and never grants anything to the Governor on the AccessManager", () => {
    const steps = buildHandoffSteps(
      state({
        governorTimelockRoles: { proposer: false, executor: false, canceller: false },
        addresses: { ...state().addresses, treasurySafe: A(8), treasuryGuard: A(9), safeHandoffHelper: A(10) },
        safeHandedOff: false,
      }),
      {},
    );
    expect(ids(steps)).toEqual([
      "timelockGrantProposer",
      "timelockGrantExecutor",
      "timelockGrantCanceller",
      "safeHandoff",
      "courseVerifierToTimelock",
      "registryAdminToTimelock",
      "grantAdminToTimelock",
      "revokeApproverRole",
      "revokeWalletAdmin",
      "renounceTimelockAdmin",
    ]);
    const adminGrant = steps.find((s) => s.id === "grantAdminToTimelock")!;
    expect(adminGrant.call?.args).toEqual([0n, A(3), 0]);
    expect(adminGrant.call?.address).toBe(A(1));
    const revoke = steps.find((s) => s.id === "revokeWalletAdmin")!;
    expect(revoke.call?.args).toEqual([0n, WALLET]);
  });

  it("skips every step the chain already shows as done (resume)", () => {
    const steps = buildHandoffSteps(
      state({
        timelockHasAdmin: true,
        timelockIsRegistryAdmin: true,
        walletIsRegistryAdmin: false,
        memberCourse: { exists: true, verifierIsTimelock: true },
        walletHasApproverRole: false,
        walletTimelockAdmin: false,
      }),
      {},
    );
    expect(ids(steps)).toEqual(["revokeWalletAdmin"]);
  });

  it("skips the course step when the course does not exist", () => {
    const steps = buildHandoffSteps(state({ memberCourse: { exists: false, verifierIsTimelock: false } }), {});
    expect(ids(steps)).not.toContain("courseVerifierToTimelock");
  });

  it("prepends grant minter, mint, revoke minter and delegate when minting", () => {
    const s = state({ totalSupply: 0n, walletBalance: 0n, walletDelegate: ZERO });
    const steps = buildHandoffSteps(s, { mintAmount: 5n });
    expect(ids(steps).slice(0, 4)).toEqual(["grantMinterRole", "mintFounder", "revokeMinterRole", "delegateSelf"]);
    expect(steps[1].call?.args).toEqual([WALLET, 5n, "Founder bootstrap"]);
    expect(steps[3].call?.args).toEqual([WALLET]);
  });


  it("returns no steps when the plan cannot start", () => {
    expect(buildHandoffSteps(state({ totalSupply: 0n, walletBalance: 0n }), {})).toEqual([]);
  });
});

describe("typed confirmation", () => {
  it("requires the exact phrase", () => {
    expect(isConfirmationValid(HANDOFF_CONFIRMATION_PHRASE)).toBe(true);
    expect(isConfirmationValid(`  ${HANDOFF_CONFIRMATION_PHRASE} `)).toBe(true);
    expect(isConfirmationValid("move to governance")).toBe(false);
    expect(isConfirmationValid("")).toBe(false);
  });
});

describe("interrupted handoff cleanup (verifier blockers)", () => {
  const govDone = (o: Partial<HandoffChainState> = {}) =>
    state({ walletHasAdmin: false, timelockHasAdmin: true, timelockIsRegistryAdmin: true, memberCourse: { exists: true, verifierIsTimelock: true }, walletHasApproverRole: false, ...o });

  it("offers a renounce-only plan after the wallet already lost ADMIN but still holds the timelock DEFAULT_ADMIN", () => {
    const s = govDone({ walletTimelockAdmin: true });
    expect(evaluatePreconditions(s, {}).canStart).toBe(true);
    expect(ids(buildHandoffSteps(s, {}))).toEqual(["renounceTimelockAdmin"]);
  });

  it("cleans up a lingering minter role without ADMIN by renouncing it (renounceRole), not revoking", () => {
    const s = govDone({ walletTimelockAdmin: false, walletHasMinterRole: true });
    const steps = buildHandoffSteps(s, {});
    expect(ids(steps)).toEqual(["revokeMinterRole"]);
    expect(steps[0].call?.functionName).toBe("renounceRole");
    expect(steps[0].call?.args).toEqual([11n, WALLET]);
  });

  it("stays refused when governance-managed and nothing is left to clean", () => {
    const s = govDone({ walletTimelockAdmin: false });
    expect(evaluatePreconditions(s, {}).canStart).toBe(false);
    expect(buildHandoffSteps(s, {})).toEqual([]);
  });

  it("revokes a minter role the wallet already holds (resume after grant confirmed, mint failed)", () => {
    const s = state({ totalSupply: 0n, walletBalance: 0n, walletDelegate: ZERO, walletHasMinterRole: true });
    expect(ids(buildHandoffSteps(s, { mintAmount: 5n })).slice(0, 3)).toEqual(["mintFounder", "revokeMinterRole", "delegateSelf"]);
  });

  it("revokes a held minter role when the mint already happened (stop after mint before revoke)", () => {
    const s = state({ walletHasMinterRole: true });
    expect(ids(buildHandoffSteps(s, {}))[0]).toBe("revokeMinterRole");
  });

  it("guards revokeWalletAdmin with a fresh read that the timelock holds ADMIN", () => {
    const steps = buildHandoffSteps(state(), {});
    const revoke = steps.find((x) => x.id === "revokeWalletAdmin")!;
    expect(revoke.precheck).toMatchObject({ address: A(1), functionName: "hasRole", args: [0n, A(3)] });
  });
});

describe("registry admin handoff (Copilot 6)", () => {
  const stepIds = (s: HandoffChainState) => ids(buildHandoffSteps(s, {}));
  it("transfers the registry admin when the wallet is admin and the timelock is not", () => {
    const steps = buildHandoffSteps(state({ registryAdminCount: 1n }), {});
    expect(steps.find((x) => x.id === "registryAdminToTimelock")?.call?.functionName).toBe("transferCommunityAdmin");
  });
  it("revokes the wallet admin when the timelock is already admin too (transfer would revert with Already admin)", () => {
    const s = state({ timelockIsRegistryAdmin: true, walletIsRegistryAdmin: true, registryAdminCount: 2n });
    const steps = buildHandoffSteps(s, {});
    expect(ids(steps)).toContain("revokeRegistryAdminWallet");
    expect(ids(steps)).not.toContain("registryAdminToTimelock");
    expect(steps.find((x) => x.id === "revokeRegistryAdminWallet")?.call).toMatchObject({ functionName: "revokeCommunityAdmin", args: [7n, WALLET] });
  });
  it("needs no registry step when the timelock is already the sole admin", () => {
    const s = state({ timelockIsRegistryAdmin: true, walletIsRegistryAdmin: false, registryAdminCount: 1n });
    expect(stepIds(s)).not.toEqual(expect.arrayContaining(["registryAdminToTimelock"]));
    expect(stepIds(s)).not.toContain("revokeRegistryAdminWallet");
    expect(evaluatePreconditions(s, {}).canStart).toBe(true);
  });
  it("blocks when another account is also a registry admin (the timelock would not be the sole admin)", () => {
    const r = evaluatePreconditions(state({ registryAdminCount: 2n }), {});
    expect(r.canStart).toBe(false);
    expect(r.items.find((i) => i.id === "registryAdmins")?.status).toBe("fail");
  });
  it("blocks when neither the wallet nor the timelock is a registry admin, or the count is unreadable", () => {
    expect(evaluatePreconditions(state({ walletIsRegistryAdmin: false, timelockIsRegistryAdmin: false }), {}).canStart).toBe(false);
    expect(evaluatePreconditions(state({ registryAdminCount: undefined }), {}).canStart).toBe(false);
  });
});

describe("timelock ADMIN execution delay (Copilot 4)", () => {
  it("blocks when the timelock holds ADMIN with a non-zero execution delay", () => {
    const r = evaluatePreconditions(state({ timelockHasAdmin: true, timelockAdminExecutionDelay: 3600 }), {});
    expect(r.canStart).toBe(false);
    expect(r.items.find((i) => i.id === "timelockAdminDelay")?.status).toBe("fail");
  });
});

describe("timelock DEFAULT_ADMIN renounce readiness (Copilot 3)", () => {
  const govDone = (o: Partial<HandoffChainState> = {}) =>
    state({ walletHasAdmin: false, timelockHasAdmin: true, timelockIsRegistryAdmin: true, walletIsRegistryAdmin: false, memberCourse: { exists: true, verifierIsTimelock: true }, walletHasApproverRole: false, walletTimelockAdmin: true, ...o });
  const roles = ["PROPOSER_ROLE", "EXECUTOR_ROLE", "CANCELLER_ROLE"];

  it("cleanup-only: grants the missing Governor role first and gates the renounce on all three roles", () => {
    const steps = buildHandoffSteps(govDone({ governorTimelockRoles: { proposer: false, executor: true, canceller: true } }), {});
    expect(ids(steps)).toEqual(["timelockGrantProposer", "renounceTimelockAdmin"]);
    const renounce = steps.find((x) => x.id === "renounceTimelockAdmin")!;
    expect(renounce.prechecks?.map((c) => c.args[0])).toEqual(roles);
    expect(renounce.prechecks?.every((c) => c.args[1] === A(4))).toBe(true);
  });
  it("the renounce always carries the Governor-role prechecks, also in the full plan", () => {
    const renounce = buildHandoffSteps(state(), {}).find((x) => x.id === "renounceTimelockAdmin")!;
    expect(renounce.prechecks).toHaveLength(3);
  });
  it("keeps the minter cleanup independent of the Governor roles", () => {
    const steps = buildHandoffSteps(govDone({ walletTimelockAdmin: false, walletHasMinterRole: true, governorTimelockRoles: { proposer: false, executor: false, canceller: false } }), {});
    expect(ids(steps)).toEqual(["revokeMinterRole"]);
  });
});

describe("former admin (original creator) authority (Copilot final)", () => {
  const CREATOR = A(0xc7);
  const none = { admin: false, timelockAdmin: false, minter: false, approver: false };
  const withCreator = (access: Partial<typeof none>, o: Partial<HandoffChainState> = {}) =>
    state({ formerAdmin: CREATOR, formerAdminAccess: { ...none, ...access }, ...o });

  it("fails closed when the former admin could not be identified", () => {
    const r = evaluatePreconditions(state({ formerAdmin: undefined }), {});
    expect(r.canStart).toBe(false);
    expect(r.items.find((i) => i.id === "formerAdminResolved")?.status).toBe("fail");
  });
  it("needs nothing when the connected wallet is the creator", () => {
    expect(evaluatePreconditions(state(), {}).canStart).toBe(true);
  });
  it("needs nothing when the creator holds no authority", () => {
    const r = evaluatePreconditions(withCreator({}), {});
    expect(r.canStart).toBe(true);
    expect(r.items.find((i) => i.id === "formerAdminClean")?.status).toBe("pass");
  });
  it("plans the removal of every creator grant before the wallet gives up its own authority", () => {
    const s = withCreator({ admin: true, timelockAdmin: true, minter: true, approver: true });
    const r = evaluatePreconditions(s, {});
    expect(r.canStart).toBe(true);
    expect(r.items.find((i) => i.id === "formerAdminClean")?.status).toBe("planned");
    const order = ids(buildHandoffSteps(s, {}));
    const idx = (id: string) => order.indexOf(id);
    for (const id of ["revokeFormerAdminRole", "revokeFormerMinterRole", "revokeFormerApproverRole"]) expect(idx(id)).toBeGreaterThan(-1);
    expect(idx("revokeFormerAdminRole")).toBeLessThan(idx("revokeWalletAdmin"));
    expect(idx("revokeFormerTimelockAdmin")).toBeGreaterThan(-1);
    expect(idx("revokeFormerTimelockAdmin")).toBeLessThan(idx("renounceTimelockAdmin"));
    const steps = buildHandoffSteps(s, {});
    expect(steps.find((x) => x.id === "revokeFormerAdminRole")?.call?.args).toEqual([0n, CREATOR]);
    expect(steps.find((x) => x.id === "revokeFormerMinterRole")?.call?.args).toEqual([11n, CREATOR]);
    expect(steps.find((x) => x.id === "revokeFormerApproverRole")?.call?.args).toEqual([16n, CREATOR]);
  });
  it("blocks with a clear detail when the wallet cannot remove the creator's timelock admin", () => {
    const r = evaluatePreconditions(withCreator({ timelockAdmin: true }, { walletTimelockAdmin: false }), {});
    expect(r.canStart).toBe(false);
    const item = r.items.find((i) => i.id === "formerAdminClean")!;
    expect(item.status).toBe("fail");
    expect(item.detail).toContain(CREATOR);
  });
  it("cleanup-only: removes the creator's timelock admin when possible, and reports (without blocking own cleanup) what only the creator can remove", () => {
    const gov = (o: Partial<HandoffChainState>) =>
      withCreator({ admin: true, timelockAdmin: true }, { walletHasAdmin: false, timelockHasAdmin: true, timelockIsRegistryAdmin: true, walletIsRegistryAdmin: false, memberCourse: { exists: true, verifierIsTimelock: true }, walletHasApproverRole: false, walletTimelockAdmin: true, ...o });
    const s = gov({});
    const r = evaluatePreconditions(s, {});
    expect(r.canStart).toBe(true);
    expect(r.items.find((i) => i.id === "formerAdminClean")?.status).toBe("fail");
    expect(ids(buildHandoffSteps(s, {}))).toEqual(["revokeFormerTimelockAdmin", "renounceTimelockAdmin"]);
  });
});

describe("SHI-337: a community without a registered WorkOffers module", () => {
  const item = (s: HandoffChainState, options = {}) => evaluatePreconditions(s, options).items.find((i) => i.id.startsWith("workOffers"));

  it("adds nothing when the module is registered or its registration could not be read (the wiring check decides)", () => {
    expect(item(state({ workOffers: { status: "registered", address: A(0x56) } }))).toBeUndefined();
    expect(item(state())).toBeUndefined();
  });

  it("refuses, with no way to accept it, when the setup was interrupted before registering it", () => {
    const interrupted = state({ workOffers: { status: "interrupted", address: A(0x56) } });
    for (const options of [{}, { acceptNoWorkOffers: true }]) {
      expect(item(interrupted, options)).toMatchObject({ id: "workOffersInterrupted", status: "fail", detail: expect.stringContaining(A(0x56)) });
      expect(buildHandoffSteps(interrupted, options)).toEqual([]);
    }
  });

  it.each([{}, { timelockHasAdmin: true }])("warns and waits for an explicit confirmation when it was never deployed, as far as the chain shows", (phase) => {
    const absent = state({ workOffers: { status: "absent" }, ...phase });
    expect(item(absent)).toMatchObject({ id: "workOffersUnverified", status: "warning" });
    expect(evaluatePreconditions(absent, {}).canStart).toBe(false);
    expect(buildHandoffSteps(absent, {})).toEqual([]);
    // accepted, still never shown as verified
    expect(item(absent, { acceptNoWorkOffers: true })).toMatchObject({ status: "accepted" });
    expect(evaluatePreconditions(absent, { acceptNoWorkOffers: true }).canStart).toBe(true);
    expect(buildHandoffSteps(absent, { acceptNoWorkOffers: true }).length).toBeGreaterThan(0);
  });
});

describe("SHI-337: arbitrators that are not set", () => {
  const items = (s: HandoffChainState, options = {}) => evaluatePreconditions(s, options).items.filter((i) => i.id.startsWith("arbitratorUnset:"));

  it("adds nothing when every arbitrator is set", () => {
    expect(items(state({ unsetArbitrators: [] }))).toEqual([]);
  });

  it.each([{}, { timelockHasAdmin: true }])("warns about each one and waits until it is accepted", (phase) => {
    const s = state({ unsetArbitrators: ["commerce", "investment", "workOffers"], ...phase });
    const all = (status: string) => ["commerce", "investment", "workOffers"].map((kind) => ({ id: `arbitratorUnset:${kind}`, status }));
    expect(items(s)).toEqual(all("warning"));
    expect(buildHandoffSteps(s, { acceptNoWorkOffers: true })).toEqual([]);
    const acceptedArbitrators = ["commerce", "investment", "workOffers"];
    expect(items(s, { acceptedArbitrators })).toEqual(all("accepted"));
    expect(items(s, { acceptedArbitrators: ["commerce", "workOffers"] }).map((i) => i.status)).toEqual(["accepted", "warning", "accepted"]);
    expect(buildHandoffSteps(s, { acceptedArbitrators: ["commerce", "investment", "workOffers"] }).length).toBeGreaterThan(0);
  });
});
