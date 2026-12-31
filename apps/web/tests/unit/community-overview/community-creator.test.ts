import { describe, expect, it } from "vitest";

import { readCommunityCreator } from "../../../lib/community-overview/community-creator";

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const CREATOR = addr(55);
const ok = (body: unknown) => async () => ({ ok: true, status: 200, json: async () => body }) as Response;

describe("readCommunityCreator (indexer projection, SHI-206)", () => {
  it("reads communities.creator for this community from the indexer", async () => {
    const urls: string[] = [];
    const fetchImpl = async (url: string) => (urls.push(url), ok({ community: { id: 7, chainId: 84532, creator: CREATOR } })()) as Promise<Response>;
    expect(await readCommunityCreator("https://idx.test", 7, 84532, fetchImpl as never)).toBe(CREATOR);
    expect(urls).toEqual(["https://idx.test/communities/7"]);
  });

  it("returns null (unknown, fail closed) for a missing, malformed or zero creator, http errors, or no base url", async () => {
    const run = (f: typeof fetch) => readCommunityCreator("https://idx.test", 7, 84532, f);
    expect(await run(ok({ community: null }) as never)).toBeNull();
    expect(await run(ok({ community: { chainId: 84532, creator: "nope" } }) as never)).toBeNull();
    expect(await run(ok({ community: { chainId: 84532, creator: addr(0) } }) as never)).toBeNull();
    expect(await run((async () => ({ ok: false, status: 404 })) as never)).toBeNull();
    expect(await run((async () => { throw new Error("down"); }) as never)).toBeNull();
    expect(await readCommunityCreator(null, 7, 84532, ok({}) as never)).toBeNull();
  });

  it("returns null when the response is for another chain or carries no chain id", async () => {
    const run = (body: unknown) => readCommunityCreator("https://idx.test", 7, 84532, ok(body) as never);
    expect(await run({ community: { id: 7, chainId: 8453, creator: CREATOR } })).toBeNull();
    expect(await run({ community: { id: 7, creator: CREATOR } })).toBeNull();
    expect(await run({ community: { id: 7, chainId: "84532", creator: CREATOR } })).toBe(CREATOR);
  });
});
