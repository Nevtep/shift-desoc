import fs from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { COMMUNITY_BOUND_MODULES, findBindingProblems, isCommunityOfThisRun, readCommunityBindings } from "../../../../lib/deploy/community-binding";

const REGISTRY = "0x1000000000000000000000000000000000000001" as const;
const DEPLOYER = "0xabc1230000000000000000000000000000000000" as const;
const STRANGER = "0xbad0000000000000000000000000000000000000" as const;

describe("COMMUNITY_BOUND_MODULES", () => {
  it("lists every bundled contract that stores the community id or the registry", () => {
    const dir = path.resolve(__dirname, "../../../../lib/deploy/bundled-contracts");
    const stored = fs
      .readdirSync(dir)
      .filter((file) => file.endsWith(".json"))
      .flatMap((file) => {
        const { abi } = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as { abi: Array<{ type: string; name?: string; inputs?: unknown[] }> };
        const has = (name: string) => abi.some((item) => item.type === "function" && item.name === name && item.inputs?.length === 0);
        const idGetter = ["communityId", "boundCommunityId"].find(has);
        const storesRegistry = has("communityRegistry");
        return idGetter || storesRegistry ? [`${file.replace(".json", "")}:${idGetter}:${storesRegistry}`] : [];
      });
    expect(COMMUNITY_BOUND_MODULES.map((m) => `${m.name}:${m.idGetter}:${m.storesRegistry}`).sort()).toEqual(stored.sort());
  });
});

describe("readCommunityBindings", () => {
  const addresses = { workOffers: "0x00000000000000000000000000000000000000a1", requestHub: "0x00000000000000000000000000000000000000a2" } as const;
  const problems = async (reads: Record<string, unknown>) => {
    const client = {
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
        if (!(functionName in reads)) throw new Error("rpc down");
        return reads[functionName];
      }),
    };
    return findBindingProblems(await readCommunityBindings(client as never, addresses), 6n, REGISTRY);
  };

  it("accepts the community and registry of the run, and a hub nobody has used yet", async () => {
    expect(await problems({ communityId: 6n, boundCommunityId: 0n, communityRegistry: REGISTRY })).toEqual({ wrong: [], unreadable: [] });
  });

  it("names another community, another registry and a hub bound to another community", async () => {
    expect((await problems({ communityId: 5n, boundCommunityId: 4n, communityRegistry: STRANGER })).wrong).toEqual([
      "RequestHub belongs to community 4",
      `RequestHub uses registry ${STRANGER}`,
      "WorkOffers belongs to community 5",
      `WorkOffers uses registry ${STRANGER}`,
    ]);
  });

  it("reports a failed read, never as a match", async () => {
    expect(await problems({})).toEqual({ wrong: [], unreadable: ["RequestHub", "WorkOffers"] });
  });
});

describe("isCommunityOfThisRun", () => {
  const modules = { workOffers: "0x00000000000000000000000000000000000000a1", countingMultiChoice: "0x0000000000000000000000000000000000000000" };
  const REGISTERED_AT = 70n; // block 70, timestamp 1140

  function chain(o: { creator?: string; admin?: boolean; registered?: Record<string, string>; logs?: () => Promise<unknown[]>; head?: bigint } = {}) {
    const getContractEvents = vi.fn(async ({ args, fromBlock, toBlock }: any) => {
      if (o.logs) return o.logs();
      const creator = o.creator ?? DEPLOYER;
      const inRange = fromBlock <= REGISTERED_AT && REGISTERED_AT <= toBlock;
      return inRange && args.creator.toLowerCase() === creator.toLowerCase() ? [{ args: { communityId: args.communityId, creator } }] : [];
    });
    const client = {
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
        if (functionName === "communityAdmins") return o.admin ?? true;
        if (functionName === "getCommunityModules") return o.registered ?? modules;
        if (functionName === "getCommunity") return { createdAt: 1000n + REGISTERED_AT * 2n };
        throw new Error(`unexpected ${functionName}`);
      }),
      getBlock: vi.fn(async ({ blockNumber }: { blockNumber?: bigint } = {}) => {
        const number = blockNumber ?? o.head ?? 5000n;
        return { number, timestamp: 1000n + number * 2n };
      }),
      getContractEvents,
    };
    return { client: client as never, getContractEvents };
  }
  const run = { communityRegistry: REGISTRY, communityId: 6n, deployer: DEPLOYER, modules } as const;

  it.each([5000n, 71n, 70n])("accepts the community this wallet registered with these modules (head at %s)", async (head) => {
    const { client, getContractEvents } = chain({ head });
    expect(await isCommunityOfThisRun(client, run)).toBe(true);
    expect(getContractEvents.mock.calls[0][0]).toMatchObject({ fromBlock: REGISTERED_AT, toBlock: REGISTERED_AT });
  });

  it("refuses a community a stranger registered, even pointing at these modules and with this wallet as admin", async () => {
    expect(await isCommunityOfThisRun(chain({ creator: STRANGER }).client, run)).toBe(false);
  });

  it("refuses another run of the same wallet", async () => {
    expect(await isCommunityOfThisRun(chain({ registered: { workOffers: STRANGER } }).client, run)).toBe(false);
  });

  it("refuses a community this wallet does not administer", async () => {
    expect(await isCommunityOfThisRun(chain({ admin: false }).client, run)).toBe(false);
  });

  it("throws, instead of deciding, when the registration event cannot be read", async () => {
    await expect(isCommunityOfThisRun(chain({ logs: async () => Promise.reject(new Error("rpc down")) }).client, run)).rejects.toThrow(/rpc down/);
    await expect(isCommunityOfThisRun(chain({ head: 10n }).client, run)).rejects.toThrow(/behind/);
  });
});
