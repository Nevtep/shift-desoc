import { describe, expect, it, vi } from "vitest";
import { toFunctionSelector } from "viem";

import { splitUnread } from "../../../../lib/deploy/steady-client";
import { readAccessWiringProblems } from "../../../../lib/deploy/access-wiring";
import { BROKEN_PAIRS, PAIRS, wiredJury } from "./community-binding-fixture";

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const MANAGER = addr(1);
const run = { engagements: addr(2), juryRandomness: addr(3), verifierManager: addr(4), treasuryAdapter: addr(5), membershipInvites: addr(6) };

/** `read` overrides what one call answers; an Error makes it fail. */
const problems = (
  read: (functionName: string, args: readonly unknown[]) => unknown = () => undefined,
  targets: Record<string, string | undefined> = run,
  code = "0x1234",
) =>
  readAccessWiringProblems(
    {
      getBytecode: vi.fn(async () => code),
      readContract: vi.fn(async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
        const own = read(functionName, args) ?? wiredJury(run)(functionName, args);
        if (own instanceof Error) throw own;
        return own;
      }),
    } as never,
    { accessManager: MANAGER, targets },
  );
const bound = (target: string, signature: string, role: unknown) => (name: string, args: readonly unknown[]) =>
  name === "getTargetFunctionRole" && args[0] === target && args[1] === toFunctionSelector(signature) ? role : undefined;

describe("readAccessWiringProblems (SHI-348)", () => {
  it("finds nothing wrong in a wired community, and skips the modules it does not have", async () => {
    expect(await problems()).toEqual([]);
    expect(await problems(undefined, { ...run, marketplace: undefined, workOffers: addr(0) })).toEqual([]);
  });

  it.each([
    ["freezeJury left to ADMIN", run.verifierManager, "freezeJury(uint256,uint256,address[])", 0n, /verifierManager\.freezeJury.* role 0, expected 15/],
    ["drawJury left to ADMIN", run.verifierManager, "drawJury(uint256,uint256)", 0n, /verifierManager\.drawJury.* role 0, expected 15/],
    ["an ADMIN function open to everybody", run.treasuryAdapter, "setTokenAllowed(address,bool)", 2n ** 64n - 1n, /setTokenAllowed.* role 18446744073709551615, expected 0/],
    ["a function that cannot be read", run.juryRandomness, "request(uint256,uint256)", new Error("rpc"), /juryRandomness\.request.* could not be read/],
  ])("reports %s", async (_name, target, signature, role, message) => {
    const found = await problems(bound(target, signature, role));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(message);
  });

  describe("the module that holds each role", () => {
    const all: Record<string, string> = { ...run, ...Object.fromEntries([...new Set(PAIRS.map((pair) => pair.holder))].map((key, index) => [key, addr(0x100 + index)])) };
    const of = (broken: (typeof BROKEN_PAIRS)[number]) => (name: string, args: readonly unknown[]) => {
      if (name === "hasRole") return args[0] === broken.role && args[1] === all[broken.holder] ? broken.answer : [true, 0];
      return wiredJury(all as never)(name, args);
    };

    it.each(BROKEN_PAIRS)("reports $who: $name $how", async (broken) => {
      expect(await problems(of(broken), all)).toEqual([broken.message]);
    });

    it("covers the 23 grants of the deploy", () => expect(PAIRS).toHaveLength(23));
  });

  it("tells a contract that answers with an error apart from a node that does not answer", async () => {
    const reverted = Object.assign(new Error("x"), { name: "ContractFunctionRevertedError" });
    const failing = (error: Error) => bound(run.juryRandomness, "request(uint256,uint256)", error);
    expect(splitUnread(await problems(failing(reverted)))).toEqual({ wrong: [expect.stringContaining("request")], unread: [] });
    expect(splitUnread(await problems(failing(new Error("offline"))))).toEqual({ wrong: [], unread: ["juryRandomness.request(uint256,uint256)"] });
  });

  it("reports a closed module, also one without rows in the matrix", async () => {
    for (const key of ["engagements", "membershipInvites"] as const) {
      const found = await problems((name, args) => (name === "isTargetClosed" && args[0] === run[key] ? true : undefined));
      expect(found).toEqual([`${key} is closed in the AccessManager`]);
    }
  });

  it("reports a role that another role administers", async () => {
    const found = await problems((name, args) => (name === "getRoleAdmin" && args[0] === 24n ? 77n : undefined));
    expect(found).toEqual(["role 24 (ENGAGEMENTS_JURY_ASSIGNER_ROLE) is administered by role 77, not by ADMIN_ROLE"]);
  });

  it("reports a module without contract code: the AccessManager answers for any address", async () => {
    expect(await problems(undefined, { verifierManager: run.verifierManager }, "0x")).toEqual([
      `verifierManager (${run.verifierManager}) has no contract code`,
    ]);
  });
});
