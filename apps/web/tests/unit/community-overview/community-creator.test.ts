import { describe, expect, it } from "vitest";

import { readCommunityCreator } from "../../../lib/community-overview/community-creator";

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const REGISTRY = addr(500);
const CREATOR = addr(55);

const log = (creator: unknown) => ({ args: { communityId: 7n, creator } });

describe("readCommunityCreator", () => {
  it("returns the creator from the CommunityRegistered event of this community", async () => {
    const calls: Array<Record<string, any>> = [];
    const client = { getLogs: async (a: Record<string, any>) => (calls.push(a), [log(CREATOR)]) };
    expect(await readCommunityCreator(client as never, REGISTRY, 7)).toBe(CREATOR);
    expect(calls[0].address).toBe(REGISTRY);
    expect(calls[0].args).toEqual({ communityId: 7n });
    expect(calls[0].fromBlock).toBe(0n);
  });

  it("returns null when no event, several conflicting events, a malformed or zero creator, or a failed lookup", async () => {
    const run = (getLogs: () => Promise<unknown[]>) => readCommunityCreator({ getLogs } as never, REGISTRY, 7);
    expect(await run(async () => [])).toBeNull();
    expect(await run(async () => [log(CREATOR), log(addr(56))])).toBeNull();
    expect(await run(async () => [log("nope")])).toBeNull();
    expect(await run(async () => [log(addr(0))])).toBeNull();
    expect(await run(async () => { throw new Error("range"); })).toBeNull();
    expect(await readCommunityCreator({ getLogs: async () => [log(CREATOR)] } as never, null, 7)).toBeNull();
  });
});
