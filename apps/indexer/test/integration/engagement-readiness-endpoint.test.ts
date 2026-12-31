import { describe, expect, it } from "vitest";

import {
  deriveEngagementReadiness,
  fetchChainHeadBlock,
  fetchIndexedBlock,
} from "../../src/engagements/readiness";

const activityAt = new Date("2026-01-01T00:00:00Z");

const HEAD = { number: 1_000_000n, timestamp: 1_800_000_000 };
/** A block `age` seconds and `blocks` blocks behind the head. */
const behind = (age: number, blocks: number) => ({ number: HEAD.number - BigInt(blocks), timestamp: HEAD.timestamp - age });

describe("engagement readiness derivation", () => {
  it("is healthy when the indexed block is recent", () => {
    const r = deriveEngagementReadiness({ indexedBlock: behind(20, 10), chainHeadBlock: HEAD, latestActivityAt: activityAt });
    expect(r).toMatchObject({
      status: "healthy",
      indexedBlock: "999990",
      chainHeadBlock: "1000000",
      blockLag: "10",
      indexedAt: activityAt.toISOString(),
    });
  });

  // SHI-349: Base went from 2 s to 0.2 s per block, and every network has its own
  it.each([0.2, 0.287, 2, 12])("waits 200 seconds to say it is late, with a block every %s s", (secondsPerBlock) => {
    const at = (age: number) =>
      deriveEngagementReadiness({ indexedBlock: behind(age, Math.floor(age / secondsPerBlock)), chainHeadBlock: HEAD, latestActivityAt: null });
    expect(at(200).status).toBe("healthy");
    const late = at(201);
    expect(late.status).toBe("lagging");
    expect(late.blockLag).toBe(String(Math.floor(201 / secondsPerBlock)));
    expect(late.indexedAt).toBeNull();
  });

  it("is unavailable when either block cannot be determined", () => {
    expect(deriveEngagementReadiness({ indexedBlock: null, chainHeadBlock: HEAD, latestActivityAt: null })).toMatchObject({
      status: "unavailable",
      blockLag: null,
      indexedBlock: null,
      chainHeadBlock: "1000000",
    });
    expect(deriveEngagementReadiness({ indexedBlock: HEAD, chainHeadBlock: null, latestActivityAt: null }).status).toBe("unavailable");
  });

  it("never reports a negative lag when the indexer is ahead of the sampled head", () => {
    const r = deriveEngagementReadiness({ indexedBlock: HEAD, chainHeadBlock: behind(4, 2), latestActivityAt: null });
    expect(r.status).toBe("healthy");
    expect(r.blockLag).toBe("0");
  });
});

describe("engagement readiness sources", () => {
  it("reads the indexed block from the ponder /status payload for the configured network", async () => {
    const fetchImpl = async () =>
      new Response(JSON.stringify({ base_sepolia: { id: 84532, block: { number: 321, timestamp: 1 } } }));
    expect(await fetchIndexedBlock("http://x/status", "base_sepolia", fetchImpl as typeof fetch)).toEqual({ number: 321n, timestamp: 1 });
    expect(await fetchIndexedBlock("http://x/status", "base", fetchImpl as typeof fetch)).toBeNull();
  });

  it("returns null when the status endpoint fails", async () => {
    const boom = async () => {
      throw new Error("down");
    };
    expect(await fetchIndexedBlock("http://x/status", "base", boom as unknown as typeof fetch)).toBeNull();
    const notOk = async () => new Response("no", { status: 503 });
    expect(await fetchIndexedBlock("http://x/status", "base", notOk as typeof fetch)).toBeNull();
  });

  it("reads the chain head with its time and tolerates RPC failure", async () => {
    const ok = async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { number: "0x10", timestamp: "0x20" } }));
    expect(await fetchChainHeadBlock("http://rpc", ok as typeof fetch)).toEqual({ number: 16n, timestamp: 32 });
    const bad = async () => new Response(JSON.stringify({ error: { message: "x" } }));
    expect(await fetchChainHeadBlock("http://rpc", bad as typeof fetch)).toBeNull();
    const boom = async () => {
      throw new Error("down");
    };
    expect(await fetchChainHeadBlock("http://rpc", boom as unknown as typeof fetch)).toBeNull();
  });
});
